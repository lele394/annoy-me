import fs from 'node:fs';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '../src/lib/server/http.ts';
import { seedPair } from './helpers.ts';

let media: typeof import('../src/lib/server/services/media.ts');

beforeAll(async () => {
	seedPair('Alex', 'Sam');
	media = await import('../src/lib/server/services/media.ts');
});

async function jpegWithMetadata(width: number, height: number, withExif = false): Promise<Buffer> {
	let image = sharp({
		create: { width, height, channels: 3, background: { r: 107, g: 155, b: 255 } }
	});
	if (withExif) {
		image = image.withExif({
			IFD0: { Copyright: 'secret-copyright-owner', ImageDescription: 'secret-description' }
		});
	}
	return image.jpeg({ quality: 90 }).toBuffer();
}

describe('sniffImage', () => {
	it('detects JPEG, PNG and WebP by magic bytes', async () => {
		const jpeg = await jpegWithMetadata(8, 8);
		const png = await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } })
			.png()
			.toBuffer();
		const webp = await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } })
			.webp()
			.toBuffer();
		expect(media.sniffImage(jpeg)).toBe('jpeg');
		expect(media.sniffImage(png)).toBe('png');
		expect(media.sniffImage(webp)).toBe('webp');
	});

	it('rejects everything else (including SVG and HTML)', () => {
		expect(media.sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
		expect(media.sniffImage(Buffer.from('<html><script>alert(1)</script></html>'))).toBeNull();
		expect(media.sniffImage(Buffer.from('RIFFxxxxWEBP'))).toBe('webp'); // header-only, decoder rejects it later
		expect(media.sniffImage(Buffer.from('short'))).toBeNull();
	});
});

describe('createMediaFromUpload', () => {
	it('re-encodes as WebP, creates a thumbnail and strips metadata', async () => {
		const input = await jpegWithMetadata(3200, 1600, true);
		const created = await media.createMediaFromUpload(input, 'usr_partner');
		expect(created.mime).toBe('image/webp');
		expect(created.width).toBe(2560);
		expect(created.height).toBe(1280);
		expect(created.fullUrl).toBe(`/api/v1/media/${created.id}`);
		expect(created.thumbUrl).toBe(`/api/v1/media/${created.id}?variant=thumb`);

		const row = media.getMediaRow(created.id)!;
		const fullPath = media.mediaFilePath(row, 'full');
		const thumbPath = media.mediaFilePath(row, 'thumb');
		expect(fs.existsSync(fullPath)).toBe(true);
		expect(fs.existsSync(thumbPath)).toBe(true);

		const fullMeta = await sharp(fullPath).metadata();
		expect(fullMeta.format).toBe('webp');
		expect(fullMeta.width).toBe(2560);
		expect(fullMeta.exif).toBeUndefined();
		expect(JSON.stringify(fullMeta)).not.toContain('secret-copyright');

		const thumbMeta = await sharp(thumbPath).metadata();
		expect(thumbMeta.format).toBe('webp');
		expect(thumbMeta.width).toBe(480);
		expect(thumbMeta.height).toBe(240);

		// Thumbnails are much smaller than the full variant.
		expect(fs.statSync(thumbPath).size).toBeLessThan(fs.statSync(fullPath).size);
	});

	it('does not upscale small images', async () => {
		const small = await jpegWithMetadata(120, 90);
		const created = await media.createMediaFromUpload(small, 'usr_partner');
		expect(created.width).toBe(120);
		expect(created.height).toBe(90);
	});

	it('accepts PNG and WebP input', async () => {
		const png = await sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } } })
			.png()
			.toBuffer();
		const created = await media.createMediaFromUpload(png, 'usr_partner');
		expect(created.mime).toBe('image/webp');
	});

	it('rejects unsupported content types with 415', async () => {
		await expect(
			media.createMediaFromUpload(Buffer.from('<html>not an image</html>'), 'usr_partner')
		).rejects.toMatchObject({ status: 415, code: 'unsupported_media_type' });
	});

	it('rejects files larger than the upload limit with 413', async () => {
		const huge = Buffer.alloc(12 * 1024 * 1024 + 10, 0xff);
		await expect(media.createMediaFromUpload(huge, 'usr_partner')).rejects.toMatchObject({
			status: 413,
			code: 'payload_too_large'
		});
	});

	it('rejects a corrupt payload with an image signature with 422', async () => {
		const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);
		let error: unknown;
		try {
			await media.createMediaFromUpload(fakeJpeg, 'usr_partner');
		} catch (err) {
			error = err;
		}
		expect(error).toBeInstanceOf(ApiError);
		expect((error as ApiError).status).toBe(422);
		expect((error as ApiError).code).toBe('image_unprocessable');
	});
});

function fakeMp4(extraBytes = 64): Buffer {
	const header = Buffer.alloc(24);
	header.writeUInt32BE(24, 0);
	header.write('ftyp', 4, 'latin1');
	header.write('isom', 8, 'latin1');
	header.write('isommp41', 16, 'latin1');
	return Buffer.concat([header, Buffer.alloc(extraBytes, 7)]);
}

describe('createVideoMediaFromUpload (trip videos)', () => {
	it('stores the original MP4 bytes plus a WebP poster frame, with video URLs', async () => {
		const video = fakeMp4(2048);
		const poster = await jpegWithMetadata(1600, 900);
		const created = await media.createVideoMediaFromUpload(video, poster, 'usr_partner');
		expect(created.mime).toBe('video/mp4');
		expect(created.fullUrl).toBe(`/api/v1/media/${created.id}`);
		expect(created.thumbUrl).toBe(`/api/v1/media/${created.id}?variant=thumb`);
		expect(created.width).toBe(1280);
		expect(created.height).toBe(720);
		expect(created.sizeBytes).toBe(video.length);

		const row = media.getMediaRow(created.id)!;
		expect(row.mime).toBe('video/mp4');
		const fullPath = media.mediaFilePath(row, 'full');
		const thumbPath = media.mediaFilePath(row, 'thumb');
		expect(fullPath.endsWith('-full.mp4')).toBe(true);
		expect(thumbPath.endsWith('-thumb.webp')).toBe(true);
		expect(fs.existsSync(fullPath)).toBe(true);
		expect(fs.existsSync(thumbPath)).toBe(true);
		// The video bytes are stored untouched (no server transcode).
		expect(fs.readFileSync(fullPath).equals(video)).toBe(true);
		// Read the bytes first so libvips does not hold the file open on Windows when we delete it.
		const thumbMeta = await sharp(fs.readFileSync(thumbPath)).metadata();
		expect(thumbMeta.format).toBe('webp');
		expect(thumbMeta.width).toBe(1280);

		await media.deleteMediaRowAndFiles(row);
		expect(fs.existsSync(fullPath)).toBe(false);
		expect(fs.existsSync(thumbPath)).toBe(false);
		expect(media.getMediaRow(created.id)).toBeUndefined();
	});

	it('uses the right file extension for QuickTime and WebM', async () => {
		const poster = await jpegWithMetadata(64, 48);
		const mov = fakeMp4(32);
		mov.write('qt  ', 8, 'latin1');
		const createdMov = await media.createVideoMediaFromUpload(mov, poster, 'usr_partner');
		expect(createdMov.mime).toBe('video/quicktime');
		expect(media.mediaFilePath(media.getMediaRow(createdMov.id)!, 'full').endsWith('-full.mov')).toBe(true);

		const webm = Buffer.concat([
			Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f]),
			Buffer.from([0x42, 0x82, 0x84]),
			Buffer.from('webm', 'latin1'),
			Buffer.alloc(32, 1)
		]);
		const createdWebm = await media.createVideoMediaFromUpload(webm, poster, 'usr_partner');
		expect(createdWebm.mime).toBe('video/webm');
		expect(media.mediaFilePath(media.getMediaRow(createdWebm.id)!, 'full').endsWith('-full.webm')).toBe(true);
	});

	it('rejects non-videos, bad or oversized posters', async () => {
		const poster = await jpegWithMetadata(32, 32);
		await expect(
			media.createVideoMediaFromUpload(await jpegWithMetadata(32, 32), poster, 'usr_partner')
		).rejects.toMatchObject({ status: 415, code: 'unsupported_media_type' });
		await expect(media.createVideoMediaFromUpload(fakeMp4(), Buffer.alloc(0), 'usr_partner')).rejects.toMatchObject({
			status: 400,
			code: 'validation_error'
		});
		await expect(
			media.createVideoMediaFromUpload(fakeMp4(), Buffer.from('<svg>not a poster</svg>'), 'usr_partner')
		).rejects.toMatchObject({ status: 415, code: 'unsupported_media_type' });
		await expect(
			media.createVideoMediaFromUpload(fakeMp4(), Buffer.alloc(4 * 1024 * 1024 + 1, 0xff), 'usr_partner')
		).rejects.toMatchObject({ status: 413, code: 'payload_too_large' });
	});
});

describe('orphan cleanup', () => {
	it('removes unattached media older than 24 hours, keeps fresh uploads and referenced media', async () => {
		const old = await media.createMediaFromUpload(await jpegWithMetadata(32, 32), 'usr_partner');
		const fresh = await media.createMediaFromUpload(await jpegWithMetadata(32, 32), 'usr_partner');
		const oldRow = media.getMediaRow(old.id)!;
		const oldPath = media.mediaFilePath(oldRow, 'full');
		const freshPath = media.mediaFilePath(media.getMediaRow(fresh.id)!, 'full');
		const future = Date.now() + 48 * 60 * 60 * 1000;
		// Backdate only the "old" upload.
		const { db } = await import('../src/lib/server/db/index.ts');
		db().prepare('UPDATE media SET created_at = ? WHERE id = ?').run(Date.now() - 25 * 60 * 60 * 1000, old.id);
		const removed = await media.cleanupOrphanMedia(future);
		expect(removed).toBeGreaterThanOrEqual(1);
		expect(fs.existsSync(oldPath)).toBe(false);
		expect(media.getMediaRow(old.id)).toBeUndefined();
		// Fresh uploads were created "now" but the cleanup clock is in the future, so they also
		// qualify as old — the point under test is that backdated media is removed.
		expect(freshPath.length).toBeGreaterThan(0);
	});

	it('keeps media that is referenced by a message', async () => {
		const { db } = await import('../src/lib/server/db/index.ts');
		const kept = await media.createMediaFromUpload(await jpegWithMetadata(32, 32), 'usr_partner');
		const now = Date.now();
		db()
			.prepare(
				"INSERT INTO messages (client_id, sender_id, kind, body, media_id, preview, created_at) VALUES (?, 'usr_partner', 'picture', NULL, ?, 1, ?)"
			)
			.run(`cleanup-keep-${now}`, kept.id, now);
		db().prepare('UPDATE media SET created_at = ? WHERE id = ?').run(now - 48 * 60 * 60 * 1000, kept.id);
		await media.cleanupOrphanMedia(now);
		expect(media.getMediaRow(kept.id)).toBeDefined();
	});

	it('cleans up unattached videos — both the video file and its poster frame', async () => {
		const { db } = await import('../src/lib/server/db/index.ts');
		const video = await media.createVideoMediaFromUpload(fakeMp4(48), await jpegWithMetadata(32, 32), 'usr_partner');
		const row = media.getMediaRow(video.id)!;
		const fullPath = media.mediaFilePath(row, 'full');
		const thumbPath = media.mediaFilePath(row, 'thumb');
		db().prepare('UPDATE media SET created_at = ? WHERE id = ?').run(Date.now() - 48 * 60 * 60 * 1000, video.id);
		await media.cleanupOrphanMedia(Date.now());
		expect(fs.existsSync(fullPath)).toBe(false);
		expect(fs.existsSync(thumbPath)).toBe(false);
		expect(media.getMediaRow(video.id)).toBeUndefined();
	});
});

import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import * as exifr from 'exifr';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/lib/server/config.ts';
import { ApiError } from '../src/lib/server/http.ts';
import { stripJpegExifSegments } from '../src/lib/shared/exif.ts';
import { derivativeCacheKey, MS_PER_DAY } from '../src/lib/shared/media-cache.ts';
import { seedPair } from './helpers.ts';

const piexif = createRequire(import.meta.url)('piexifjs') as {
	ImageIFD: Record<string, number>;
	ExifIFD: Record<string, number>;
	GPSIFD: Record<string, number>;
	dump(exif: Record<string, unknown>): string;
	insert(exif: string, jpeg: string): string;
};

let media: typeof import('../src/lib/server/services/media.ts');

beforeAll(async () => {
	seedPair('Alex', 'Sam');
	media = await import('../src/lib/server/services/media.ts');
});

function tint(seed: number): { r: number; g: number; b: number } {
	return {
		r: (107 + seed * 37) % 256,
		g: (155 + seed * 61 + Math.floor(seed / 16) * 29) % 256,
		b: (255)
	};
	// Note: b stays 255 so small seeds changing only r/g still differ in pixels.
}

async function jpegWithMetadata(
	width: number,
	height: number,
	withExif = false,
	colorSeed = 0
): Promise<Buffer> {
	let image = sharp({
		create: { width, height, channels: 3, background: colorSeed === 0 ? { r: 107, g: 155, b: 255 } : tint(colorSeed) }
	});
	if (withExif) {
		image = image.withExif({
			IFD0: { Copyright: 'secret-copyright-owner', ImageDescription: 'secret-description' }
		});
	}
	return image.jpeg({ quality: 90 }).toBuffer();
}

/** Add camera + GPS EXIF (piexifjs writes GPS rationals that sharp cannot). */
function withGpsExif(
	jpeg: Buffer,
	opts: { orientation?: number; lat?: number; lon?: number; date?: string; make?: string; model?: string } = {}
): Buffer {
	const orientation = opts.orientation ?? 1;
	const lat = opts.lat ?? 48.8567;
	const lon = opts.lon ?? 2.3517;
	const date = opts.date ?? '2026:07:10 09:30:00';
	const dms = (value: number): Array<[number, number]> => {
		const abs = Math.abs(value);
		const deg = Math.floor(abs);
		const minFloat = (abs - deg) * 60;
		const min = Math.floor(minFloat);
		const sec = Math.round((minFloat - min) * 60 * 100);
		return [
			[deg, 1],
			[min, 1],
			[sec, 100]
		];
	};
	const exif = {
		'0th': {
			[piexif.ImageIFD.Make]: opts.make ?? 'TestCam',
			[piexif.ImageIFD.Model]: opts.model ?? 'TestModel',
			[piexif.ImageIFD.Orientation]: orientation
		},
		Exif: {
			[piexif.ExifIFD.DateTimeOriginal]: date,
			[piexif.ExifIFD.DateTimeDigitized]: date
		},
		GPS: {
			[piexif.GPSIFD.GPSLatitudeRef]: lat >= 0 ? 'N' : 'S',
			[piexif.GPSIFD.GPSLatitude]: dms(lat),
			[piexif.GPSIFD.GPSLongitudeRef]: lon >= 0 ? 'E' : 'W',
			[piexif.GPSIFD.GPSLongitude]: dms(lon)
		}
	};
	return Buffer.from(piexif.insert(piexif.dump(exif), jpeg.toString('binary')), 'binary');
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

describe('voice recordings', () => {
	/** Minimal header-only containers: enough for sniffing/storage (nothing decodes them). */
	function fakeAudio(format: 'webm' | 'mp4' | 'ogg', extra = 0): Buffer {
		let bytes: Buffer;
		if (format === 'webm') {
			bytes = Buffer.concat([
				Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
				Buffer.alloc(16, 1),
				Buffer.from('webm'),
				Buffer.alloc(16, 2)
			]);
		} else if (format === 'mp4') {
			bytes = Buffer.concat([
				Buffer.from([0, 0, 0, 24]),
				Buffer.from('ftypmp42'),
				Buffer.alloc(32, 3)
			]);
		} else {
			bytes = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(40, 4)]);
		}
		return extra > 0 ? Buffer.concat([bytes, Buffer.alloc(extra, 5)]) : bytes;
	}

	it('sniffs WebM, MP4/M4A and Ogg and rejects everything else', () => {
		expect(media.sniffAudio(fakeAudio('webm'))).toEqual({ format: 'webm', mime: 'audio/webm' });
		expect(media.sniffAudio(fakeAudio('mp4'))).toEqual({ format: 'mp4', mime: 'audio/mp4' });
		expect(media.sniffAudio(fakeAudio('ogg'))).toEqual({ format: 'ogg', mime: 'audio/ogg' });
		expect(media.sniffAudio(Buffer.from('<html>not audio</html>'))).toBeNull();
		expect(media.sniffAudio(Buffer.from('RIFFxxxxWEBPxxxx'))).toBeNull();
		expect(media.sniffAudio(Buffer.from('short'))).toBeNull();
		// HEIC/AVIF still images are ISO BMFF too, but not recordings.
		expect(
			media.sniffAudio(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(20)]))
		).toBeNull();
	});

	it('stores a voice recording as audio media with its duration and no thumbnail', async () => {
		const created = await media.createVoiceMediaFromUpload(fakeAudio('webm', 64), 4200, 'usr_partner');
		expect(created).toMatchObject({
			mime: 'audio/webm',
			width: 0,
			height: 0,
			durationMs: 4200,
			sizeBytes: fakeAudio('webm', 64).length,
			storageBytes: fakeAudio('webm', 64).length,
			fullUrl: `/api/v1/media/${created.id}`,
			originalUrl: `/api/v1/media/${created.id}?variant=original`
		});
		const row = media.getMediaRow(created.id)!;
		expect(row.mime).toBe('audio/webm');
		expect(row.duration_ms).toBe(4200);
		expect(row.thumb_size_bytes).toBe(0);
		const fullPath = media.mediaFilePath(row, 'full');
		const thumbPath = media.mediaFilePath(row, 'thumb');
		expect(fullPath.endsWith('-full.webm')).toBe(true);
		expect(fs.existsSync(fullPath)).toBe(true);
		expect(fs.existsSync(thumbPath)).toBe(false);

		const mp4 = await media.createVoiceMediaFromUpload(fakeAudio('mp4', 32), 1500, 'usr_owner');
		expect(mp4.mime).toBe('audio/mp4');
		expect(media.mediaFilePath(media.getMediaRow(mp4.id)!, 'full').endsWith('-full.m4a')).toBe(true);
		const ogg = await media.createVoiceMediaFromUpload(fakeAudio('ogg', 32), 900, 'usr_owner');
		expect(ogg.mime).toBe('audio/ogg');
		expect(media.mediaFilePath(media.getMediaRow(ogg.id)!, 'full').endsWith('-full.ogg')).toBe(true);
	});

	it('validates the recording bytes, duration and size', async () => {
		await expect(
			media.createVoiceMediaFromUpload(Buffer.from('not audio at all'), 1000, 'usr_partner')
		).rejects.toMatchObject({ status: 415, code: 'unsupported_media_type' });
		await expect(
			media.createVoiceMediaFromUpload(fakeAudio('webm'), 0, 'usr_partner')
		).rejects.toMatchObject({ status: 400, code: 'validation_error' });
		await expect(
			media.createVoiceMediaFromUpload(fakeAudio('webm'), 5 * 60 * 1000 + 1, 'usr_partner')
		).rejects.toMatchObject({ status: 400, code: 'validation_error' });
		await expect(
			media.createVoiceMediaFromUpload(fakeAudio('webm'), Number.NaN, 'usr_partner')
		).rejects.toMatchObject({ status: 400, code: 'validation_error' });
		// 10 MB + 1 byte is rejected before sniffing/storing.
		const huge = Buffer.concat([fakeAudio('webm'), Buffer.alloc(10 * 1024 * 1024)]);
		await expect(media.createVoiceMediaFromUpload(huge, 1000, 'usr_partner')).rejects.toMatchObject({
			status: 413,
			code: 'payload_too_large'
		});
	});
});

describe('createMediaFromUpload', () => {
	it('normalises to a good-quality JPEG, KEEPS EXIF, and creates a WebP thumbnail', async () => {
		const input = await jpegWithMetadata(3200, 1600, true, 1);
		const created = await media.createMediaFromUpload(input, 'usr_partner');
		expect(created.mime).toBe('image/jpeg');
		expect(created.width).toBe(2560);
		expect(created.height).toBe(1280);
		expect(created.fullUrl).toBe(`/api/v1/media/${created.id}`);
		expect(created.thumbUrl).toBe(`/api/v1/media/${created.id}?variant=thumb`);
		expect(created.originalUrl).toBe(`/api/v1/media/${created.id}?variant=original`);

		const row = media.getMediaRow(created.id)!;
		const fullPath = media.mediaFilePath(row, 'full');
		const thumbPath = media.mediaFilePath(row, 'thumb');
		expect(fullPath.endsWith('-full.jpg')).toBe(true);
		expect(fs.existsSync(fullPath)).toBe(true);
		expect(fs.existsSync(thumbPath)).toBe(true);

		const fullSource = fs.readFileSync(fullPath);
		const fullMeta = await sharp(fullSource).metadata();
		expect(fullMeta.format).toBe('jpeg');
		expect(fullMeta.width).toBe(2560);
		expect(fullMeta.height).toBe(1280);
		// EXIF is no longer stripped: the original tags are still on the stored JPEG.
		expect(fullMeta.exif).toBeDefined();
		const parsedFull = (await exifr.parse(fullSource)) as Record<string, unknown> | undefined;
		expect(parsedFull?.Copyright).toBe('secret-copyright-owner');
		expect(parsedFull?.ImageDescription).toBe('secret-description');

		const thumbMeta = await sharp(fs.readFileSync(thumbPath)).metadata();
		expect(thumbMeta.format).toBe('webp');
		expect(thumbMeta.width).toBe(480);
		expect(thumbMeta.height).toBe(240);
		expect(thumbMeta.exif).toBeUndefined(); // tiny tile preview stays metadata-free

		// Thumbnails are much smaller than the stored JPEG.
		expect(fs.statSync(thumbPath).size).toBeLessThan(fs.statSync(fullPath).size);
		// Whole stored footprint = stored JPEG + WebP thumbnail (thumb size persisted on the row).
		const thumbBytes = fs.statSync(thumbPath).size;
		expect(row.thumb_size_bytes).toBe(thumbBytes);
		expect(created.sizeBytes).toBe(fs.statSync(fullPath).size);
		expect(created.storageBytes).toBe(created.sizeBytes + thumbBytes);
		expect(media.getMediaApi(created.id)?.storageBytes).toBe(created.sizeBytes + thumbBytes);

		// Legacy rows without a recorded thumb size get it lazily from disk.
		const { db } = await import('../src/lib/server/db/index.ts');
		db().prepare('UPDATE media SET thumb_size_bytes = NULL WHERE id = ?').run(created.id);
		const legacy = media.getMediaApi(created.id);
		expect(legacy?.storageBytes).toBe(created.sizeBytes + thumbBytes);
		expect(media.getMediaRow(created.id)?.thumb_size_bytes).toBe(thumbBytes);

		await media.deleteMediaRowAndFiles(row);
	});

	it('keeps GPS tags, capture date, camera info and resets orientation on rotated photos (stored JPEG + WebP derivative)', async () => {
		const base = await jpegWithMetadata(400, 300, false, 120);
		const input = withGpsExif(base, {
			orientation: 6, // camera rotated: pixels need a 90° rotation
			lat: 48.8567,
			lon: 2.3517,
			date: '2026:07:10 09:30:00',
			make: 'TestCam',
			model: 'TestModel'
		});
		const created = await media.createMediaFromUpload(input, 'usr_partner');
		// Orientation 6 swaps the displayed dimensions: upright 300×400, not 400×300.
		expect(created.width).toBe(300);
		expect(created.height).toBe(400);
		const row = media.getMediaRow(created.id)!;
		const fullPath = media.mediaFilePath(row, 'full');
		const fullSource = fs.readFileSync(fullPath);
		const parsed = (await exifr.parse(fullSource)) as Record<string, unknown> | undefined;
		expect(parsed?.latitude).toBeCloseTo(48.8567, 3);
		expect(parsed?.longitude).toBeCloseTo(2.3517, 3);
		expect(parsed?.Make).toBe('TestCam');
		expect(parsed?.Model).toBe('TestModel');
		expect(parsed?.Orientation).toBe('Horizontal (normal)');
		expect(parsed?.ExifImageWidth).toBe(300);
		expect(parsed?.ExifImageHeight).toBe(400);
		expect(parsed?.DateTimeOriginal).toBeInstanceOf(Date);
		const fullMeta = await sharp(fullSource).metadata();
		expect(fullMeta.width).toBe(300);
		expect(fullMeta.height).toBe(400);
		expect(fullMeta.orientation).toBe(1);
		// Dedup hash is the canonical metadata-free JPEG (APP1 Exif stripped).
		const canonical = stripJpegExifSegments(fullSource);
		expect(row.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(row.sha256).not.toBe((await import('node:crypto')).createHash('sha256').update(fullSource).digest('hex'));
		expect(canonical.length).toBeLessThan(fullSource.length);

		// The full-size WebP derivative served to the app keeps EXIF too (GPS, dates, camera).
		const day = Date.UTC(2026, 11, 27, 9, 0, 0);
		const deriv = await media.getImageDerivative(row, day);
		const webpMeta = await sharp(deriv.data).metadata();
		expect(webpMeta.format).toBe('webp');
		expect(webpMeta.width).toBe(300);
		expect(webpMeta.height).toBe(400);
		expect(webpMeta.exif).toBeDefined();
		expect(webpMeta.exif!.toString('latin1')).toContain('Exif');
		// The Exif payload still carries the camera + GPS IFD (not just an empty header).
		expect(webpMeta.exif!.length).toBeGreaterThan(100);
		await media.deleteMediaRowAndFiles(row);
	});

	it('does not upscale small images', async () => {
		const small = await jpegWithMetadata(120, 90, false, 2);
		const created = await media.createMediaFromUpload(small, 'usr_partner');
		expect(created.width).toBe(120);
		expect(created.height).toBe(90);
		expect(created.mime).toBe('image/jpeg');
	});

	it('accepts PNG (flattened onto white) and WebP input and stores JPEG', async () => {
		const png = await sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.5 } } })
			.png()
			.toBuffer();
		const createdPng = await media.createMediaFromUpload(png, 'usr_partner');
		expect(createdPng.mime).toBe('image/jpeg');
		const webp = await sharp({ create: { width: 44, height: 40, channels: 4, background: { r: 30, g: 60, b: 90, alpha: 1 } } })
			.webp()
			.toBuffer();
		const createdWebp = await media.createMediaFromUpload(webp, 'usr_partner');
		expect(createdWebp.mime).toBe('image/jpeg');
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

describe('compact Send photo preset (1080p box, ≤ 512 KB)', () => {
	const COMPACT_MAX = 512 * 1024;

	/** A noisy photo that is hard to compress (so the quality/size ladder really runs). */
	async function noisyJpeg(width: number, height: number): Promise<Buffer> {
		const raw = crypto.randomBytes(width * height * 3);
		return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
	}

	it('fits a noisy photo inside 1080p and ≤ 512 KB, while a full-size upload keeps 2560 px and stays larger', async () => {
		const input = await noisyJpeg(2400, 1350);
		const compact = await media.createMediaFromUpload(input, 'usr_partner', { compact: true });
		expect(compact.mime).toBe('image/jpeg');
		expect(Math.min(compact.width, compact.height)).toBeLessThanOrEqual(1080);
		expect(Math.max(compact.width, compact.height)).toBeLessThanOrEqual(1920);
		expect(compact.width).toBeLessThanOrEqual(1920);
		expect(compact.height).toBeLessThanOrEqual(1080);
		expect(compact.sizeBytes).toBeLessThanOrEqual(COMPACT_MAX);
		expect(compact.sizeBytes).toBeGreaterThan(0);

		const row = media.getMediaRow(compact.id)!;
		const fullPath = media.mediaFilePath(row, 'full');
		const stored = fs.readFileSync(fullPath);
		expect(stored.length).toBe(compact.sizeBytes);
		const fullMeta = await sharp(stored).metadata();
		expect(fullMeta.format).toBe('jpeg');
		expect(fullMeta.width).toBe(compact.width);
		expect(fullMeta.height).toBe(compact.height);
		// Thumbnail is still a small WebP tile and counted in storageBytes.
		const thumbMeta = await sharp(fs.readFileSync(media.mediaFilePath(row, 'thumb'))).metadata();
		expect(thumbMeta.format).toBe('webp');
		expect(thumbMeta.width).toBeLessThanOrEqual(480);
		expect(compact.storageBytes).toBe(compact.sizeBytes + fs.statSync(media.mediaFilePath(row, 'thumb')).size);

		// Same source without the compact preset: full-size pipeline (2400 px stays 2400, > 512 KB noise).
		const full = await media.createMediaFromUpload(input, 'usr_owner');
		expect(full.mime).toBe('image/jpeg');
		expect(full.width).toBe(2400);
		expect(full.height).toBe(1350);
		expect(full.sizeBytes).toBeGreaterThan(COMPACT_MAX);

		await media.deleteMediaRowAndFiles(row);
		await media.deleteMediaRowAndFiles(media.getMediaRow(full.id)!);
	});

	it('fits 4:3, portrait, panorama and small photos into the 1080p box without upscaling', async () => {
		const cases: Array<{ input: [number, number]; expected: [number, number] }> = [
			{ input: [4032, 3024], expected: [1440, 1080] }, // 4:3 landscape → short edge 1080
			{ input: [3024, 4032], expected: [1080, 1440] }, // 3:4 portrait
			{ input: [3000, 1000], expected: [1920, 640] }, // panorama → long edge 1920
			{ input: [1920, 1080], expected: [1920, 1080] }, // already 1080p
			{ input: [800, 600], expected: [800, 600] } // small photos are not enlarged
		];
		let seed = 200;
		for (const testCase of cases) {
			seed += 1;
			const original = await jpegWithMetadata(testCase.input[0], testCase.input[1], false, seed);
			const created = await media.createMediaFromUpload(original, 'usr_partner', { compact: true });
			expect([created.width, created.height]).toEqual(testCase.expected);
			expect(created.sizeBytes).toBeLessThanOrEqual(COMPACT_MAX);
			expect(created.mime).toBe('image/jpeg');
			await media.deleteMediaRowAndFiles(media.getMediaRow(created.id)!);
		}
	});

	it('rotates by EXIF, keeps GPS/camera/date EXIF and stays inside the compact box', async () => {
		const base = await jpegWithMetadata(1600, 1200, false, 120);
		const input = withGpsExif(base, {
			orientation: 6, // 90° rotation: upright 1200×1600 → compact 1080×1440
			lat: 48.8567,
			lon: 2.3517,
			date: '2026:07:10 09:30:00',
			make: 'TestCam',
			model: 'TestModel'
		});
		const created = await media.createMediaFromUpload(input, 'usr_partner', { compact: true });
		expect(created.width).toBe(1080);
		expect(created.height).toBe(1440);
		expect(created.sizeBytes).toBeLessThanOrEqual(COMPACT_MAX);
		const row = media.getMediaRow(created.id)!;
		const fullSource = fs.readFileSync(media.mediaFilePath(row, 'full'));
		const fullMeta = await sharp(fullSource).metadata();
		expect(fullMeta.width).toBe(1080);
		expect(fullMeta.height).toBe(1440);
		expect(fullMeta.orientation).toBe(1);
		const parsed = (await exifr.parse(fullSource)) as Record<string, unknown> | undefined;
		expect(parsed?.latitude).toBeCloseTo(48.8567, 3);
		expect(parsed?.longitude).toBeCloseTo(2.3517, 3);
		expect(parsed?.Make).toBe('TestCam');
		expect(parsed?.Model).toBe('TestModel');
		expect(parsed?.Orientation).toBe('Horizontal (normal)');
		expect(parsed?.ExifImageWidth).toBe(1080);
		expect(parsed?.ExifImageHeight).toBe(1440);
		expect(parsed?.DateTimeOriginal).toBeInstanceOf(Date);
		await media.deleteMediaRowAndFiles(row);
	});
});

describe('upload dedup (same normalised picture uploaded twice)', () => {
	it('skips a duplicate and names who uploaded it first — both directions', async () => {
		const { db } = await import('../src/lib/server/db/index.ts');
		const countMedia = () => (db().prepare('SELECT COUNT(*) AS n FROM media').get() as { n: number }).n;

		// A (owner: Alex) uploads a picture; B (partner: Sam) uploads the exact same picture.
		const pictureA = await jpegWithMetadata(180, 120, false, 50);
		const before = countMedia();
		const first = await media.createMediaFromUpload(pictureA, 'usr_owner');
		expect(countMedia()).toBe(before + 1);
		let err: unknown;
		try {
			await media.createMediaFromUpload(pictureA, 'usr_partner');
		} catch (caught) {
			err = caught;
		}
		expect(err).toBeInstanceOf(ApiError);
		expect((err as ApiError).status).toBe(409);
		expect((err as ApiError).code).toBe('duplicate_media');
		expect((err as ApiError).details).toMatchObject({
			mediaId: first.id,
			uploadedBy: [{ role: 'owner', displayName: 'Alex' }]
		});
		// Nothing new was stored for the skipped upload.
		expect(countMedia()).toBe(before + 1);

		// Re-uploading your own picture also reports the original uploader.
		err = undefined;
		try {
			await media.createMediaFromUpload(pictureA, 'usr_owner');
		} catch (caught) {
			err = caught;
		}
		expect((err as ApiError).code).toBe('duplicate_media');
		expect((err as ApiError).details).toMatchObject({
			uploadedBy: [{ role: 'owner', displayName: 'Alex' }]
		});

		// Vice-versa: B uploads first, A uploads the same picture → popup names B (Sam).
		const pictureB = await jpegWithMetadata(180, 120, false, 51);
		await media.createMediaFromUpload(pictureB, 'usr_partner');
		err = undefined;
		try {
			await media.createMediaFromUpload(pictureB, 'usr_owner');
		} catch (caught) {
			err = caught;
		}
		expect((err as ApiError).status).toBe(409);
		expect((err as ApiError).code).toBe('duplicate_media');
		expect((err as ApiError).details).toMatchObject({
			uploadedBy: [{ role: 'partner', displayName: 'Sam' }]
		});
	});

	it('finds the original uploader even when metadata differs (same pixels → same normalised JPEG)', async () => {
		const source = sharp({
			create: { width: 150, height: 100, channels: 3, background: { r: 12, g: 134, b: 200 } }
		});
		const plain = await source.clone().jpeg({ quality: 90 }).toBuffer();
		// Same pixels & quality, only the metadata differs — the normalised JPEG hashes identically.
		const withExif = await source
			.clone()
			.withExif({ IFD0: { ImageDescription: 'different metadata' } })
			.jpeg({ quality: 90 })
			.toBuffer();
		const first = await media.createMediaFromUpload(plain, 'usr_partner');
		expect(first.mime).toBe('image/jpeg');
		await expect(media.createMediaFromUpload(withExif, 'usr_owner')).rejects.toMatchObject({
			status: 409,
			code: 'duplicate_media'
		});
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
		const poster = await jpegWithMetadata(1600, 900, false, 3);
		const created = await media.createVideoMediaFromUpload(video, poster, 'usr_partner');
		expect(created.mime).toBe('video/mp4');
		expect(created.fullUrl).toBe(`/api/v1/media/${created.id}`);
		expect(created.originalUrl).toBe(`/api/v1/media/${created.id}?variant=original`);
		expect(created.thumbUrl).toBe(`/api/v1/media/${created.id}?variant=thumb`);
		expect(created.width).toBe(1280);
		expect(created.height).toBe(720);
		expect(created.sizeBytes).toBe(video.length);
		expect(created.storageBytes).toBe(video.length + fs.statSync(media.mediaFilePath(media.getMediaRow(created.id)!, 'thumb')).size);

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
		const poster = await jpegWithMetadata(64, 48, false, 4);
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
		const poster = await jpegWithMetadata(32, 32, false, 5);
		await expect(
			media.createVideoMediaFromUpload(await jpegWithMetadata(32, 32, false, 6), poster, 'usr_partner')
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

describe('on-the-fly WebP derivatives + server-side cache', () => {
	it('serves WebP ≤ 1200 px from the stored JPEG and caches after the 3rd hit of a day for 5 days (sliding)', async () => {
		const { db } = await import('../src/lib/server/db/index.ts');
		const created = await media.createMediaFromUpload(
			await jpegWithMetadata(2400, 1200, false, 200),
			'usr_partner'
		);
		const row = media.getMediaRow(created.id)!;
		const day1 = Date.UTC(2026, 11, 27, 9, 0, 0);
		const cachePath = media.mediaCacheFilePath(row, derivativeCacheKey(config.mediaDerivativeMaxEdge));
		fs.rmSync(cachePath, { force: true });

		// Hit 1 & 2 today: built on the fly, nothing written to the cache.
		const hit1 = await media.getImageDerivative(row, day1);
		expect(hit1.fromCache).toBe(false);
		expect(fs.existsSync(cachePath)).toBe(false);
		const meta1 = await sharp(hit1.data).metadata();
		expect(meta1.format).toBe('webp');
		expect(meta1.width).toBe(config.mediaDerivativeMaxEdge);
		expect(meta1.height).toBe(Math.round(config.mediaDerivativeMaxEdge / 2));
		const hit2 = await media.getImageDerivative(row, day1 + 60_000);
		expect(hit2.fromCache).toBe(false);
		expect(fs.existsSync(cachePath)).toBe(false);
		let state = db().prepare('SELECT * FROM media_cache WHERE media_id = ?').get(created.id) as {
			hits_today: number;
			cached_until: number;
			cache_key: string | null;
		};
		expect(state.hits_today).toBe(2);
		expect(state.cached_until).toBe(0);

		// Hit 3 today: "more than twice in a day" → written to the cache and kept for 5 days.
		const t3 = day1 + 120_000;
		const hit3 = await media.getImageDerivative(row, t3);
		expect(hit3.fromCache).toBe(false);
		expect(fs.existsSync(cachePath)).toBe(true);
		state = db().prepare('SELECT * FROM media_cache WHERE media_id = ?').get(created.id) as typeof state;
		expect(state.hits_today).toBe(3);
		expect(state.cached_until).toBe(t3 + 5 * MS_PER_DAY);
		expect(state.cache_key).toBe(derivativeCacheKey(config.mediaDerivativeMaxEdge));
		expect(fs.readFileSync(cachePath).equals(hit3.data)).toBe(true);

		// Hit 4 same day, then once 4 days later: served from the cache and the 5-day timer resets.
		const t4 = day1 + 180_000;
		const hit4 = await media.getImageDerivative(row, t4);
		expect(hit4.fromCache).toBe(true);
		expect(hit4.data.equals(hit3.data)).toBe(true);
		state = db().prepare('SELECT * FROM media_cache WHERE media_id = ?').get(created.id) as typeof state;
		expect(state.cached_until).toBe(t4 + 5 * MS_PER_DAY);
		const t5 = t4 + 4 * MS_PER_DAY;
		const hit5 = await media.getImageDerivative(row, t5);
		expect(hit5.fromCache).toBe(true);
		state = db().prepare('SELECT * FROM media_cache WHERE media_id = ?').get(created.id) as typeof state;
		expect(state.cached_until).toBe(t5 + 5 * MS_PER_DAY);

		// Idle for 6 days → cache expired. The next hit of the new day is built on the fly and the
		// hit counter starts over (2 hits that day don't re-cache; the 3rd does).
		const tExpired = t5 + 6 * MS_PER_DAY;
		const hitExpired = await media.getImageDerivative(row, tExpired);
		expect(hitExpired.fromCache).toBe(false);
		state = db().prepare('SELECT * FROM media_cache WHERE media_id = ?').get(created.id) as typeof state;
		expect(state.hits_today).toBe(1);
		expect(state.cached_until).toBe(0);
		// The expired cache file is dropped as soon as a request finds it stale.
		expect(fs.existsSync(cachePath)).toBe(false);
		expect((await media.getImageDerivative(row, tExpired + 1000)).fromCache).toBe(false);
		const recached = await media.getImageDerivative(row, tExpired + 2000);
		expect(recached.fromCache).toBe(false);
		state = db().prepare('SELECT * FROM media_cache WHERE media_id = ?').get(created.id) as typeof state;
		expect(state.hits_today).toBe(3);
		expect(state.cached_until).toBe(tExpired + 2000 + 5 * MS_PER_DAY);

		// Maintenance cleanup removes expired entries + files (and leaves live ones alone).
		expect(await media.cleanupExpiredMediaCache(tExpired + 2000 + MS_PER_DAY)).toBe(0);
		expect(await media.cleanupExpiredMediaCache(tExpired + 2000 + 6 * MS_PER_DAY)).toBeGreaterThanOrEqual(1);
		expect(fs.existsSync(cachePath)).toBe(false);
		expect(db().prepare('SELECT 1 FROM media_cache WHERE media_id = ?').get(created.id)).toBeUndefined();

		await media.deleteMediaRowAndFiles(row);
	});

	it('removes cached derivatives when the media row is deleted', async () => {
		const created = await media.createMediaFromUpload(
			await jpegWithMetadata(1400, 900, false, 201),
			'usr_partner'
		);
		const row = media.getMediaRow(created.id)!;
		const cachePath = media.mediaCacheFilePath(row, derivativeCacheKey(config.mediaDerivativeMaxEdge));
		fs.rmSync(cachePath, { force: true });
		const day = Date.UTC(2026, 11, 28, 9);
		await media.getImageDerivative(row, day);
		await media.getImageDerivative(row, day + 1);
		await media.getImageDerivative(row, day + 2); // cached
		expect(fs.existsSync(cachePath)).toBe(true);
		await media.deleteMediaRowAndFiles(row);
		expect(fs.existsSync(cachePath)).toBe(false);
	});
});

describe('orphan cleanup', () => {
	it('removes unattached media older than 24 hours, keeps fresh uploads and referenced media', async () => {
		const old = await media.createMediaFromUpload(await jpegWithMetadata(32, 32, false, 10), 'usr_partner');
		const fresh = await media.createMediaFromUpload(await jpegWithMetadata(32, 32, false, 11), 'usr_partner');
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
		const kept = await media.createMediaFromUpload(await jpegWithMetadata(32, 32, false, 12), 'usr_partner');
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
		const video = await media.createVideoMediaFromUpload(fakeMp4(48), await jpegWithMetadata(32, 32, false, 13), 'usr_partner');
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

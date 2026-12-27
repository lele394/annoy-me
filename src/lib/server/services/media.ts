import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import sharp, { type OutputInfo } from 'sharp';
import { config } from '../config';
import { db, tx } from '../db';
import { newId, sha256hexBytes } from '../ids';
import { ApiError } from '../http';
import { LIMITS } from '#lib/shared/constants.ts';
import type { MessageMedia } from '#lib/shared/types.ts';

interface MediaRow {
	id: string;
	sender_id: string;
	mime: string;
	width: number;
	height: number;
	size_bytes: number;
	sha256: string;
	storage_key: string;
	created_at: number;
}

function mediaToApi(row: MediaRow): MessageMedia {
	return {
		id: row.id,
		width: row.width,
		height: row.height,
		mime: row.mime,
		sizeBytes: row.size_bytes,
		thumbUrl: `/api/v1/media/${row.id}?variant=thumb`,
		fullUrl: `/api/v1/media/${row.id}`
	};
}

type Sniffed = 'jpeg' | 'png' | 'webp';

/** Detect allowed image formats by magic bytes only. */
export function sniffImage(buffer: Uint8Array): Sniffed | null {
	if (buffer.length < 12) return null;
	if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
	if (
		buffer[0] === 0x89 &&
		buffer[1] === 0x50 &&
		buffer[2] === 0x4e &&
		buffer[3] === 0x47 &&
		buffer[4] === 0x0d &&
		buffer[5] === 0x0a &&
		buffer[6] === 0x1a &&
		buffer[7] === 0x0a
	) {
		return 'png';
	}
	if (
		buffer[0] === 0x52 &&
		buffer[1] === 0x49 &&
		buffer[2] === 0x46 &&
		buffer[3] === 0x46 &&
		buffer[8] === 0x57 &&
		buffer[9] === 0x45 &&
		buffer[10] === 0x42 &&
		buffer[11] === 0x50
	) {
		return 'webp';
	}
	return null;
}

export type SniffedVideo = { format: 'mp4' | 'mov' | 'webm'; mime: 'video/mp4' | 'video/quicktime' | 'video/webm' };

/**
 * Detect allowed video containers by magic bytes only: MP4 / QuickTime (ISO BMFF `ftyp`) and
 * WebM (EBML with DocType `webm`). Audio-only M4A and Matroska (.mkv) are rejected.
 */
export function sniffVideo(buffer: Uint8Array): SniffedVideo | null {
	if (buffer.length < 12) return null;
	// WebM: EBML header (1A 45 DF A3) and the "webm" DocType within the first 64 bytes.
	if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
		const head = Buffer.from(buffer.subarray(0, Math.min(buffer.length, 64))).toString('latin1');
		return head.includes('webm') ? { format: 'webm', mime: 'video/webm' } : null;
	}
	// ISO BMFF: [size:4] "ftyp" [major brand:4] …
	if (buffer[4] === 0x66 && buffer[5] === 0x74 && buffer[6] === 0x79 && buffer[7] === 0x70) {
		const major = Buffer.from(buffer.subarray(8, 12)).toString('latin1');
		if (major === 'qt  ') return { format: 'mov', mime: 'video/quicktime' };
		if (major === 'm4a ' || major === 'M4A ') return null; // audio-only
		return { format: 'mp4', mime: 'video/mp4' };
	}
	return null;
}

const VIDEO_FULL_EXT: Record<string, string> = {
	'video/mp4': 'mp4',
	'video/quicktime': 'mov',
	'video/webm': 'webm'
};

/**
 * Storage filenames for a media row. Images: `-full.webp` + `-thumb.webp`. Videos: the original
 * video file as `-full.<mp4|mov|webm>` + the client-generated poster frame as `-thumb.webp`.
 */
function storagePaths(storageKey: string, mime = 'image/webp'): { full: string; thumb: string } {
	const base = path.join(config.uploadsDir, ...storageKey.split('/'));
	const ext = VIDEO_FULL_EXT[mime] ?? 'webp';
	return { full: `${base}-full.${ext}`, thumb: `${base}-thumb.webp` };
}

async function writeAtomic(file: string, data: Buffer): Promise<void> {
	await fsp.mkdir(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	await fsp.writeFile(tmp, data);
	await fsp.rename(tmp, file);
}

/** Validate, re-encode (EXIF stripped), store files and insert the media row. */
export async function createMediaFromUpload(
	buffer: Buffer,
	senderId: string
): Promise<MessageMedia> {
	if (buffer.length > LIMITS.maxUploadBytes) {
		throw new ApiError(413, 'payload_too_large', 'That image is too large.');
	}
	const sniffed = sniffImage(buffer);
	if (!sniffed) {
		throw new ApiError(415, 'unsupported_media_type', 'Only JPEG, PNG and WebP images are accepted.');
	}
	let full: { data: Buffer; info: OutputInfo };
	let thumb: { data: Buffer; info: OutputInfo };
	try {
		const input = () =>
			sharp(buffer, { limitInputPixels: LIMITS.maxSourcePixels, failOn: 'error' });
		const meta = await input().metadata();
		if (!meta.width || !meta.height) {
			throw new Error('missing dimensions');
		}
		if (meta.width * meta.height > LIMITS.maxSourcePixels) {
			throw new ApiError(422, 'image_unprocessable', 'That image has too many pixels.');
		}
		full = await input()
			.rotate()
			.resize({
				width: LIMITS.mediaLongEdge,
				height: LIMITS.mediaLongEdge,
				fit: 'inside',
				withoutEnlargement: true
			})
			.webp({ quality: 82 })
			.toBuffer({ resolveWithObject: true });
		thumb = await input()
			.rotate()
			.resize({
				width: LIMITS.thumbLongEdge,
				height: LIMITS.thumbLongEdge,
				fit: 'inside',
				withoutEnlargement: true
			})
			.webp({ quality: 75 })
			.toBuffer({ resolveWithObject: true });
	} catch (err) {
		if (err instanceof ApiError) throw err;
		throw new ApiError(422, 'image_unprocessable', "Couldn't process that image — try another one.");
	}

	const id = newId('med', 16);
	const now = new Date();
	const yyyy = String(now.getUTCFullYear());
	const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
	const storageKey = `${yyyy}/${mm}/${id}`;
	const paths = storagePaths(storageKey);
	await writeAtomic(paths.full, full.data);
	await writeAtomic(paths.thumb, thumb.data);
	const row: MediaRow = {
		id,
		sender_id: senderId,
		mime: 'image/webp',
		width: full.info.width,
		height: full.info.height,
		size_bytes: full.data.length,
		sha256: sha256hexBytes(full.data),
		storage_key: storageKey,
		created_at: Date.now()
	};
	try {
		db()
			.prepare(
				`INSERT INTO media (id, sender_id, mime, width, height, size_bytes, sha256, storage_key, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.run(
				row.id,
				row.sender_id,
				row.mime,
				row.width,
				row.height,
				row.size_bytes,
				row.sha256,
				row.storage_key,
				row.created_at
			);
	} catch (err) {
		await fsp.rm(paths.full, { force: true }).catch(() => {});
		await fsp.rm(paths.thumb, { force: true }).catch(() => {});
		throw err;
	}
	return mediaToApi(row);
}

/**
 * Store a trip video: the original video bytes (MP4 / MOV / WebM, ≤ 100 MB, no server
 * transcode) plus a poster frame image sent by the client (generated from the video in the
 * browser) re-encoded to WebP ≤ 1280 px. The poster is the thumbnail everywhere (tiles, pins,
 * `<video poster>`).
 */
export async function createVideoMediaFromUpload(
	video: Buffer,
	poster: Buffer,
	senderId: string
): Promise<MessageMedia> {
	if (video.length > LIMITS.maxVideoUploadBytes) {
		const mb = Math.round(LIMITS.maxVideoUploadBytes / (1024 * 1024));
		throw new ApiError(413, 'payload_too_large', `That video is too large (max ${mb} MB).`);
	}
	const sniffed = sniffVideo(video);
	if (!sniffed) {
		throw new ApiError(415, 'unsupported_media_type', 'Only MP4, MOV and WebM videos are accepted.');
	}
	if (!poster || poster.length === 0) {
		throw new ApiError(400, 'validation_error', 'A poster image is required with a video.');
	}
	if (poster.length > LIMITS.videoPosterMaxBytes) {
		throw new ApiError(413, 'payload_too_large', 'That video poster is too large.');
	}
	if (!sniffImage(poster)) {
		throw new ApiError(415, 'unsupported_media_type', 'The video poster must be a JPEG, PNG or WebP image.');
	}
	let thumb: { data: Buffer; info: OutputInfo };
	try {
		thumb = await sharp(poster, { limitInputPixels: LIMITS.maxSourcePixels, failOn: 'error' })
			.rotate()
			.resize({
				width: LIMITS.videoPosterLongEdge,
				height: LIMITS.videoPosterLongEdge,
				fit: 'inside',
				withoutEnlargement: true
			})
			.webp({ quality: 78 })
			.toBuffer({ resolveWithObject: true });
	} catch {
		throw new ApiError(422, 'image_unprocessable', "Couldn't process that video poster — try another one.");
	}

	const id = newId('med', 16);
	const now = new Date();
	const yyyy = String(now.getUTCFullYear());
	const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
	const storageKey = `${yyyy}/${mm}/${id}`;
	const paths = storagePaths(storageKey, sniffed.mime);
	await writeAtomic(paths.full, video);
	await writeAtomic(paths.thumb, thumb.data);
	const row: MediaRow = {
		id,
		sender_id: senderId,
		mime: sniffed.mime,
		width: thumb.info.width,
		height: thumb.info.height,
		size_bytes: video.length,
		sha256: sha256hexBytes(video),
		storage_key: storageKey,
		created_at: Date.now()
	};
	try {
		db()
			.prepare(
				`INSERT INTO media (id, sender_id, mime, width, height, size_bytes, sha256, storage_key, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.run(
				row.id,
				row.sender_id,
				row.mime,
				row.width,
				row.height,
				row.size_bytes,
				row.sha256,
				row.storage_key,
				row.created_at
			);
	} catch (err) {
		await fsp.rm(paths.full, { force: true }).catch(() => {});
		await fsp.rm(paths.thumb, { force: true }).catch(() => {});
		throw err;
	}
	return mediaToApi(row);
}

export function getMediaRow(id: string): MediaRow | undefined {
	return db().prepare('SELECT * FROM media WHERE id = ?').get(id) as MediaRow | undefined;
}

export function getMediaApi(id: string): MessageMedia | null {
	const row = getMediaRow(id);
	return row ? mediaToApi(row) : null;
}

export function mediaApiFromRow(row: MediaRow): MessageMedia {
	return mediaToApi(row);
}

export function mediaFilePath(row: MediaRow, variant: 'full' | 'thumb'): string {
	const paths = storagePaths(row.storage_key, row.mime);
	return variant === 'thumb' ? paths.thumb : paths.full;
}

export async function deleteMediaRowAndFiles(row: MediaRow): Promise<void> {
	const paths = storagePaths(row.storage_key, row.mime);
	await fsp.rm(paths.full, { force: true }).catch(() => {});
	await fsp.rm(paths.thumb, { force: true }).catch(() => {});
	db().prepare('DELETE FROM media WHERE id = ?').run(row.id);
}

/** Delete media if neither a message nor a trip photo references it anymore. */
export async function deleteMediaIfUnreferenced(mediaId: string): Promise<void> {
	const row = getMediaRow(mediaId);
	if (!row) return;
	const ref = db().prepare('SELECT COUNT(*) AS n FROM messages WHERE media_id = ?').get(mediaId) as {
		n: number;
	};
	if (ref.n > 0) return;
	const tripRef = db().prepare('SELECT COUNT(*) AS n FROM trip_images WHERE media_id = ?').get(mediaId) as {
		n: number;
	};
	if (tripRef.n > 0) return;
	await deleteMediaRowAndFiles(row);
}

/** Remove uploads that were never attached to a message or a trip within 24 hours. */
export async function cleanupOrphanMedia(now = Date.now()): Promise<number> {
	const cutoff = now - 24 * 60 * 60 * 1000;
	const rows = db()
		.prepare(
			`SELECT m.* FROM media m
			 WHERE m.created_at < ?
			   AND NOT EXISTS (SELECT 1 FROM messages msg WHERE msg.media_id = m.id)
			   AND NOT EXISTS (SELECT 1 FROM trip_images ti WHERE ti.media_id = m.id)`
		)
		.all(cutoff) as unknown as MediaRow[];
	for (const row of rows) {
		await deleteMediaRowAndFiles(row);
	}
	return rows.length;
}

/** Best-effort directory size for the owner's Data section. */
export function uploadsDiskUsage(): number {
	let total = 0;
	const stack = [config.uploadsDir];
	while (stack.length) {
		const dir = stack.pop()!;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) stack.push(full);
			else {
				try {
					total += fs.statSync(full).size;
				} catch {
					// ignore races
				}
			}
		}
	}
	return total;
}

export { tx };

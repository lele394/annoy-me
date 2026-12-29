import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import sharp, { type OutputInfo, type Sharp } from 'sharp';
import { config } from '../config';
import { db, tx } from '../db';
import { newId, sha256hexBytes } from '../ids';
import { ApiError } from '../http';
import {
	isTripStorageKey,
	mediaDerivativeCachePath,
	mediaStoragePaths,
	pruneEmptyDirs,
	relocateStoredMedia,
	removeDerivativeCacheFiles,
	storageKeyBasePath,
	tripStorageKey
} from '../media-paths.ts';
import { LIMITS } from '#lib/shared/constants.ts';
import { stripJpegExifSegments } from '#lib/shared/exif.ts';
import { fitCompactPhoto } from '#lib/shared/photo-compress.ts';
import {
	decideMediaCacheHit,
	derivativeCacheKey,
	type MediaCacheState
} from '#lib/shared/media-cache.ts';
import type { DuplicateMediaDetails, DuplicateUploader } from '#lib/shared/duplicates.ts';
import type { MessageMedia, Role } from '#lib/shared/types.ts';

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
	duration_ms: number | null;
	/** Stored thumbnail/poster size; NULL on legacy rows (filled lazily from disk). */
	thumb_size_bytes: number | null;
}

/**
 * Stored thumbnail/poster size. New rows store it at upload time; legacy rows get it from the
 * file on disk once and are updated in place (voice rows have no thumbnail → 0).
 */
function thumbSizeBytes(row: MediaRow): number {
	if (row.thumb_size_bytes !== null && row.thumb_size_bytes !== undefined) return row.thumb_size_bytes;
	let bytes = 0;
	try {
		bytes = fs.statSync(storagePaths(row.storage_key, row.mime).thumb).size;
	} catch {
		bytes = 0;
	}
	try {
		db()
			.prepare('UPDATE media SET thumb_size_bytes = ? WHERE id = ? AND thumb_size_bytes IS NULL')
			.run(bytes, row.id);
	} catch {
		// best effort — the response still carries the measured size
	}
	return bytes;
}

function mediaToApi(row: MediaRow): MessageMedia {
	const thumbBytes = thumbSizeBytes(row);
	return {
		id: row.id,
		width: row.width,
		height: row.height,
		mime: row.mime,
		sizeBytes: row.size_bytes,
		thumbUrl: `/api/v1/media/${row.id}?variant=thumb`,
		fullUrl: `/api/v1/media/${row.id}`,
		originalUrl: `/api/v1/media/${row.id}?variant=original`,
		durationMs: row.duration_ms ?? null,
		// Whole upload footprint on the server: full file + thumbnail/poster.
		storageBytes: row.size_bytes + thumbBytes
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

export type SniffedAudio = {
	format: 'webm' | 'mp4' | 'ogg';
	mime: 'audio/webm' | 'audio/mp4' | 'audio/ogg';
};

/**
 * Detect allowed voice-recording containers by magic bytes only: WebM/Opus (Chrome, Firefox),
 * MP4/M4A (Safari) and Ogg (Firefox fallback). The caller decides that the upload is a voice
 * message (`kind=voice`), because WebM and MP4 are also video containers.
 */
export function sniffAudio(buffer: Uint8Array): SniffedAudio | null {
	if (buffer.length < 12) return null;
	// WebM: EBML header (1A 45 DF A3) with the "webm" DocType in the first 64 bytes.
	if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
		const head = Buffer.from(buffer.subarray(0, Math.min(buffer.length, 64))).toString('latin1');
		return head.includes('webm') ? { format: 'webm', mime: 'audio/webm' } : null;
	}
	// Ogg: "OggS" capture pattern.
	if (buffer[0] === 0x4f && buffer[1] === 0x67 && buffer[2] === 0x67 && buffer[3] === 0x53) {
		return { format: 'ogg', mime: 'audio/ogg' };
	}
	// ISO BMFF: [size:4] "ftyp" [major brand:4] … (Safari records audio/mp4 with mp42 / M4A / isom).
	if (buffer[4] === 0x66 && buffer[5] === 0x74 && buffer[6] === 0x79 && buffer[7] === 0x70) {
		const major = Buffer.from(buffer.subarray(8, 12)).toString('latin1');
		if (['avif', 'avis', 'heic', 'heix', 'mif1', 'msf1'].includes(major)) return null;
		return { format: 'mp4', mime: 'audio/mp4' };
	}
	return null;
}

/**
 * Storage filenames for a media row. Regular uploads live under `DATA_DIR/uploads/YYYY/MM/…`,
 * trip uploads under `DATA_DIR/trips/<tripId>/…` (storage_key `trips/<tripId>/<id>`). Images:
 * `-full.jpg` (JPEG, good quality) + `-thumb.webp`. Older image rows: `-full.webp` +
 * `-thumb.webp`. Videos: the original video file as `-full.<mp4|mov|webm>` + the client-generated
 * poster frame as `-thumb.webp`. Voice recordings: the original audio file as
 * `-full.<webm|m4a|ogg>` (no thumbnail).
 */
function storagePaths(storageKey: string, mime = 'image/jpeg'): { full: string; thumb: string } {
	return mediaStoragePaths(storageKey, mime, config);
}

/** Storage key for a new upload: trip uploads go under `trips/<tripId>/<id>`. */
function storageKeyForNewMedia(id: string, tripId?: string): string {
	if (tripId) return tripStorageKey(tripId, id);
	const now = new Date();
	const yyyy = String(now.getUTCFullYear());
	const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
	return `${yyyy}/${mm}/${id}`;
}

async function writeAtomic(file: string, data: Buffer): Promise<void> {
	await fsp.mkdir(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	await fsp.writeFile(tmp, data);
	await fsp.rename(tmp, file);
}

// ---------------------------------------------------------------------------------------------
// Duplicate detection (pictures are normalised to JPEG first, then hashed)
// ---------------------------------------------------------------------------------------------

/**
 * Who already uploaded a picture with this normalised-JPEG hash, plus the existing media row.
 * Dedup is pair-wide: if A uploaded a picture and B uploads the same one, B's upload is skipped
 * and the popup names A (and vice-versa); re-uploading your own picture names you.
 */
export function findDuplicateImage(sha256: string): DuplicateMediaDetails | null {
	const rows = db()
		.prepare(
			`SELECT m.id, m.sender_id, u.role, u.display_name
			 FROM media m JOIN users u ON u.id = m.sender_id
			 WHERE m.sha256 = ? AND m.mime LIKE 'image/%'
			 ORDER BY m.created_at ASC, m.rowid ASC`
		)
		.all(sha256) as Array<{ id: string; sender_id: string; role: Role; display_name: string }>;
	if (rows.length === 0) return null;
	const seen = new Set<Role>();
	const uploadedBy: DuplicateUploader[] = [];
	for (const row of rows) {
		if (seen.has(row.role)) continue;
		seen.add(row.role);
		uploadedBy.push({ role: row.role, displayName: row.display_name });
	}
	return { mediaId: rows[0].id, uploadedBy };
}

// ---------------------------------------------------------------------------------------------
// Uploads
// ---------------------------------------------------------------------------------------------

const WHITE = { r: 255, g: 255, b: 255 };

/** JPEG quality steps tried (best first) before shrinking a compact master a little more. */
const COMPACT_JPEG_QUALITIES = [82, 76, 70, 64, 58, 52, 46] as const;
const COMPACT_SHRINK = 0.82;
const COMPACT_MIN_LONG_EDGE = 480;

export interface CreateMediaOptions {
	/**
	 * Send → Picture compact preset: keep the stored master in the 1080p box (shortest side
	 * ≤ 1080 px, longest side ≤ 1920 px) and within `LIMITS.sendPhotoMaxBytes` (512 KB), still
	 * normalised to an upright JPEG with EXIF. Trip and un-compressed Send uploads leave this off
	 * and keep the full 2560 px master.
	 */
	compact?: boolean;
	/**
	 * When the upload is for a trip, store it straight into that trip's folder
	 * (`DATA_DIR/trips/<tripId>/<mediaId>-full…` + `-thumb.webp`) instead of `DATA_DIR/uploads/`.
	 * The caller is responsible for checking the uploader may add photos to that trip.
	 */
	tripId?: string;
}

/**
 * Normalise a compact (Send) photo: resize into the 1080p box, then step the JPEG quality down
 * until the stored bytes fit `LIMITS.sendPhotoMaxBytes`; if even the lowest step is too big,
 * shrink the pixel box and try again.
 */
async function encodeCompactMaster(
	input: () => Sharp,
	width: number,
	height: number
): Promise<{ data: Buffer; info: OutputInfo }> {
	let target = fitCompactPhoto(width, height);
	let last: { data: Buffer; info: OutputInfo } | null = null;
	for (let pass = 0; pass < 5; pass += 1) {
		for (const quality of COMPACT_JPEG_QUALITIES) {
			const encoded = await input()
				.rotate()
				.resize({
					width: target.width,
					height: target.height,
					fit: 'inside',
					withoutEnlargement: true
				})
				.flatten({ background: WHITE })
				.keepExif()
				.jpeg({ quality, chromaSubsampling: '4:2:0', progressive: true })
				.toBuffer({ resolveWithObject: true });
			last = encoded;
			if (encoded.data.length <= LIMITS.sendPhotoMaxBytes) return encoded;
		}
		const nextWidth = Math.round(target.width * COMPACT_SHRINK);
		const nextHeight = Math.round(target.height * COMPACT_SHRINK);
		if (Math.max(nextWidth, nextHeight) < COMPACT_MIN_LONG_EDGE) break;
		target = { width: nextWidth, height: nextHeight };
	}
	if (!last) throw new Error('compact encode failed');
	return last;
}

/**
 * Validate, normalise to JPEG (good quality, long edge ≤ 2560, EXIF **kept**, transparency
 * flattened onto white), create a WebP thumbnail, store the files and insert the media row.
 * With `options.compact` (Send → Picture compressed photos) the stored JPEG is kept in the 1080p
 * box and within 512 KB instead.
 *
 * Deduplication: the SHA-256 of the normalised JPEG **with its APP1 EXIF segment stripped** is
 * checked against existing pictures, so the same pixels uploaded with different metadata still
 * match. If the same picture was already uploaded (by either person), the upload is skipped and a
 * `409 duplicate_media` error is thrown with `details.uploadedBy` naming the uploader(s).
 */
export async function createMediaFromUpload(
	buffer: Buffer,
	senderId: string,
	options: CreateMediaOptions = {}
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
		if (options.compact) {
			// Compact Send photo: upright dimensions first (EXIF orientations 5–8 swap width/height),
			// then fit into the 1080p box and step the JPEG quality down to the 512 KB budget.
			const rotated = (meta.orientation ?? 1) >= 5;
			const uprightWidth = rotated ? meta.height : meta.width;
			const uprightHeight = rotated ? meta.width : meta.height;
			full = await encodeCompactMaster(input, uprightWidth, uprightHeight);
		} else {
			// Stored master: normalised JPEG (resized, rotated upright, flattened onto white for
			// transparency, fixed quality). EXIF is kept — sharp updates Orientation to 1 and the
			// pixel dimensions after rotate/resize, and all other tags (GPS, capture dates, camera…)
			// stay in the APP1 segment.
			full = await input()
				.rotate()
				.resize({
					width: LIMITS.mediaLongEdge,
					height: LIMITS.mediaLongEdge,
					fit: 'inside',
					withoutEnlargement: true
				})
				.flatten({ background: WHITE })
				.keepExif()
				.jpeg({ quality: LIMITS.mediaJpegQuality, chromaSubsampling: '4:2:0' })
				.toBuffer({ resolveWithObject: true });
		}
	} catch (err) {
		if (err instanceof ApiError) throw err;
		throw new ApiError(422, 'image_unprocessable', "Couldn't process that image — try another one.");
	}

	// Dedup key = canonical metadata-free JPEG: strip the APP1 Exif segment before hashing, so
	// identical pixels hash identically regardless of EXIF (and match rows stored before EXIF was
	// kept).
	const sha256 = sha256hexBytes(stripJpegExifSegments(full.data));
	const duplicate = findDuplicateImage(sha256);
	if (duplicate) {
		const names = [...new Set(duplicate.uploadedBy.map((entry) => entry.displayName))];
		const who = names.length > 0 ? names.join(' and ') : 'someone';
		throw new ApiError(
			409,
			'duplicate_media',
			`That picture has already been uploaded by ${who}.`,
			duplicate
		);
	}

	try {
		thumb = await sharp(buffer, { limitInputPixels: LIMITS.maxSourcePixels, failOn: 'error' })
			.rotate()
			.resize({
				width: LIMITS.thumbLongEdge,
				height: LIMITS.thumbLongEdge,
				fit: 'inside',
				withoutEnlargement: true
			})
			.flatten({ background: WHITE })
			.webp({ quality: 75 })
			.toBuffer({ resolveWithObject: true });
	} catch {
		throw new ApiError(422, 'image_unprocessable', "Couldn't process that image — try another one.");
	}

	const id = newId('med', 16);
	const storageKey = storageKeyForNewMedia(id, options.tripId);
	const paths = storagePaths(storageKey, 'image/jpeg');
	await writeAtomic(paths.full, full.data);
	await writeAtomic(paths.thumb, thumb.data);
	const row: MediaRow = {
		id,
		sender_id: senderId,
		mime: 'image/jpeg',
		width: full.info.width,
		height: full.info.height,
		size_bytes: full.data.length,
		sha256,
		storage_key: storageKey,
		created_at: Date.now(),
		duration_ms: null,
		thumb_size_bytes: thumb.data.length
	};
	// Another upload of the same picture may have finished while this one was being encoded.
	const raced = findDuplicateImage(sha256);
	if (raced) {
		await fsp.rm(paths.full, { force: true }).catch(() => {});
		await fsp.rm(paths.thumb, { force: true }).catch(() => {});
		const names = [...new Set(raced.uploadedBy.map((entry) => entry.displayName))];
		const who = names.length > 0 ? names.join(' and ') : 'someone';
		throw new ApiError(409, 'duplicate_media', `That picture has already been uploaded by ${who}.`, raced);
	}
	try {
		db()
			.prepare(
				`INSERT INTO media (id, sender_id, mime, width, height, size_bytes, sha256, storage_key, created_at, thumb_size_bytes)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
				row.created_at,
				row.thumb_size_bytes
			);
	} catch (err) {
		await fsp.rm(paths.full, { force: true }).catch(() => {});
		await fsp.rm(paths.thumb, { force: true }).catch(() => {});
		throw err;
	}
	return mediaToApi(row);
}

/**
 * Store a video (for a trip or a Picture message): the original video bytes (MP4 / MOV / WebM,
 * ≤ 90 MiB, no server transcode) plus a poster frame image sent by the client (generated from the
 * video in the browser) re-encoded to WebP ≤ 1280 px. The poster is the thumbnail everywhere
 * (tiles, pins, `<video poster>`).
 */
export async function createVideoMediaFromUpload(
	video: Buffer,
	poster: Buffer,
	senderId: string,
	options: { tripId?: string } = {}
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
	const storageKey = storageKeyForNewMedia(id, options.tripId);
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
		created_at: Date.now(),
		duration_ms: null,
		thumb_size_bytes: thumb.data.length
	};
	try {
		db()
			.prepare(
				`INSERT INTO media (id, sender_id, mime, width, height, size_bytes, sha256, storage_key, created_at, thumb_size_bytes)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
				row.created_at,
				row.thumb_size_bytes
			);
	} catch (err) {
		await fsp.rm(paths.full, { force: true }).catch(() => {});
		await fsp.rm(paths.thumb, { force: true }).catch(() => {});
		throw err;
	}
	return mediaToApi(row);
}

/**
 * Store a voice recording: the original audio bytes (WebM / MP4-M4A / Ogg, ≤ 10 MiB) plus the
 * recording length reported by the browser. No transcode and no thumbnail — the file is streamed
 * back as-is with Range support.
 */
export async function createVoiceMediaFromUpload(
	buffer: Buffer,
	durationMs: number,
	senderId: string
): Promise<MessageMedia> {
	const maxMb = Math.round(LIMITS.maxVoiceBytes / (1024 * 1024));
	if (buffer.length > LIMITS.maxVoiceBytes) {
		throw new ApiError(413, 'payload_too_large', `That voice message is too large (max ${maxMb} MB).`);
	}
	const sniffed = sniffAudio(buffer);
	if (!sniffed) {
		throw new ApiError(
			415,
			'unsupported_media_type',
			'Only WebM, MP4/M4A and Ogg voice recordings are accepted.'
		);
	}
	const duration = Math.round(durationMs);
	const maxMinutes = Math.round(LIMITS.maxVoiceDurationMs / 60_000);
	if (!Number.isFinite(duration) || duration <= 0 || duration > LIMITS.maxVoiceDurationMs) {
		throw new ApiError(
			400,
			'validation_error',
			`A voice message must be between 1 second and ${maxMinutes} minutes long.`
		);
	}
	const id = newId('med', 16);
	const storageKey = storageKeyForNewMedia(id);
	const paths = storagePaths(storageKey, sniffed.mime);
	await writeAtomic(paths.full, buffer);
	const row: MediaRow = {
		id,
		sender_id: senderId,
		mime: sniffed.mime,
		width: 0,
		height: 0,
		size_bytes: buffer.length,
		sha256: sha256hexBytes(buffer),
		storage_key: storageKey,
		created_at: Date.now(),
		duration_ms: duration,
		thumb_size_bytes: 0
	};
	try {
		db()
			.prepare(
				`INSERT INTO media (id, sender_id, mime, width, height, size_bytes, sha256, storage_key, created_at, duration_ms, thumb_size_bytes)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
				row.created_at,
				row.duration_ms,
				row.thumb_size_bytes
			);
	} catch (err) {
		await fsp.rm(paths.full, { force: true }).catch(() => {});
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

export interface MediaRelocation {
	oldKey: string;
	newKey: string;
}

/**
 * Move a media row's files to a new storage key (e.g. from `uploads/YYYY/MM/<id>` into
 * `trips/<tripId>/<id>` when a photo is attached to a trip) and clear its old cached derivatives.
 * The caller updates `media.storage_key` (and `media_cache`) in its transaction; use
 * `revertMediaRelocation` if that transaction fails.
 */
export function relocateMediaFiles(
	row: Pick<MediaRow, 'mime' | 'storage_key'>,
	targetKey: string
): MediaRelocation | null {
	if (row.storage_key === targetKey) return null;
	const oldKey = row.storage_key;
	relocateStoredMedia(oldKey, targetKey, row.mime, config);
	removeDerivativeCacheFiles(oldKey, config.cacheDir);
	if (isTripStorageKey(oldKey)) {
		try {
			pruneEmptyDirs(path.dirname(storageKeyBasePath(oldKey, config)), config.tripsDir);
		} catch {
			// best effort cleanup
		}
	}
	return { oldKey, newKey: targetKey };
}

/** Best-effort rollback of `relocateMediaFiles` when the matching DB transaction failed. */
export function revertMediaRelocation(
	row: Pick<MediaRow, 'mime'>,
	relocation: MediaRelocation
): void {
	try {
		relocateStoredMedia(relocation.newKey, relocation.oldKey, row.mime, config);
	} catch {
		// keep the relocated files; the DB still points at the old key and the next operation
		// will report the missing file rather than deleting anything.
	}
}

// ---------------------------------------------------------------------------------------------
// On-the-fly WebP derivatives + parameterised on-disk cache
// ---------------------------------------------------------------------------------------------

interface MediaCacheRow {
	media_id: string;
	day: string;
	hits_today: number;
	cached_until: number;
	cache_key: string | null;
}

/** Path of the cached WebP derivative for a media row and cache key (e.g. "w1200"). */
export function mediaCacheFilePath(row: Pick<MediaRow, 'storage_key'>, cacheKey: string): string {
	return mediaDerivativeCachePath(row.storage_key, cacheKey, config.cacheDir);
}

function getCacheRow(mediaId: string): MediaCacheRow | undefined {
	return db().prepare('SELECT * FROM media_cache WHERE media_id = ?').get(mediaId) as
		| MediaCacheRow
		| undefined;
}

function saveCacheRow(
	mediaId: string,
	state: MediaCacheState,
	now: number
): void {
	db()
		.prepare(
			`INSERT INTO media_cache (media_id, day, hits_today, cached_until, cache_key, last_hit_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(media_id) DO UPDATE SET
			   day = excluded.day,
			   hits_today = excluded.hits_today,
			   cached_until = excluded.cached_until,
			   cache_key = excluded.cache_key,
			   last_hit_at = excluded.last_hit_at,
			   updated_at = excluded.updated_at`
		)
		.run(mediaId, state.day, state.hitsToday, state.cachedUntil, state.cacheKey, now, now);
}

async function fileExists(file: string): Promise<boolean> {
	try {
		await fsp.access(file);
		return true;
	} catch {
		return false;
	}
}

async function buildDerivative(row: MediaRow): Promise<Buffer> {
	const source = await fsp.readFile(mediaFilePath(row, 'full'));
	// Keep the stored EXIF (GPS, dates, camera…) on the full-size WebP too, so what the app shows
	// and what Save image downloads still carry the photo's metadata.
	return sharp(source, { limitInputPixels: LIMITS.maxSourcePixels, failOn: 'error' })
		.resize({
			width: config.mediaDerivativeMaxEdge,
			height: config.mediaDerivativeMaxEdge,
			fit: 'inside',
			withoutEnlargement: true
		})
		.keepExif()
		.webp({ quality: 80 })
		.toBuffer();
}

export interface DerivativeResult {
	data: Buffer;
	/** True when the bytes came from the on-disk cache (cache hit, TTL reset). */
	fromCache: boolean;
	/** ETag for this derivative (depends on the stored file hash + configured max edge). */
	etag: string;
}

/**
 * Serve the app's WebP derivative of a stored picture (long edge ≤ MEDIA_DERIVATIVE_MAX_EDGE).
 * Applies the cache policy (see shared/media-cache.ts): the first two hits of a day build the
 * WebP on the fly; the 3rd+ hit writes it to the derivative cache for 5 days (parameterised by
 * MEDIA_CACHE_HITS_PER_DAY / MEDIA_CACHE_TTL_DAYS) and every later cache hit pushes the expiry
 * out again by the full TTL. `now` is injectable for tests.
 */
export async function getImageDerivative(row: MediaRow, now = Date.now()): Promise<DerivativeResult> {
	const cacheKey = derivativeCacheKey(config.mediaDerivativeMaxEdge);
	const cachePath = mediaCacheFilePath(row, cacheKey);
	const etag = `"${row.sha256.slice(0, 20)}-${cacheKey}"`;
	const cacheEnabled = config.mediaCacheTtlDays > 0;

	const prevRow = cacheEnabled ? getCacheRow(row.id) : undefined;
	const prev: MediaCacheState | null = prevRow
		? {
				day: prevRow.day,
				hitsToday: prevRow.hits_today,
				cachedUntil: prevRow.cached_until,
				cacheKey: prevRow.cache_key
			}
		: null;
	const cacheFileExists = cacheEnabled && prev?.cacheKey === cacheKey ? await fileExists(cachePath) : false;
	const decision = decideMediaCacheHit(
		prev,
		now,
		cacheKey,
		{ hitsPerDay: config.mediaCacheHitsPerDay, ttlDays: config.mediaCacheTtlDays },
		cacheFileExists
	);
	if (cacheEnabled) saveCacheRow(row.id, decision.state, now);

	// Drop a stale cache file when the entry is no longer cached under that key (expired + not yet
	// re-cached, or the configured derivative size changed). A fresh build below overwrites it.
	if (cacheEnabled && prev?.cacheKey && prev.cacheKey !== decision.state.cacheKey) {
		await fsp.rm(mediaCacheFilePath(row, prev.cacheKey), { force: true }).catch(() => {});
	}

	if (decision.hitCached) {
		try {
			const data = await fsp.readFile(cachePath);
			return { data, fromCache: true, etag };
		} catch {
			// Cache file vanished between the check and the read — rebuild it below.
		}
	}

	const data = await buildDerivative(row);
	if (decision.shouldCacheNow || decision.hitCached) {
		await writeAtomic(cachePath, data).catch(() => {});
	}
	return { data, fromCache: false, etag };
}

/**
 * Delete cached derivatives whose sliding TTL ran out. Called from the hourly maintenance tick;
 * their files are removed and the hit counter starts fresh on the next request.
 */
export async function cleanupExpiredMediaCache(now = Date.now()): Promise<number> {
	const rows = db()
		.prepare(
			`SELECT mc.media_id, mc.cache_key, m.storage_key
			 FROM media_cache mc JOIN media m ON m.id = mc.media_id
			 WHERE mc.cached_until > 0 AND mc.cached_until <= ?`
		)
		.all(now) as Array<{ media_id: string; cache_key: string | null; storage_key: string }>;
	for (const row of rows) {
		if (row.cache_key) {
			await fsp
				.rm(mediaCacheFilePath({ storage_key: row.storage_key }, row.cache_key), { force: true })
				.catch(() => {});
		}
		db().prepare('DELETE FROM media_cache WHERE media_id = ?').run(row.media_id);
	}
	return rows.length;
}

/** Delete one media row, its stored files and any cached derivatives. */
export async function deleteMediaRowAndFiles(row: MediaRow): Promise<void> {
	const cacheRow = getCacheRow(row.id);
	if (cacheRow?.cache_key) {
		await fsp
			.rm(mediaCacheFilePath(row, cacheRow.cache_key), { force: true })
			.catch(() => {});
	}
	await fsp
		.rm(mediaCacheFilePath(row, derivativeCacheKey(config.mediaDerivativeMaxEdge)), { force: true })
		.catch(() => {});
	removeDerivativeCacheFiles(row.storage_key, config.cacheDir);
	const paths = storagePaths(row.storage_key, row.mime);
	await fsp.rm(paths.full, { force: true }).catch(() => {});
	await fsp.rm(paths.thumb, { force: true }).catch(() => {});
	if (isTripStorageKey(row.storage_key)) {
		try {
			pruneEmptyDirs(path.dirname(paths.full), config.tripsDir);
		} catch {
			// best effort cleanup of empty trip folders
		}
	}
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

/** Best-effort directory size for the owner's Data section (regular + trip uploads). */
export function uploadsDiskUsage(): number {
	let total = 0;
	const stack = [config.uploadsDir, config.tripsDir];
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

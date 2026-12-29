import fs from 'node:fs';
import path from 'node:path';

/**
 * Where media files live under DATA_DIR. Regular uploads (Chat / Send / stickers media) stay in
 * `DATA_DIR/uploads/YYYY/MM/<id>`, while uploads that belong to a trip live in their trip's own
 * folder: `DATA_DIR/trips/<tripId>/<id>`. Both use the same `-full.<ext>` + `-thumb.webp` names
 * inside that folder, and `media.storage_key` records `trips/<tripId>/<id>` for trip media.
 */
export interface MediaStorageDirs {
	dataDir: string;
	uploadsDir: string;
	cacheDir: string;
}

export const TRIP_STORAGE_PREFIX = 'trips/';

const AUDIO_FULL_EXT: Record<string, string> = {
	'audio/webm': 'webm',
	'audio/mp4': 'm4a',
	'audio/ogg': 'ogg'
};

const VIDEO_FULL_EXT: Record<string, string> = {
	'video/mp4': 'mp4',
	'video/quicktime': 'mov',
	'video/webm': 'webm'
};

/** Extension of the stored full file for image rows (new uploads are JPEG; older rows are WebP). */
const IMAGE_FULL_EXT: Record<string, string> = {
	'image/jpeg': 'jpg',
	'image/webp': 'webp'
};

const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;

/** Full-file extension for a stored media MIME type (falls back to `jpg`, like the old helper). */
export function fullExtensionForMime(mime = 'image/jpeg'): string {
	return AUDIO_FULL_EXT[mime] ?? VIDEO_FULL_EXT[mime] ?? IMAGE_FULL_EXT[mime] ?? 'jpg';
}

function splitStorageKey(storageKey: string): string[] {
	const segments = storageKey.split('/');
	if (segments.length === 0 || segments.some((segment) => !SAFE_SEGMENT.test(segment))) {
		throw new Error(`Invalid media storage key: ${storageKey}`);
	}
	return segments;
}

export function isTripStorageKey(storageKey: string): boolean {
	return storageKey.startsWith(TRIP_STORAGE_PREFIX);
}

/** Storage key for media uploaded into a trip: `trips/<tripId>/<mediaId>`. */
export function tripStorageKey(tripId: string, mediaId: string): string {
	if (!SAFE_SEGMENT.test(tripId) || !SAFE_SEGMENT.test(mediaId)) {
		throw new Error('Invalid trip media identifier');
	}
	return `${TRIP_STORAGE_PREFIX}${tripId}/${mediaId}`;
}

/** Base path (without `-full`/`-thumb`) for a storage key: uploads/… or trips/<tripId>/… */
export function storageKeyBasePath(storageKey: string, dirs: MediaStorageDirs): string {
	const segments = splitStorageKey(storageKey);
	return isTripStorageKey(storageKey)
		? path.join(dirs.dataDir, ...segments)
		: path.join(dirs.uploadsDir, ...segments);
}

/**
 * Storage filenames for a media row. Images: `<base>-full.jpg` (JPEG, good quality) +
 * `<base>-thumb.webp`. Older image rows: `-full.webp` + `-thumb.webp`. Videos: the original video
 * file as `-full.<mp4|mov|webm>` + the client-generated poster frame as `-thumb.webp`. Voice
 * recordings: the original audio file as `-full.<webm|m4a|ogg>` (no thumbnail).
 */
export function mediaStoragePaths(
	storageKey: string,
	mime = 'image/jpeg',
	dirs: MediaStorageDirs
): { full: string; thumb: string } {
	const base = storageKeyBasePath(storageKey, dirs);
	const ext = fullExtensionForMime(mime);
	return { full: `${base}-full.${ext}`, thumb: `${base}-thumb.webp` };
}

/** Path of the cached WebP derivative for a media storage key and cache key (e.g. "w1200"). */
export function mediaDerivativeCachePath(storageKey: string, cacheKey: string, cacheDir: string): string {
	const segments = splitStorageKey(storageKey);
	if (!SAFE_SEGMENT.test(cacheKey)) throw new Error('Invalid media cache key');
	return `${path.join(cacheDir, ...segments)}-${cacheKey}.webp`;
}

/** Best-effort removal of every cached derivative file for a storage key (e.g. after a move). */
export function removeDerivativeCacheFiles(storageKey: string, cacheDir: string): void {
	let base: string;
	try {
		base = path.join(cacheDir, ...splitStorageKey(storageKey));
	} catch {
		return;
	}
	const dir = path.dirname(base);
	const prefix = `${path.basename(base)}-`;
	let entries: string[];
	try {
		entries = fs.readdirSync(dir);
	} catch {
		return;
	}
	for (const entry of entries) {
		if (!entry.startsWith(prefix) || !entry.endsWith('.webp')) continue;
		try {
			fs.rmSync(path.join(dir, entry), { force: true });
		} catch {
			// best effort — the derivative can always be rebuilt
		}
	}
}

export type MoveFileResult = 'moved' | 'present' | 'missing';

/**
 * Move one stored file to its new path. Idempotent: a file already at the destination (e.g. after
 * an interrupted copy on another volume) is accepted, and a missing source is reported when the
 * destination is missing too. Never overwrites a different file at the destination.
 */
export function moveFileIfNeeded(source: string, dest: string): MoveFileResult {
	if (!fs.existsSync(source)) return fs.existsSync(dest) ? 'present' : 'missing';
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	if (fs.existsSync(dest)) {
		const sourceSize = fs.statSync(source).size;
		const destSize = fs.statSync(dest).size;
		if (sourceSize !== destSize) {
			throw new Error(`Refusing to overwrite a different media file at ${dest}`);
		}
		fs.rmSync(source, { force: true });
		return 'present';
	}
	try {
		fs.renameSync(source, dest);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
		fs.copyFileSync(source, dest);
		fs.rmSync(source, { force: true });
	}
	return 'moved';
}

export interface RelocateResult {
	full: MoveFileResult;
	thumb: MoveFileResult;
}

/** Move a stored media row's full file + thumbnail/poster from one storage key to another. */
export function relocateStoredMedia(
	oldKey: string,
	newKey: string,
	mime: string,
	dirs: MediaStorageDirs
): RelocateResult {
	if (oldKey === newKey) return { full: 'present', thumb: 'present' };
	const oldPaths = mediaStoragePaths(oldKey, mime, dirs);
	const newPaths = mediaStoragePaths(newKey, mime, dirs);
	const full = moveFileIfNeeded(oldPaths.full, newPaths.full);
	const thumb = moveFileIfNeeded(oldPaths.thumb, newPaths.thumb);
	return { full, thumb };
}

/** Remove empty directories from `dir` upwards, stopping before `stopAt` (both under one tree). */
export function pruneEmptyDirs(dir: string, stopAt: string): void {
	const stop = path.resolve(stopAt);
	let current = path.resolve(dir);
	while (current !== stop && current.startsWith(`${stop}${path.sep}`)) {
		try {
			fs.rmdirSync(current);
		} catch {
			return;
		}
		current = path.dirname(current);
	}
}

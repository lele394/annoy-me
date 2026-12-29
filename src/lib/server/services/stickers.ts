import fsp from 'node:fs/promises';
import path from 'node:path';
import sharp, { type OutputInfo } from 'sharp';
import { config } from '../config';
import { db } from '../db';
import { ApiError } from '../http';
import { newId } from '../ids';
import { LIMITS } from '#lib/shared/constants.ts';
import { STICKER_ID_RE, STICKER_MIME, sortStickers } from '#lib/shared/stickers.ts';
import type { Role, Sticker, StickerAction } from '#lib/shared/types.ts';
import type { AuthContext } from './auth.ts';
import { sniffImage } from './media.ts';

// Stickers are static (non-animated) images that belong to ONE person: stored on the server under
// DATA_DIR/stickers/<role>/<id>.webp and visible only to authenticated sessions of that same
// user. The partner can never list or fetch them. Every device of the owner caches the metadata
// and image blobs locally in IndexedDB and reconciles against this service (so a new/replaced
// device receives the same collection + order).

interface StickerRow {
	id: string;
	user_id: string;
	mime: string;
	width: number;
	height: number;
	size_bytes: number;
	created_at: number;
	last_used_at: number;
	pinned_at: number | null;
}

function iso(ms: number): string {
	return new Date(ms).toISOString();
}

function stickerRowToApi(row: StickerRow): Sticker {
	return {
		id: row.id,
		width: row.width,
		height: row.height,
		mime: row.mime,
		sizeBytes: row.size_bytes,
		createdAt: iso(row.created_at),
		lastUsedAt: iso(row.last_used_at),
		pinnedAt: row.pinned_at === null ? null : iso(row.pinned_at),
		url: `/api/v1/stickers/${row.id}`
	};
}

function requireStickerId(id: string): string {
	if (typeof id !== 'string' || !STICKER_ID_RE.test(id)) {
		throw new ApiError(404, 'not_found', 'Sticker not found.');
	}
	return id;
}

function stickerDir(role: Role): string {
	return path.join(config.stickersDir, role);
}

/** On-disk path of one sticker image (`DATA_DIR/stickers/<role>/<id>.webp`). */
export function stickerFilePath(role: Role, id: string): string {
	requireStickerId(id);
	return path.join(stickerDir(role), `${id}.webp`);
}

async function writeAtomic(file: string, data: Buffer): Promise<void> {
	await fsp.mkdir(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	await fsp.writeFile(tmp, data);
	await fsp.rename(tmp, file);
}

/**
 * List one person's stickers (metadata only), already in picker order: pinned first (newest pin
 * on top), then latest use, then newest, then id.
 */
export function listStickers(userId: string): Sticker[] {
	const rows = db()
		.prepare('SELECT * FROM stickers WHERE user_id = ?')
		.all(userId) as unknown as StickerRow[];
	return sortStickers(rows.map(stickerRowToApi));
}

/**
 * Store one sticker: validate size/format by magic bytes + sharp, strip metadata, rotate upright,
 * resize so the longest side is ≤ 512 px (never enlarged), encode as static WebP (transparency
 * kept; animated input stores its first frame only) and insert the metadata row.
 *
 * A freshly added sticker starts with `lastUsedAt = createdAt` and no pin, so it appears at the
 * top of the unpinned part of the picker.
 */
export async function createSticker(
	auth: AuthContext,
	buffer: Buffer,
	now = Date.now()
): Promise<Sticker> {
	if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
		throw new ApiError(400, 'validation_error', 'No sticker image was uploaded.');
	}
	if (buffer.length > LIMITS.stickerMaxUploadBytes) {
		const mb = (LIMITS.stickerMaxUploadBytes / (1024 * 1024)).toFixed(0);
		throw new ApiError(413, 'payload_too_large', `That sticker image is too large (max ${mb} MB).`);
	}
	if (!sniffImage(buffer)) {
		throw new ApiError(415, 'unsupported_media_type', 'Only JPEG, PNG and WebP images can become stickers.');
	}
	const count = db()
		.prepare('SELECT COUNT(*) AS n FROM stickers WHERE user_id = ?')
		.get(auth.user.id) as { n: number };
	if (count.n >= LIMITS.stickerMaxPerUser) {
		throw new ApiError(400, 'sticker_limit', `You can keep up to ${LIMITS.stickerMaxPerUser} stickers.`);
	}

	let output: { data: Buffer; info: OutputInfo };
	try {
		const meta = await sharp(buffer, {
			limitInputPixels: LIMITS.maxSourcePixels,
			failOn: 'error'
		}).metadata();
		if (!meta.width || !meta.height) throw new Error('missing dimensions');
		if (meta.width * meta.height > LIMITS.maxSourcePixels) {
			throw new ApiError(422, 'image_unprocessable', 'That image has too many pixels.');
		}
		// Static WebP: sharp reads the first frame of an animated input and never writes animation;
		// no `withMetadata()` keeps EXIF/GPS/etc. out of the stored sticker.
		output = await sharp(buffer, {
			limitInputPixels: LIMITS.maxSourcePixels,
			failOn: 'error'
		})
			.rotate()
			.resize({
				width: LIMITS.stickerMaxEdge,
				height: LIMITS.stickerMaxEdge,
				fit: 'inside',
				withoutEnlargement: true
			})
			.webp({ quality: LIMITS.stickerWebpQuality, effort: 4 })
			.toBuffer({ resolveWithObject: true });
	} catch (err) {
		if (err instanceof ApiError) throw err;
		throw new ApiError(422, 'image_unprocessable', "Couldn't process that sticker — try another image.");
	}
	if (output.data.length > LIMITS.stickerMaxUploadBytes) {
		throw new ApiError(413, 'payload_too_large', 'That sticker image is too large after compression.');
	}

	const id = newId('stk', 16);
	const file = stickerFilePath(auth.user.role, id);
	await writeAtomic(file, output.data);
	try {
		db()
			.prepare(
				`INSERT INTO stickers (id, user_id, mime, width, height, size_bytes, created_at, last_used_at, pinned_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
			)
			.run(
				id,
				auth.user.id,
				STICKER_MIME,
				output.info.width,
				output.info.height,
				output.data.length,
				now,
				now
			);
	} catch (err) {
		await fsp.rm(file, { force: true }).catch(() => {});
		throw err;
	}
	return {
		id,
		width: output.info.width,
		height: output.info.height,
		mime: STICKER_MIME,
		sizeBytes: output.data.length,
		createdAt: iso(now),
		lastUsedAt: iso(now),
		pinnedAt: null,
		url: `/api/v1/stickers/${id}`
	};
}

/**
 * Read a sticker image for its owner. Unknown ids, ids owned by the other person and missing files
 * all return the same 404 (the partner cannot probe which sticker ids exist).
 */
export async function readSticker(
	auth: AuthContext,
	id: string
): Promise<{ data: Buffer; mime: string; sizeBytes: number }> {
	requireStickerId(id);
	const row = db()
		.prepare('SELECT id, mime, size_bytes FROM stickers WHERE id = ? AND user_id = ?')
		.get(id, auth.user.id) as { id: string; mime: string; size_bytes: number } | undefined;
	if (!row) throw new ApiError(404, 'not_found', 'Sticker not found.');
	try {
		const data = await fsp.readFile(stickerFilePath(auth.user.role, id));
		return { data, mime: row.mime || STICKER_MIME, sizeBytes: row.size_bytes };
	} catch {
		throw new ApiError(404, 'not_found', 'Sticker not found.');
	}
}

/**
 * Apply one picker action for the owner of the sticker:
 *  - `use`   → `lastUsedAt = now` (moves to the top of the unpinned order on every device);
 *  - `pin`   → `pinnedAt = now` if not already pinned (pinned stickers sort above unpinned ones);
 *  - `unpin` → `pinnedAt = NULL` (returns to its last-used position).
 */
export function updateSticker(
	auth: AuthContext,
	id: string,
	action: StickerAction,
	now = Date.now()
): Sticker {
	requireStickerId(id);
	if (action !== 'use' && action !== 'pin' && action !== 'unpin') {
		throw new ApiError(400, 'validation_error', 'Unknown sticker action.');
	}
	const existing = db()
		.prepare('SELECT id FROM stickers WHERE id = ? AND user_id = ?')
		.get(id, auth.user.id) as { id: string } | undefined;
	if (!existing) throw new ApiError(404, 'not_found', 'Sticker not found.');
	if (action === 'use') {
		db().prepare('UPDATE stickers SET last_used_at = ? WHERE id = ? AND user_id = ?').run(now, id, auth.user.id);
	} else if (action === 'pin') {
		db()
			.prepare('UPDATE stickers SET pinned_at = COALESCE(pinned_at, ?) WHERE id = ? AND user_id = ?')
			.run(now, id, auth.user.id);
	} else {
		db().prepare('UPDATE stickers SET pinned_at = NULL WHERE id = ? AND user_id = ?').run(id, auth.user.id);
	}
	const row = db()
		.prepare('SELECT * FROM stickers WHERE id = ? AND user_id = ?')
		.get(id, auth.user.id) as unknown as StickerRow | undefined;
	if (!row) throw new ApiError(404, 'not_found', 'Sticker not found.');
	return stickerRowToApi(row);
}

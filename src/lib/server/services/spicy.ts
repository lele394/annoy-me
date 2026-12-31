import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config';
import { db, tx } from '../db';
import { newId } from '../ids';
import { ApiError } from '../http';
import { logger } from '../logger';
import { LIMITS } from '#lib/shared/constants.ts';
import {
	SPICY_KDF,
	SPICY_MIN_CIPHER_BYTES,
	base64ToBytes,
	isValidBase64Within
} from '#lib/shared/spicy-crypto.ts';
import type { LikeFilter } from '#lib/shared/likes.ts';
import type {
	Likes,
	Role,
	SpicyItem,
	SpicyItemPart,
	SpicyItemsResponse,
	SpicyKeyInfo,
	SpicyNote
} from '#lib/shared/types.ts';
import type { AuthContext } from './auth';
import { publishLiveEvent } from './live-events';
import { enqueueSpicyPush, notifyPushQueued } from './push';

// The server treats everything here as opaque ciphertext (photos, videos, posters, metadata and
// notes). It never sniffs, decodes, normalises or logs Spicy content. The server cannot tell a
// photo from a video; the encrypted full part may be up to spicyMaxFullPartBytes (video-sized) and
// the client keeps photos within spicyMaxFullBytes. New items and notes enqueue a content-free
// doorbell push ("Something spicy happened 🔥") for the other person, unless they turned Spicy
// notifications off.

const ITEM_ID_RE = /^spi_[A-Za-z0-9_-]{8,64}$/;
const NOTE_ID_RE = /^spn_[A-Za-z0-9_-]{8,64}$/;

interface SpicyKeyRow {
	key_id: string;
	kdf: string;
	iterations: number;
	salt: string;
	wrapped_cek: string;
	set_by_role: Role | null;
	created_at: number;
	updated_at: number;
}

interface SpicyItemRow {
	id: string;
	added_by_role: Role;
	created_at: number;
	updated_at: number;
	full_bytes: number;
	thumb_bytes: number;
	meta_bytes: number;
	owner_favorited_at: number | null;
	partner_favorited_at: number | null;
	owner_rating: number | null;
	partner_rating: number | null;
}

interface SpicyNoteRow {
	id: string;
	added_by_role: Role;
	body: string;
	created_at: number;
	updated_at: number;
}

function iso(ms: number): string {
	return new Date(ms).toISOString();
}

function base64Bytes(value: string, field: string, minBytes: number, maxBytes: number): Buffer {
	if (!isValidBase64Within(value, maxBytes)) {
		throw new ApiError(
			400,
			'validation_error',
			`${field} must be base64 of at most ${maxBytes} bytes.`
		);
	}
	const bytes = Buffer.from(value, 'base64');
	if (bytes.length < minBytes) {
		throw new ApiError(400, 'validation_error', `${field} is too short.`);
	}
	return bytes;
}

function ensureCipherSize(buffer: Buffer, minBytes: number, maxBytes: number, label: string): void {
	if (buffer.length < minBytes) {
		throw new ApiError(400, 'validation_error', `${label} is empty or too short.`);
	}
	if (buffer.length > maxBytes) {
		throw new ApiError(413, 'payload_too_large', `${label} is too large.`);
	}
}

// ---------------------------------------------------------------------------------------------
// Key material (public KDF parameters + wrapped content key)
// ---------------------------------------------------------------------------------------------

const SELECT_KEY = `SELECT k.key_id, k.kdf, k.iterations, k.salt, k.wrapped_cek, u.role AS set_by_role,
	k.created_at, k.updated_at
	FROM spicy_key k LEFT JOIN users u ON u.id = k.set_by
	WHERE k.id = 1`;

function keyRowToApi(row: SpicyKeyRow): SpicyKeyInfo {
	return {
		keyId: row.key_id,
		kdf: SPICY_KDF,
		iterations: row.iterations,
		salt: row.salt,
		wrappedCek: row.wrapped_cek,
		setBy: row.set_by_role ?? null,
		createdAt: iso(row.created_at),
		updatedAt: iso(row.updated_at)
	};
}

/** The pair's public Spicy key info (null when no master password has been set yet). */
export function getSpicyKey(): SpicyKeyInfo | null {
	const row = db().prepare(SELECT_KEY).get() as SpicyKeyRow | undefined;
	return row ? keyRowToApi(row) : null;
}

/**
 * Create or change the Spicy master-key material. Only the derived wrapping result is sent here —
 * `salt` and `wrappedCek` are non-secret; the master password and content key never reach the
 * server. A changed master password keeps the same `keyId`/`createdAt` (same content key) and
 * replaces the wrap; a fresh setup creates a new `keyId`.
 */
export function setSpicyKey(
	auth: AuthContext,
	input: { kdf?: 'PBKDF2-SHA-256'; iterations: number; salt: string; wrappedCek: string }
): SpicyKeyInfo {
	if (input.kdf !== undefined && input.kdf !== SPICY_KDF) {
		throw new ApiError(400, 'validation_error', `kdf must be "${SPICY_KDF}".`);
	}
	if (
		!Number.isInteger(input.iterations) ||
		input.iterations < LIMITS.spicyIterationsMin ||
		input.iterations > LIMITS.spicyIterationsMax
	) {
		throw new ApiError(
			400,
			'validation_error',
			`iterations must be an integer from ${LIMITS.spicyIterationsMin} to ${LIMITS.spicyIterationsMax}.`
		);
	}
	// Validate the base64 payloads / sizes (the values themselves stay ciphertext).
	base64Bytes(input.salt, 'salt', 16, 64);
	base64Bytes(input.wrappedCek, 'wrappedCek', 44, 256);
	const now = Date.now();
	tx((database) => {
		const existing = database.prepare('SELECT key_id, created_at FROM spicy_key WHERE id = 1').get() as
			| { key_id: string; created_at: number }
			| undefined;
		if (existing) {
			database
				.prepare(
					`UPDATE spicy_key
					 SET kdf = ?, iterations = ?, salt = ?, wrapped_cek = ?, set_by = ?, updated_at = ?
					 WHERE id = 1`
				)
				.run(SPICY_KDF, input.iterations, input.salt, input.wrappedCek, auth.user.id, now);
			// Audit trail (no secrets): both signed-in members can update the wrap by design (zero-
			// knowledge server); log which role did it so unexpected changes are visible in logs.
			logger.warn('spicy_key_changed', { by: auth.user.role });
		} else {
			database
				.prepare(
					`INSERT INTO spicy_key (id, key_id, kdf, iterations, salt, wrapped_cek, set_by, created_at, updated_at)
					 VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`
				)
				.run(newId('sk', 12), SPICY_KDF, input.iterations, input.salt, input.wrappedCek, auth.user.id, now, now);
		}
	});
	const saved = getSpicyKey();
	if (!saved) throw new ApiError(500, 'internal_error', 'Could not save Spicy key info.');
	return saved;
}

// ---------------------------------------------------------------------------------------------
// Encrypted timeline items (photos and videos)
// ---------------------------------------------------------------------------------------------

/** Like timestamp column for a role (same per-person naming as messages / trip images). */
export function spicyItemLikeColumn(role: Role): 'owner_favorited_at' | 'partner_favorited_at' {
	return role === 'owner' ? 'owner_favorited_at' : 'partner_favorited_at';
}

function itemLikes(row: SpicyItemRow): Likes {
	return {
		owner: row.owner_favorited_at !== null,
		partner: row.partner_favorited_at !== null
	};
}

/**
 * The picture's spiciness grade: only the person who did NOT add it can grade it, so the grade
 * lives in the other person's column (`partner_rating` when the owner added it, `owner_rating`
 * when the partner added it). NULL = not graded yet.
 */
function itemRating(row: SpicyItemRow): number | null {
	return row.added_by_role === 'owner' ? row.partner_rating : row.owner_rating;
}

function itemRowToApi(row: SpicyItemRow, viewerRole: Role = 'owner'): SpicyItem {
	const likes = itemLikes(row);
	return {
		id: row.id,
		addedBy: row.added_by_role,
		createdAt: iso(row.created_at),
		updatedAt: iso(row.updated_at),
		fullBytes: row.full_bytes,
		thumbBytes: row.thumb_bytes,
		metaBytes: row.meta_bytes,
		storageBytes: row.full_bytes + row.thumb_bytes + row.meta_bytes,
		favorite: viewerRole === 'owner' ? likes.owner : likes.partner,
		likes,
		rating: itemRating(row)
	};
}

const SELECT_ITEM = `SELECT i.id, i.added_by, u.role AS added_by_role, i.created_at, i.updated_at,
	i.full_bytes, i.thumb_bytes, i.meta_bytes, i.owner_favorited_at, i.partner_favorited_at,
	i.owner_rating, i.partner_rating
	FROM spicy_items i JOIN users u ON u.id = i.added_by`;

function itemFilePath(id: string, part: SpicyItemPart): string {
	if (!ITEM_ID_RE.test(id)) throw new ApiError(404, 'not_found', 'Spicy item not found.');
	return path.join(config.spicyDir, `${id}-${part}.bin`);
}

async function writeAtomic(file: string, data: Buffer): Promise<void> {
	await fsp.mkdir(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	await fsp.writeFile(tmp, data);
	await fsp.rename(tmp, file);
}

async function removeItemFiles(id: string): Promise<void> {
	for (const part of ['full', 'thumb', 'meta'] as const) {
		try {
			await fsp.rm(itemFilePath(id, part), { force: true });
		} catch {
			// best effort — the row is what makes an item visible
		}
	}
}

/**
 * Store one encrypted timeline item — a photo or a video (`full`, `thumb`, `meta` are ciphertext
 * buffers produced on the device). The bytes are written to DATA_DIR/spicy untouched — no
 * sniffing, resizing or decoding. The server cannot distinguish photos from videos, so the full
 * part accepts the video-sized ciphertext cap (the client enforces 8 MB for photos, 60 MB for
 * videos); `thumb` is the encrypted thumbnail/poster and `meta` the encrypted JSON metadata.
 */
export async function createSpicyItem(
	auth: AuthContext,
	parts: { full: Buffer; thumb: Buffer; meta: Buffer }
): Promise<SpicyItem> {
	ensureCipherSize(parts.full, SPICY_MIN_CIPHER_BYTES, LIMITS.spicyMaxFullPartBytes, 'full');
	ensureCipherSize(parts.thumb, SPICY_MIN_CIPHER_BYTES, LIMITS.spicyMaxThumbBytes, 'thumb');
	ensureCipherSize(parts.meta, SPICY_MIN_CIPHER_BYTES, LIMITS.spicyMaxMetaBytes, 'meta');
	const id = newId('spi', 16);
	const now = Date.now();
	try {
		await writeAtomic(itemFilePath(id, 'full'), parts.full);
		await writeAtomic(itemFilePath(id, 'thumb'), parts.thumb);
		await writeAtomic(itemFilePath(id, 'meta'), parts.meta);
		tx((database) => {
			database
				.prepare(
					`INSERT INTO spicy_items (id, added_by, created_at, updated_at, full_bytes, thumb_bytes, meta_bytes)
					 VALUES (?, ?, ?, ?, ?, ?, ?)`
				)
				.run(id, auth.user.id, now, now, parts.full.length, parts.thumb.length, parts.meta.length);
			enqueueSpicyPush(database, { senderId: auth.user.id, senderName: auth.user.displayName }, now);
		});
	} catch (err) {
		await removeItemFiles(id);
		throw err;
	}
	notifyPushQueued();
	publishLiveEvent({ v: 1, type: 'spicy' }, { sourceDeviceId: auth.device.id });
	const row = db().prepare(`${SELECT_ITEM} WHERE i.id = ?`).get(id) as SpicyItemRow | undefined;
	if (!row) throw new ApiError(500, 'internal_error', 'Could not save the Spicy item.');
	return itemRowToApi(row, auth.user.role);
}

/** Keyset cursor for the newest-first list: (created_at DESC, id DESC). */
export function spicyItemCursor(item: Pick<SpicyItem, 'id' | 'createdAt'>): string {
	const ms = Date.parse(item.createdAt);
	return `${Number.isFinite(ms) ? ms : 0}:${item.id}`;
}

export function parseSpicyItemCursor(raw: string): { createdMs: number; id: string } | null {
	const match = /^(\d{1,16}):(spi_[A-Za-z0-9_-]{4,64})$/.exec(raw.trim());
	if (!match) return null;
	const createdMs = Number(match[1]);
	if (!Number.isSafeInteger(createdMs)) return null;
	return { createdMs, id: match[2] };
}

export interface SpicyItemListQuery {
	limit?: number;
	before?: string | null;
	/** Caller's role (decides `favorite` and the me/other like filter columns). Defaults to owner. */
	viewerRole?: Role;
	/** Filter to pictures liked by the caller (`me`), the other person (`other`) or both. */
	likedBy?: LikeFilter | null;
	/** Legacy alias for `likedBy: 'me'`. */
	favoritesOnly?: boolean;
}

/**
 * One page of encrypted pictures, newest first, each with both people's likes (`likes`) and the
 * caller's own like (`favorite`). `likedBy` restricts the page to pictures liked by the caller
 * (`me`), the other person (`other`) or both (`both`); cursor paging works the same either way.
 */
export function listSpicyItems(query: SpicyItemListQuery = {}): SpicyItemsResponse {
	const limit = Math.min(
		LIMITS.spicyPageMax,
		Math.max(1, Math.round(query.limit ?? LIMITS.spicyPageDefault))
	);
	const viewerRole: Role = query.viewerRole ?? 'owner';
	const otherRole: Role = viewerRole === 'owner' ? 'partner' : 'owner';
	const filter: LikeFilter | null = query.likedBy ?? (query.favoritesOnly ? 'me' : null);
	const conditions: string[] = [];
	const params: Array<number | string> = [];
	if (query.before) {
		const cursor = parseSpicyItemCursor(query.before);
		if (!cursor) {
			throw new ApiError(400, 'validation_error', 'before must be a cursor returned by this endpoint.');
		}
		conditions.push('(i.created_at < ? OR (i.created_at = ? AND i.id < ?))');
		params.push(cursor.createdMs, cursor.createdMs, cursor.id);
	}
	if (filter === 'me') {
		conditions.push(`i.${spicyItemLikeColumn(viewerRole)} IS NOT NULL`);
	} else if (filter === 'other') {
		conditions.push(`i.${spicyItemLikeColumn(otherRole)} IS NOT NULL`);
	} else if (filter === 'both') {
		conditions.push('i.owner_favorited_at IS NOT NULL AND i.partner_favorited_at IS NOT NULL');
	}
	const whereClause = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
	const rows = db()
		.prepare(`${SELECT_ITEM}${whereClause} ORDER BY i.created_at DESC, i.id DESC LIMIT ?`)
		.all(...params, limit + 1) as unknown as SpicyItemRow[];
	const hasMore = rows.length > limit;
	const items = rows.slice(0, limit).map((row) => itemRowToApi(row, viewerRole));
	return {
		items,
		hasMore,
		nextCursor: hasMore && items.length > 0 ? spicyItemCursor(items[items.length - 1]) : null
	};
}

/**
 * Like / unlike one Spicy picture (the "flame") for the signed-in caller. Each person has their
 * own like timestamp (`owner_favorited_at` / `partner_favorited_at`), so either of you can flame
 * or unflame any picture for yourself without changing the other person's like. Re-liking keeps
 * the first like time. Likes are metadata only — the ciphertext files are never touched.
 */
export function setSpicyItemFavorite(auth: AuthContext, id: string, favorite: boolean): SpicyItem {
	if (!ITEM_ID_RE.test(id)) throw new ApiError(404, 'not_found', 'Spicy item not found.');
	const row = db().prepare(`${SELECT_ITEM} WHERE i.id = ?`).get(id) as SpicyItemRow | undefined;
	if (!row) throw new ApiError(404, 'not_found', 'Spicy item not found.');
	const column = spicyItemLikeColumn(auth.user.role);
	const current = column === 'owner_favorited_at' ? row.owner_favorited_at : row.partner_favorited_at;
	const next = favorite ? (current ?? Date.now()) : null;
	db().prepare(`UPDATE spicy_items SET ${column} = ? WHERE id = ?`).run(next, id);
	const updated = db().prepare(`${SELECT_ITEM} WHERE i.id = ?`).get(id) as
		| SpicyItemRow
		| undefined;
	if (!updated) throw new ApiError(404, 'not_found', 'Spicy item not found.');
	return itemRowToApi(updated, auth.user.role);
}

/**
 * Grade one Spicy picture's spiciness (whole number 0–5). Only the person who did NOT add the
 * picture may rate it — the uploader can never grade their own picture (403 `forbidden`). The
 * rater can change the grade later; the value is stored in that rater's column and is metadata
 * only (the ciphertext files + `updated_at` are never touched).
 */
export function setSpicyItemRating(auth: AuthContext, id: string, rating: number): SpicyItem {
	if (
		!Number.isInteger(rating) ||
		rating < LIMITS.spicyRatingMin ||
		rating > LIMITS.spicyRatingMax
	) {
		throw new ApiError(
			400,
			'validation_error',
			`rating must be a whole number from ${LIMITS.spicyRatingMin} to ${LIMITS.spicyRatingMax}.`
		);
	}
	if (!ITEM_ID_RE.test(id)) throw new ApiError(404, 'not_found', 'Spicy item not found.');
	const row = db().prepare(`${SELECT_ITEM} WHERE i.id = ?`).get(id) as SpicyItemRow | undefined;
	if (!row) throw new ApiError(404, 'not_found', 'Spicy item not found.');
	if (row.added_by_role === auth.user.role) {
		throw new ApiError(
			403,
			'forbidden',
			"You can't rate a Spicy photo you added — only the other person can."
		);
	}
	const column = auth.user.role === 'owner' ? 'owner_rating' : 'partner_rating';
	db().prepare(`UPDATE spicy_items SET ${column} = ? WHERE id = ?`).run(rating, id);
	const updated = db().prepare(`${SELECT_ITEM} WHERE i.id = ?`).get(id) as
		| SpicyItemRow
		| undefined;
	if (!updated) throw new ApiError(404, 'not_found', 'Spicy item not found.');
	return itemRowToApi(updated, auth.user.role);
}

export function getSpicyItem(id: string, viewerRole: Role = 'owner'): SpicyItem | null {
	if (!ITEM_ID_RE.test(id)) return null;
	const row = db().prepare(`${SELECT_ITEM} WHERE i.id = ?`).get(id) as SpicyItemRow | undefined;
	return row ? itemRowToApi(row, viewerRole) : null;
}

/** Read one ciphertext part (`full`, `thumb` or `meta`) of an item (photo or video ciphertext). Throws 404 when missing. */
export async function readSpicyItemPart(
	id: string,
	part: SpicyItemPart
): Promise<{ item: SpicyItem; data: Buffer }> {
	const item = getSpicyItem(id);
	if (!item) throw new ApiError(404, 'not_found', 'Spicy item not found.');
	let data: Buffer;
	try {
		data = await fsp.readFile(itemFilePath(id, part));
	} catch {
		throw new ApiError(404, 'not_found', 'Spicy item not found.');
	}
	return { item, data };
}

/** Delete an encrypted photo or video (either person can) — removes the row and all three ciphertext files. */
export async function deleteSpicyItem(id: string): Promise<void> {
	if (!ITEM_ID_RE.test(id)) throw new ApiError(404, 'not_found', 'Spicy item not found.');
	const result = db().prepare('DELETE FROM spicy_items WHERE id = ?').run(id);
	if (Number(result.changes) === 0) throw new ApiError(404, 'not_found', 'Spicy item not found.');
	await removeItemFiles(id);
}

// ---------------------------------------------------------------------------------------------
// Encrypted shared notes
// ---------------------------------------------------------------------------------------------

function noteRowToApi(row: SpicyNoteRow): SpicyNote {
	return {
		id: row.id,
		addedBy: row.added_by_role,
		body: row.body,
		createdAt: iso(row.created_at),
		updatedAt: iso(row.updated_at)
	};
}

const SELECT_NOTE = `SELECT n.id, n.added_by, u.role AS added_by_role, n.body, n.created_at, n.updated_at
	FROM spicy_notes n JOIN users u ON u.id = n.added_by`;

function validateNoteBody(body: string): void {
	base64Bytes(body, 'body', SPICY_MIN_CIPHER_BYTES, LIMITS.spicyMaxNoteBytes);
}

/** Every shared Spicy note, newest first (still ciphertext — only devices can read the text). */
export function listSpicyNotes(): SpicyNote[] {
	const rows = db()
		.prepare(`${SELECT_NOTE} ORDER BY n.created_at DESC, n.id DESC`)
		.all() as unknown as SpicyNoteRow[];
	return rows.map(noteRowToApi);
}

export function createSpicyNote(auth: AuthContext, body: string): SpicyNote {
	validateNoteBody(body);
	const id = newId('spn', 16);
	const now = Date.now();
	tx((database) => {
		database
			.prepare(
				'INSERT INTO spicy_notes (id, added_by, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
			)
			.run(id, auth.user.id, body, now, now);
		enqueueSpicyPush(database, { senderId: auth.user.id, senderName: auth.user.displayName }, now);
	});
	notifyPushQueued();
	publishLiveEvent({ v: 1, type: 'spicy' }, { sourceDeviceId: auth.device.id });
	const row = db().prepare(`${SELECT_NOTE} WHERE n.id = ?`).get(id) as SpicyNoteRow | undefined;
	if (!row) throw new ApiError(500, 'internal_error', 'Could not save the Spicy note.');
	return noteRowToApi(row);
}

/** Replace a note's ciphertext (either person can edit a shared note). */
export function updateSpicyNote(auth: AuthContext, id: string, body: string): SpicyNote {
	if (!NOTE_ID_RE.test(id)) throw new ApiError(404, 'not_found', 'That Spicy note could not be found.');
	validateNoteBody(body);
	const now = Date.now();
	const result = db()
		.prepare('UPDATE spicy_notes SET body = ?, updated_at = ? WHERE id = ?')
		.run(body, now, id);
	if (Number(result.changes) === 0) {
		throw new ApiError(404, 'not_found', 'That Spicy note could not be found.');
	}
	const row = db().prepare(`${SELECT_NOTE} WHERE n.id = ?`).get(id) as SpicyNoteRow | undefined;
	if (!row) throw new ApiError(404, 'not_found', 'That Spicy note could not be found.');
	return noteRowToApi(row);
}

export function deleteSpicyNote(id: string): void {
	if (!NOTE_ID_RE.test(id)) throw new ApiError(404, 'not_found', 'That Spicy note could not be found.');
	const result = db().prepare('DELETE FROM spicy_notes WHERE id = ?').run(id);
	if (Number(result.changes) === 0) {
		throw new ApiError(404, 'not_found', 'That Spicy note could not be found.');
	}
}

// ---------------------------------------------------------------------------------------------
// Reset everything
// ---------------------------------------------------------------------------------------------

export interface SpicyResetResult {
	items: number;
	notes: number;
	key: boolean;
}

/**
 * Erase every Spicy item + note and their ciphertext files, keeping the shared E2E key material
 * untouched (the master password is managed in Settings → E2E Encryption and is shared with Chat).
 * Either person can do this after explicit confirmation.
 */
export async function clearSpicyContent(): Promise<SpicyResetResult> {
	const database = db();
	const itemCount = database.prepare('DELETE FROM spicy_items').run();
	const notesCount = database.prepare('DELETE FROM spicy_notes').run();
	await fsp.rm(config.spicyDir, { recursive: true, force: true });
	return { items: Number(itemCount.changes), notes: Number(notesCount.changes), key: false };
}

/**
 * Testing / full-reset helper: erase every Spicy item, note, the shared key row and all Spicy
 * ciphertext files. (The Settings button uses `clearSpicyContent()` so Chat's key survives.)
 */
export async function resetSpicy(): Promise<SpicyResetResult> {
	const database = db();
	const itemCount = database.prepare('DELETE FROM spicy_items').run();
	const notesCount = database.prepare('DELETE FROM spicy_notes').run();
	const keyCount = database.prepare('DELETE FROM spicy_key').run();
	await fsp.rm(config.spicyDir, { recursive: true, force: true });
	return {
		items: Number(itemCount.changes),
		notes: Number(notesCount.changes),
		key: Number(keyCount.changes) > 0
	};
}

/** Testing helper: number of ciphertext files currently stored on disk. */
export function spicyFileCount(): number {
	try {
		return fs.readdirSync(config.spicyDir).length;
	} catch {
		return 0;
	}
}

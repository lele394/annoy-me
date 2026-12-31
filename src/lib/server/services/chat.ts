import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config';
import { db, tx } from '../db';
import { ApiError } from '../http';
import { newId } from '../ids';
import { LIMITS } from '#lib/shared/constants.ts';
import { CHAT_BLOB_ID_RE, CHAT_ENVELOPE_ID_RE } from '#lib/shared/chat.ts';
import type { ChatEnvelope, ChatEnvelopeListResponse } from '#lib/shared/types.ts';
import { SPICY_MIN_CIPHER_BYTES, isValidBase64Within } from '#lib/shared/spicy-crypto.ts';
import type { AuthContext } from './auth.ts';
import { publishLiveEvent } from './live-events.ts';
import { enqueueChatPush, notifyPushQueued } from './push.ts';

// Chat is end-to-end encrypted and its history lives on the devices (IndexedDB). The server is
// only a short-lived encrypted relay: opaque envelopes + opaque encrypted media blobs are kept
// until every active device of both people has acknowledged them, or until the TTL expires. The
// server never parses, sniffs, decrypts or logs payloads — only ids, sizes and timestamps.

const DAY_MS = 24 * 60 * 60 * 1000;
const ID_RE = CHAT_ENVELOPE_ID_RE;
const BLOB_RE = CHAT_BLOB_ID_RE;

interface ChatEnvelopeRow {
	seq: number;
	id: string;
	sender_id: string;
	sender_device_id: string | null;
	created_at: number;
	ciphertext: Uint8Array;
	sender_role: 'owner' | 'partner';
}

interface ChatBlobRow {
	id: string;
	sender_id: string;
	size_bytes: number;
	created_at: number;
}

function iso(ms: number): string {
	return new Date(ms).toISOString();
}

function requireEnvelopeId(id: string): string {
	if (typeof id !== 'string' || !ID_RE.test(id)) {
		throw new ApiError(400, 'validation_error', 'Invalid chat envelope id.');
	}
	return id;
}

function requireBlobId(id: string): string {
	if (typeof id !== 'string' || !BLOB_RE.test(id)) {
		throw new ApiError(404, 'not_found', 'Chat blob not found.');
	}
	return id;
}

/** On-disk path of one encrypted Chat relay blob (`DATA_DIR/chat/<id>.bin`). */
export function chatBlobFilePath(id: string): string {
	requireBlobId(id);
	return path.join(config.chatDir, `${id}.bin`);
}

async function writeAtomic(file: string, data: Buffer): Promise<void> {
	await fsp.mkdir(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	await fsp.writeFile(tmp, data);
	await fsp.rename(tmp, file);
}

// ---------------------------------------------------------------------------------------------
// Encrypted relay blobs
// ---------------------------------------------------------------------------------------------

/**
 * Store one opaque encrypted Chat blob (image/video/poster/voice ciphertext) in DATA_DIR/chat.
 * The bytes are written untouched; nothing is sniffed or decoded.
 */
export async function createChatBlob(
	auth: AuthContext,
	data: Buffer,
	now = Date.now()
): Promise<{ id: string; sizeBytes: number }> {
	if (data.length < SPICY_MIN_CIPHER_BYTES) {
		throw new ApiError(400, 'validation_error', 'That encrypted chat file is too short.');
	}
	if (data.length > LIMITS.chatMaxBlobBytes) {
		const mb = Math.round(LIMITS.chatMaxBlobBytes / (1024 * 1024));
		throw new ApiError(413, 'payload_too_large', `That encrypted chat file is too large (max ${mb} MB).`);
	}
	const id = newId('chb', 16);
	await writeAtomic(chatBlobFilePath(id), data);
	try {
		db()
			.prepare('INSERT INTO chat_blobs (id, sender_id, size_bytes, created_at) VALUES (?, ?, ?, ?)')
			.run(id, auth.user.id, data.length, now);
	} catch (err) {
		await fsp.rm(chatBlobFilePath(id), { force: true }).catch(() => {});
		throw err;
	}
	return { id, sizeBytes: data.length };
}

/** Read one encrypted blob (any signed-in pair member; ownership is not revealed to the client). */
export async function readChatBlob(id: string): Promise<Buffer> {
	requireBlobId(id);
	const row = db().prepare('SELECT * FROM chat_blobs WHERE id = ?').get(id) as ChatBlobRow | undefined;
	if (!row) throw new ApiError(404, 'not_found', 'Chat blob not found.');
	try {
		return await fsp.readFile(chatBlobFilePath(id));
	} catch {
		throw new ApiError(404, 'not_found', 'Chat blob not found.');
	}
}

// ---------------------------------------------------------------------------------------------
// Envelope delivery / cleanup
// ---------------------------------------------------------------------------------------------

/**
 * Delete envelopes by id and any of their linked blobs that are no longer referenced. Unrelated
 * unlinked blobs are never touched here (they may be in the middle of being uploaded).
 */
async function deleteEnvelopes(ids: string[]): Promise<void> {
	if (ids.length === 0) return;
	const database = db();
	const placeholders = ids.map(() => '?').join(',');
	const blobRows = database
		.prepare(`SELECT DISTINCT blob_id FROM chat_envelope_blobs WHERE envelope_id IN (${placeholders})`)
		.all(...ids) as Array<{ blob_id: string }>;
	tx((d) => {
		d.prepare(`DELETE FROM chat_envelopes WHERE id IN (${placeholders})`).run(...ids);
	});
	for (const { blob_id } of blobRows) {
		const ref = database
			.prepare('SELECT COUNT(*) AS n FROM chat_envelope_blobs WHERE blob_id = ?')
			.get(blob_id) as { n: number };
		if (ref.n > 0) continue;
		const removed = database.prepare('DELETE FROM chat_blobs WHERE id = ?').run(blob_id);
		if (Number(removed.changes) > 0) {
			await fsp.rm(chatBlobFilePath(blob_id), { force: true }).catch(() => {});
		}
	}
}

/**
 * Delete every envelope that all currently active devices (of both people) have acknowledged.
 * Only devices with a non-revoked session count: a signed-out device (session revoked, device
 * row kept) must not keep ciphertext alive until the 7-day TTL. A new device added later is not
 * counted for old envelopes; if a device is removed, its receipt cascades away and the next
 * sweep can finish delivery to the remaining devices.
 */
export async function sweepDeliveredEnvelopes(): Promise<number> {
	const rows = db()
		.prepare(
			`SELECT e.id FROM chat_envelopes e
			 WHERE NOT EXISTS (
			   SELECT 1 FROM devices d
			   WHERE EXISTS (
			       SELECT 1 FROM sessions s WHERE s.device_id = d.id AND s.revoked_at IS NULL
			     )
			     AND NOT EXISTS (
			       SELECT 1 FROM chat_receipts r WHERE r.envelope_id = e.id AND r.device_id = d.id
			     )
			 )`
		)
		.all() as Array<{ id: string }>;
	const ids = rows.map((row) => row.id);
	await deleteEnvelopes(ids);
	return ids.length;
}

/** Delete expired envelopes + old orphan blobs. Called from the hourly maintenance tick. */
export async function cleanupChatRelay(now = Date.now()): Promise<{ envelopes: number; blobs: number }> {
	const database = db();
	const envelopeCutoff = now - LIMITS.chatEnvelopeTtlDays * DAY_MS;
	const expired = database
		.prepare('SELECT id FROM chat_envelopes WHERE created_at < ?')
		.all(envelopeCutoff) as Array<{ id: string }>;
	const expiredIds = expired.map((row) => row.id);
	await deleteEnvelopes(expiredIds);

	const blobCutoff = now - LIMITS.chatOrphanBlobHours * 60 * 60 * 1000;
	const orphanRows = database
		.prepare(
			`SELECT b.id FROM chat_blobs b
			 WHERE b.created_at < ?
			   AND NOT EXISTS (SELECT 1 FROM chat_envelope_blobs eb WHERE eb.blob_id = b.id)`
		)
		.all(blobCutoff) as Array<{ id: string }>;
	for (const { id } of orphanRows) {
		const removed = database.prepare('DELETE FROM chat_blobs WHERE id = ?').run(id);
		if (Number(removed.changes) > 0) {
			await fsp.rm(chatBlobFilePath(id), { force: true }).catch(() => {});
		}
	}
	return { envelopes: expiredIds.length, blobs: orphanRows.length };
}

// ---------------------------------------------------------------------------------------------
// Envelopes
// ---------------------------------------------------------------------------------------------

export interface CreateChatEnvelopeInput {
	id: string;
	ciphertext: Buffer;
	blobIds?: string[];
	/** Optional encrypted notification preview line (base64) for message envelopes. */
	preview?: string | null;
}

export interface CreateChatEnvelopeResult {
	id: string;
	createdAt: string;
	replayed: boolean;
}

/**
 * Accept one encrypted envelope for relay. The sender's own device gets an immediate receipt (it
 * already stored the message locally); every other active device will fetch + ack it. The envelope
 * and its blobs are removed as soon as every active device has acknowledged it.
 */
export async function createChatEnvelope(
	auth: AuthContext,
	input: CreateChatEnvelopeInput,
	now = Date.now()
): Promise<CreateChatEnvelopeResult> {
	const id = requireEnvelopeId(input.id);
	if (
		!Buffer.isBuffer(input.ciphertext) ||
		input.ciphertext.length < SPICY_MIN_CIPHER_BYTES ||
		input.ciphertext.length > LIMITS.chatMaxEnvelopeBytes
	) {
		throw new ApiError(
			400,
			'validation_error',
			`Encrypted envelope must be between ${SPICY_MIN_CIPHER_BYTES} bytes and ${Math.round(LIMITS.chatMaxEnvelopeBytes / 1024)} KB.`
		);
	}
	const blobIds = [...new Set(input.blobIds ?? [])];
	if (blobIds.length > LIMITS.chatMaxBlobsPerEnvelope) {
		throw new ApiError(400, 'validation_error', `An envelope can reference at most ${LIMITS.chatMaxBlobsPerEnvelope} blobs.`);
	}
	for (const blobId of blobIds) {
		if (typeof blobId !== 'string' || !BLOB_RE.test(blobId)) {
			throw new ApiError(400, 'validation_error', 'One of the referenced chat blobs is invalid.');
		}
	}
	const preview = input.preview ?? null;
	if (preview !== null) {
		if (
			typeof preview !== 'string' ||
			preview.length < 40 ||
			!isValidBase64Within(preview, LIMITS.chatNotifyPreviewMaxBytes)
		) {
			throw new ApiError(400, 'validation_error', 'preview must be a small encrypted preview line (base64).');
		}
	}

	const database = db();
	const existing = database
		.prepare('SELECT id, sender_id, created_at FROM chat_envelopes WHERE id = ?')
		.get(id) as { id: string; sender_id: string; created_at: number } | undefined;
	if (existing) {
		if (existing.sender_id !== auth.user.id) {
			throw new ApiError(409, 'conflict', 'That chat envelope id was already used.');
		}
		return { id, createdAt: iso(existing.created_at), replayed: true };
	}
	for (const blobId of blobIds) {
		const blob = database
			.prepare('SELECT id, sender_id FROM chat_blobs WHERE id = ?')
			.get(blobId) as { id: string; sender_id: string } | undefined;
		if (!blob || blob.sender_id !== auth.user.id) {
			throw new ApiError(400, 'validation_error', 'A referenced chat blob was not found — upload it again.');
		}
		const linked = database
			.prepare('SELECT envelope_id FROM chat_envelope_blobs WHERE blob_id = ?')
			.get(blobId) as { envelope_id: string } | undefined;
		if (linked && linked.envelope_id !== id) {
			throw new ApiError(409, 'conflict', 'A referenced chat blob is already attached to another envelope.');
		}
	}

	try {
		tx((d) => {
			d.prepare(
				`INSERT INTO chat_envelopes (id, sender_id, sender_device_id, created_at, ciphertext)
				 VALUES (?, ?, ?, ?, ?)`
			).run(id, auth.user.id, auth.device.id, now, input.ciphertext);
			const link = d.prepare('INSERT OR IGNORE INTO chat_envelope_blobs (envelope_id, blob_id) VALUES (?, ?)');
			for (const blobId of blobIds) link.run(id, blobId);
			// The sending device already has the message locally (or is the reaction author).
			d.prepare('INSERT OR IGNORE INTO chat_receipts (envelope_id, device_id, acked_at) VALUES (?, ?, ?)').run(
				id,
				auth.device.id,
				now
			);
			// Message envelopes may carry an encrypted notification preview line. Reactions/read
			// receipts have no preview and therefore never notify.
			if (preview) {
				enqueueChatPush(d, { senderId: auth.user.id, senderName: auth.user.displayName, previews: [preview] }, now);
			}
		});
	} catch (err) {
		// Concurrent retry with the same id: return the stored envelope if it is ours.
		const raced = database
			.prepare('SELECT id, sender_id, created_at FROM chat_envelopes WHERE id = ?')
			.get(id) as { id: string; sender_id: string; created_at: number } | undefined;
		if (raced && raced.sender_id === auth.user.id) {
			return { id, createdAt: iso(raced.created_at), replayed: true };
		}
		throw err;
	}

	// Committed: drain any Chat preview push right away and wake other open apps (the recipient's
	// devices and the sender's other devices) so they fetch + decrypt + ack the envelope now.
	notifyPushQueued();
	publishLiveEvent({ v: 1, type: 'chat' }, { sourceDeviceId: auth.device.id });
	await sweepDeliveredEnvelopes();
	return { id, createdAt: iso(now), replayed: false };
}

export interface ChatEnvelopeListQuery {
	limit?: number;
	afterSeq?: number;
}

/**
 * Envelopes waiting for the calling device, oldest first (`seq ASC`). Only envelopes this device
 * has not acknowledged yet are returned; ciphertext is base64 for JSON transport.
 */
export function listChatEnvelopes(
	auth: AuthContext,
	query: ChatEnvelopeListQuery = {}
): ChatEnvelopeListResponse {
	const limit = Math.min(
		LIMITS.chatPageMax,
		Math.max(1, Math.round(query.limit ?? LIMITS.chatPageDefault))
	);
	const afterSeq = query.afterSeq ?? 0;
	const database = db();
	const rows = database
		.prepare(
			`SELECT e.seq, e.id, e.sender_id, e.sender_device_id, e.created_at, e.ciphertext, u.role AS sender_role
			 FROM chat_envelopes e
			 JOIN users u ON u.id = e.sender_id
			 WHERE e.seq > ?
			   AND NOT EXISTS (
			     SELECT 1 FROM chat_receipts r WHERE r.envelope_id = e.id AND r.device_id = ?
			   )
			 ORDER BY e.seq ASC LIMIT ?`
		)
		.all(afterSeq, auth.device.id, limit + 1) as unknown as ChatEnvelopeRow[];
	const hasMore = rows.length > limit;
	const page = rows.slice(0, limit);
	const blobStmt = database.prepare('SELECT blob_id FROM chat_envelope_blobs WHERE envelope_id = ? ORDER BY blob_id');
	const envelopes: ChatEnvelope[] = page.map((row) => ({
		seq: row.seq,
		id: row.id,
		createdAt: iso(row.created_at),
		sender: row.sender_role,
		senderDeviceId: row.sender_device_id,
		ciphertext: Buffer.from(row.ciphertext).toString('base64'),
		blobIds: (blobStmt.all(row.id) as Array<{ blob_id: string }>).map((b) => b.blob_id)
	}));
	return { envelopes, hasMore };
}

/** Record receipts for this device, then delete fully delivered envelopes. */
export async function ackChatEnvelopes(auth: AuthContext, ids: string[], now = Date.now()): Promise<{ acked: number }> {
	if (!Array.isArray(ids) || ids.length < 1 || ids.length > 200) {
		throw new ApiError(400, 'validation_error', 'Provide between 1 and 200 envelope ids.');
	}
	const unique = [...new Set(ids)];
	for (const id of unique) requireEnvelopeId(id);
	let acked = 0;
	tx((database) => {
		const exists = database.prepare('SELECT 1 FROM chat_envelopes WHERE id = ?');
		const insert = database.prepare(
			'INSERT OR IGNORE INTO chat_receipts (envelope_id, device_id, acked_at) VALUES (?, ?, ?)'
		);
		for (const id of unique) {
			if (!exists.get(id)) continue;
			const result = insert.run(id, auth.device.id, now);
			acked += Number(result.changes);
		}
	});
	await sweepDeliveredEnvelopes();
	return { acked };
}

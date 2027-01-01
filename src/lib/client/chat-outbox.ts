// Chat's outbox handler: queued messages live in IndexedDB (local message + plaintext blobs) and
// are encrypted/uploaded/relayed only when the outbox flushes online. Keeping the queue at the
// plaintext-local stage means a queued message survives reloads, is readable/editable in the local
// history immediately, and never needs a second copy of the encrypted media.
//
// The envelope id is the local message id, so a retry after a lost response is idempotent on the
// relay (it returns the already-stored envelope as a replay). Orphaned relay blobs from a failed
// attempt are cleaned up by the relay's normal 24 h orphan sweep.

import { api, ApiError } from './api.ts';
import {
	chatDeleteMessage,
	chatGetBlob,
	chatGetMessage,
	chatPutMessage
} from './idb.ts';
import { online } from './online.svelte.ts';
import { serverUploadLimit } from './upload-guard.svelte.ts';
import { formatLimitBytes, multipartRequestBytes } from '#lib/shared/upload-limits.ts';
import { outbox, type OutboxOutcome } from './outbox.svelte.ts';
import { spicy } from './spicy.svelte.ts';
import { stickerStore } from './stickers.svelte.ts';
import {
	buildChatNotifyLine,
	chatLocalBlobKeys,
	type ChatDeletePayload,
	type ChatEditPayload,
	type ChatLocalMedia,
	type ChatLocalMessage,
	type ChatMessageStatus,
	type ChatPendingAction,
	type ChatWireMedia,
	type ChatWirePayload
} from '#lib/shared/chat.ts';
import type { OutboxRecord } from './idb.ts';
import {
	bytesToBase64,
	encryptBlob,
	encryptLargeBlob,
	encryptString
} from '#lib/shared/spicy-crypto.ts';

export const CHAT_OUTBOX_KIND = 'chat-message';
/** Queued encrypted edit/delete envelope for one message (payload is applied optimistically). */
export const CHAT_EDIT_OUTBOX_KIND = 'chat-edit';
export const CHAT_DELETE_OUTBOX_KIND = 'chat-delete';
/** Window event carrying `{ id, status, error? }` after a queued message changes state. */
export const CHAT_STATUS_EVENT = 'am:chat-status';
/** Window event `{ targetId, action, error? }` when a queued edit/delete is permanently rejected. */
export const CHAT_ACTION_FAILED_EVENT = 'am:chat-action-failed';

// Per-message async lock shared by the send handler and ChatPanel. It serializes the short
// read→mark-sending/apply-edit→persist steps so a queued message edit and the outbox picking that
// message up can never interleave: either the edit lands first (the send uses the new text), or
// the send claims the message first and the edit becomes a queued "sent then edited" mutation.
const messageLocks = new Map<string, Promise<void>>();

export function withChatMessageLock<T>(id: string, task: () => Promise<T>): Promise<T> {
	const previous = messageLocks.get(id) ?? Promise.resolve();
	const run = previous.catch(() => {}).then(task);
	const tail = run.then(
		() => undefined,
		() => undefined
	);
	messageLocks.set(id, tail);
	void tail.finally(() => {
		if (messageLocks.get(id) === tail) messageLocks.delete(id);
	});
	return run;
}

/** Queue one encrypted edit envelope for an already-sent (or currently-sending) message. */
export async function enqueueChatEditAction(
	input: { targetId: string; text: string; createdAt: number; envelopeId: string },
	options: { flush?: boolean } = {}
): Promise<void> {
	await outbox.enqueue(
		{
			id: input.envelopeId,
			kind: CHAT_EDIT_OUTBOX_KIND,
			createdAt: input.createdAt,
			payload: {
				targetId: input.targetId,
				envelopeId: input.envelopeId,
				text: input.text,
				createdAt: input.createdAt
			}
		},
		{ flush: options.flush }
	);
}

/** Queue one encrypted delete envelope for a message. */
export async function enqueueChatDeleteAction(
	input: { targetId: string; createdAt: number; envelopeId: string },
	options: { flush?: boolean } = {}
): Promise<void> {
	await outbox.enqueue(
		{
			id: input.envelopeId,
			kind: CHAT_DELETE_OUTBOX_KIND,
			createdAt: input.createdAt,
			payload: {
				targetId: input.targetId,
				envelopeId: input.envelopeId,
				createdAt: input.createdAt
			}
		},
		{ flush: options.flush }
	);
}

/** Cancel waiting edit/delete actions for one message (active ones cannot be cancelled). */
export async function cancelQueuedChatActions(
	targetId: string,
	options: { actions?: ChatPendingAction[]; exceptId?: string } = {}
): Promise<void> {
	const wanted = new Set(options.actions ?? ['edit', 'delete']);
	const ids = outbox.items
		.filter((item) => {
			if (item.id === options.exceptId) return false;
			if (item.kind !== CHAT_EDIT_OUTBOX_KIND && item.kind !== CHAT_DELETE_OUTBOX_KIND) return false;
			if (!wanted.has(item.kind === CHAT_EDIT_OUTBOX_KIND ? 'edit' : 'delete')) return false;
			return item.payload?.targetId === targetId;
		})
		.map((item) => item.id);
	for (const id of ids) await outbox.cancel(id);
}

export interface QueueChatOptions {
	/** Extra handler data (e.g. `{ stickerId }` to bump latest-use order after the send lands). */
	payload?: Record<string, unknown>;
	/** Batch sends queue every item first and flush once at the end. */
	deferFlush?: boolean;
}

class ChatOutboxPermanentError extends Error {}

function emitChatStatus(id: string, status: ChatMessageStatus, error?: string): void {
	if (typeof window === 'undefined') return;
	window.dispatchEvent(new CustomEvent(CHAT_STATUS_EVENT, { detail: { id, status, error } }));
}

/**
 * Persist an optimistic own message locally with a queued/sending status and add it to the durable
 * outbox. Never performs network I/O itself: `outbox` flushes immediately when online, and retries
 * on reconnect/visibility/interval otherwise.
 */
export async function queueChatMessage(
	message: ChatLocalMessage,
	options: QueueChatOptions = {}
): Promise<ChatMessageStatus> {
	const status: ChatMessageStatus = online.offline ? 'queued' : 'sending';
	const stored: ChatLocalMessage = { ...message, status };
	await chatPutMessage(stored);
	try {
		await outbox.enqueue(
			{
				id: message.id,
				kind: CHAT_OUTBOX_KIND,
				createdAt: message.createdAt,
				payload: options.payload
			},
			{ flush: options.deferFlush ? false : true }
		);
	} catch (err) {
		// Do not leave a local message with no outbox record behind if persistence failed.
		await chatDeleteMessage(message.id).catch(() => {});
		throw err;
	}
	emitChatStatus(message.id, status);
	return status;
}

function classifyChatOutboxError(err: unknown): OutboxOutcome {
	if (err instanceof ChatOutboxPermanentError) return { status: 'drop', error: err.message };
	if (err instanceof ApiError) {
		if (
			err.status === 0 ||
			err.status === 408 ||
			err.status === 425 ||
			err.status === 429 ||
			err.status >= 500
		) {
			return { status: 'retry', error: err.message };
		}
		return { status: 'drop', error: err.message };
	}
	return {
		status: 'retry',
		error: err instanceof Error ? err.message : 'Waiting for a connection.'
	};
}

async function ensureChatKey(): Promise<CryptoKey | null> {
	if (spicy.chatReady) return spicy.chatKey;
	// Manually locked Chat stays locked: keep the item queued until the person unlocks it.
	if (spicy.chatLocked) return null;
	await spicy.loadMeta(false).catch(() => {});
	return spicy.chatReady ? spicy.chatKey : null;
}

function wireMedia(
	local: ChatLocalMedia,
	fullBlobId: string,
	thumbBlobId: string | null
): ChatWireMedia {
	return {
		kind: local.kind,
		mime: local.mime,
		width: local.width,
		height: local.height,
		durationMs: local.durationMs,
		fullBlobId,
		thumbBlobId
	};
}

async function uploadEncryptedBlob(
	blob: Blob,
	onProgress?: (percent: number) => void
): Promise<{ id: string }> {
	// Queued/offline flushes bypass the composer's too-big dialog: fail with the same clear limit
	// message instead of sending a request the server's body limit will reject.
	const limit = serverUploadLimit();
	if (limit !== null) {
		const total = multipartRequestBytes(blob.size);
		if (total > limit) {
			throw new ApiError(
				413,
				'request_too_large',
				`That attachment is too big for the server's upload limit (${formatLimitBytes(limit)} per request) — send it again with more compression.`,
				{ limitBytes: limit }
			);
		}
	}
	const form = new FormData();
	form.append('file', blob, 'blob.bin');
	const res = await api.upload<{ blob: { id: string } }>('/api/v1/chat/blobs', form, {
		onProgress: onProgress ? ({ percent }) => onProgress(percent) : undefined
	});
	return res.blob;
}

async function encryptAndUploadMedia(
	key: CryptoKey,
	localMedia: ChatLocalMedia,
	fullPlain: Blob,
	thumbPlain: Blob | null,
	onProgress?: (percent: number) => void
): Promise<{ wire: ChatWireMedia; blobIds: string[] }> {
	if (localMedia.kind === 'video' && thumbPlain) {
		const [fullCipher, posterCipher] = await Promise.all([
			encryptLargeBlob(key, fullPlain),
			encryptBlob(key, thumbPlain)
		]);
		const totalCipher = Math.max(1, fullCipher.size + posterCipher.size);
		const weightFull = fullCipher.size / totalCipher;
		const weightPoster = posterCipher.size / totalCipher;
		let fullPercent = 0;
		let posterPercent = 0;
		const report = () => onProgress?.(Math.round(fullPercent * weightFull + posterPercent * weightPoster));
		const [fullUp, posterUp] = await Promise.all([
			uploadEncryptedBlob(fullCipher, (percent) => {
				fullPercent = percent;
				report();
			}),
			uploadEncryptedBlob(posterCipher, (percent) => {
				posterPercent = percent;
				report();
			})
		]);
		onProgress?.(100);
		return {
			wire: wireMedia(localMedia, fullUp.id, posterUp.id),
			blobIds: [fullUp.id, posterUp.id]
		};
	}
	const cipher = await encryptBlob(key, fullPlain);
	const uploaded = await uploadEncryptedBlob(cipher, onProgress);
	onProgress?.(100);
	return { wire: wireMedia(localMedia, uploaded.id, null), blobIds: [uploaded.id] };
}

async function encryptedPreviewLine(
	key: CryptoKey,
	text: string,
	mediaKind: ChatLocalMedia['kind'] | null
): Promise<string | undefined> {
	const notifyKey = spicy.chatNotifyKey;
	if (!notifyKey) return undefined;
	try {
		return bytesToBase64(
			await encryptString(notifyKey, buildChatNotifyLine(text, mediaKind))
		);
	} catch {
		return undefined;
	}
}

async function setMessageStatus(
	id: string,
	status: ChatMessageStatus,
	error?: string
): Promise<void> {
	const fresh = await chatGetMessage(id);
	if (!fresh) return;
	if (fresh.status !== status) await chatPutMessage({ ...fresh, status });
	emitChatStatus(id, status, error);
}

async function handleChatOutboxItem(item: OutboxRecord): Promise<OutboxOutcome> {
	const key = await ensureChatKey();
	if (!key) return { status: 'retry', error: 'Chat is locked.' };

	// Under the per-message lock: verify the message still needs sending, claim it as 'sending',
	// and take the snapshot the encrypted payload will use. If a queued edit got the lock first,
	// this snapshot already contains the edited text; if the message was deleted/cancelled while
	// queued, there is nothing left to send and its queued delete envelope handles the rest.
	const snapshot = await withChatMessageLock(
		item.id,
		async (): Promise<ChatLocalMessage | null> => {
			const current = await chatGetMessage(item.id);
			if (
				!current ||
				current.status === 'sent' ||
				current.status === 'delivered' ||
				current.status === 'read'
			)
				return null;
			if (current.deletedAt !== undefined) {
				// The other person never received this queued message (its send was cancelled by a
				// queued delete): drop the send instead of relaying a tombstoned/empty payload.
				await setMessageStatus(current.id, 'sent');
				return null;
			}
			if (current.status !== 'sending') await setMessageStatus(current.id, 'sending');
			return (await chatGetMessage(item.id)) ?? { ...current, status: 'sending' };
		}
	);
	if (!snapshot) return { status: 'done' };

	try {
		let wire: ChatWireMedia | null = null;
		let blobIds: string[] = [];
		if (snapshot.media) {
			const keys = chatLocalBlobKeys(snapshot.id);
			const fullPlain = await chatGetBlob(keys.full);
			if (!fullPlain) throw new ChatOutboxPermanentError('The saved attachment is missing on this device.');
			let thumbPlain: Blob | null = null;
			if (snapshot.media.kind === 'video') {
				thumbPlain = await chatGetBlob(keys.thumb);
				if (!thumbPlain) throw new ChatOutboxPermanentError('The saved video poster is missing on this device.');
			}
			const uploaded = await encryptAndUploadMedia(
				key,
				snapshot.media,
				fullPlain,
				thumbPlain,
				(percent) => outbox.setProgress(item.id, percent)
			);
			wire = uploaded.wire;
			blobIds = uploaded.blobIds;
		}

		const payload: ChatWirePayload = {
			v: 1,
			type: 'message',
			id: snapshot.id,
			createdAt: snapshot.createdAt,
			text: snapshot.text,
			media: wire,
			...(snapshot.replyTo ? { replyTo: snapshot.replyTo } : {}),
			...(snapshot.game ? { game: snapshot.game } : {}),
			...(snapshot.albumId ? { albumId: snapshot.albumId } : {})
		};
		const cipher = await encryptString(key, JSON.stringify(payload));
		// Game notice messages are already announced by the game push notification — don't also
		// enqueue a Chat push preview for them.
		const preview = snapshot.game
			? null
			: await encryptedPreviewLine(key, snapshot.text, snapshot.media?.kind ?? null);
		await api.post('/api/v1/chat/envelopes', {
			id: snapshot.id,
			ciphertext: bytesToBase64(cipher),
			blobIds,
			...(preview ? { preview } : {})
		});
		await setMessageStatus(snapshot.id, 'sent');
		const stickerId = typeof item.payload?.stickerId === 'string' ? item.payload.stickerId : null;
		if (stickerId) void stickerStore.markUsed(stickerId);
		return { status: 'done' };
	} catch (err) {
		const outcome = classifyChatOutboxError(err);
		if (outcome.status === 'drop') {
			await setMessageStatus(snapshot.id, 'failed', outcome.error);
		} else {
			// If an edit/delete was queued while this attempt was in flight, keep those optimistic
			// fields; only the delivery status goes back to 'queued' for the retry.
			await setMessageStatus(snapshot.id, 'queued');
		}
		return outcome;
	}
}

function emitChatActionFailed(targetId: string, action: ChatPendingAction, error?: string): void {
	if (typeof window === 'undefined') return;
	window.dispatchEvent(
		new CustomEvent(CHAT_ACTION_FAILED_EVENT, { detail: { targetId, action, error } })
	);
}

/** Send one queued encrypted edit/delete envelope. Local optimistic state is already applied. */
async function handleChatMutationOutboxItem(item: OutboxRecord): Promise<OutboxOutcome> {
	const key = await ensureChatKey();
	if (!key) return { status: 'retry', error: 'Chat is locked.' };
	const targetId = typeof item.payload?.targetId === 'string' ? item.payload.targetId : '';
	const envelopeId = typeof item.payload?.envelopeId === 'string' ? item.payload.envelopeId : item.id;
	const createdAt =
		typeof item.payload?.createdAt === 'number' && Number.isFinite(item.payload.createdAt)
			? item.payload.createdAt
			: item.createdAt;
	const action: ChatPendingAction = item.kind === CHAT_DELETE_OUTBOX_KIND ? 'delete' : 'edit';
	try {
		if (!targetId) throw new ChatOutboxPermanentError('Missing message id.');
		let payload: ChatEditPayload | ChatDeletePayload;
		if (action === 'edit') {
			const text = typeof item.payload?.text === 'string' ? item.payload.text : null;
			if (text === null) throw new ChatOutboxPermanentError('Missing edited text.');
			payload = { v: 1, type: 'edit', targetId, text, createdAt };
		} else {
			payload = { v: 1, type: 'delete', targetId, createdAt };
		}
		const cipher = await encryptString(key, JSON.stringify(payload));
		await api.post('/api/v1/chat/envelopes', {
			id: envelopeId,
			ciphertext: bytesToBase64(cipher),
			blobIds: []
		});
		return { status: 'done' };
	} catch (err) {
		const outcome = classifyChatOutboxError(err);
		if (outcome.status === 'drop') emitChatActionFailed(targetId, action, outcome.error);
		return outcome;
	}
}

let registered = false;

/** Register Chat's outbox handlers once (called from the root layout on the client). */
export function registerChatOutbox(): void {
	if (registered) return;
	registered = true;
	outbox.register(CHAT_OUTBOX_KIND, handleChatOutboxItem);
	outbox.register(CHAT_EDIT_OUTBOX_KIND, handleChatMutationOutboxItem);
	outbox.register(CHAT_DELETE_OUTBOX_KIND, handleChatMutationOutboxItem);
}

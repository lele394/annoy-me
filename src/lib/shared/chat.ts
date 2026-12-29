// Shared Chat helpers: the plaintext payload shapes that are encrypted on devices and the local
// (IndexedDB) message shape. The server never sees any of this — only opaque ciphertext.

import { LIMITS, MESSAGE_KINDS } from './constants.ts';
import type { Message, MessageKind, Role } from './types.ts';

export const CHAT_REACTIONS = ['❤️', '😂', '😮', '😢', '🔥', '👍'] as const;

/** Envelope ids: message ids (crypto.randomUUID()) and reaction envelope ids. */
export const CHAT_ENVELOPE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
/** Server-generated ids for encrypted relay blobs. */
export const CHAT_BLOB_ID_RE = /^chb_[A-Za-z0-9_-]{8,64}$/;

export type ChatMediaKind = 'image' | 'video' | 'voice' | 'sticker';

/** Max characters kept in an embedded reply snippet (the quoted preview carried with a reply). */
export const CHAT_REPLY_PREVIEW_MAX = 240;
/** Placeholder shown in place of a soft-deleted message (rendered italic in the bubble). */
export const CHAT_DELETED_TEXT = 'Message deleted';

/** Reference to a sent Home/History item (note, photo/video, drawing or voice message). */
export interface ChatSentRef {
	/** Server message sequence (`messages.seq`) — links back to `/?m=<seq>`. */
	seq: number;
	kind: MessageKind;
}

/**
 * Snapshot of the message being replied to (stored locally + encrypted inside the reply). The
 * quoted snippet is flattened to one line so bubbles can render it even after the original scrolls
 * out of the local window, without a lookup. Replies created from a Home/History card
 * ("Answer in chat") also carry `sent` so the quote can show the right item label/icon and open
 * the original via `/?m=<seq>`.
 */
export interface ChatReplyRef {
	id: string;
	sender: Role;
	preview: string;
	mediaKind: ChatMediaKind | null;
	sent?: ChatSentRef;
}

function clipReplyPreview(text: string): string {
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > CHAT_REPLY_PREVIEW_MAX
		? `${flat.slice(0, CHAT_REPLY_PREVIEW_MAX - 1).trimEnd()}…`
		: flat;
}

/** Build the embedded reply snapshot from a message-like source (client side). */
export function buildChatReplyRef(source: {
	id: string;
	sender: Role;
	text: string;
	mediaKind: ChatMediaKind | null;
}): ChatReplyRef {
	return {
		id: source.id,
		sender: source.sender,
		preview: clipReplyPreview(source.text),
		mediaKind: source.mediaKind
	};
}

/**
 * Build a reply snapshot that links an "Answer in chat" message to a sent Home/History item.
 * `mediaKind` stays compatible with older Chat clients (they show Photo/Video/Voice fallback);
 * drawings use a text preview ("Drawing" or their caption) because older clients only know the
 * chat media kinds.
 */
export function buildSentChatReplyRef(
	message: Pick<Message, 'clientId' | 'seq' | 'sender' | 'kind' | 'body' | 'media'>
): ChatReplyRef {
	const kind = message.kind;
	const isVideo =
		kind === 'picture' && (message.media?.mime ?? '').toLowerCase().startsWith('video/');
	const mediaKind: ChatMediaKind | null =
		kind === 'picture' ? (isVideo ? 'video' : 'image') : kind === 'voice' ? 'voice' : null;
	const fallback = chatReplyFallback(mediaKind, kind);
	const preview = clipReplyPreview((message.body ?? '').trim() || (mediaKind === null ? fallback : ''));
	return {
		id: message.clientId,
		sender: message.sender,
		preview,
		mediaKind,
		sent: { seq: message.seq, kind }
	};
}

/** Display fallback for a quoted reply that has no text snippet (media-only messages). */
export function chatReplyFallback(
	mediaKind: ChatMediaKind | null,
	sentKind: MessageKind | null = null
): string {
	if (sentKind === 'silent') return 'Quiet note';
	if (sentKind === 'notify') return 'Note';
	if (sentKind === 'drawing') return 'Drawing';
	if (sentKind === 'voice') return 'Voice message';
	if (sentKind === 'picture') return mediaKind === 'video' ? 'Video' : 'Photo';
	if (mediaKind === 'image') return 'Photo';
	if (mediaKind === 'video') return 'Video';
	if (mediaKind === 'voice') return 'Voice message';
	if (mediaKind === 'sticker') return 'Sticker';
	return 'Message';
}

/** Media info kept in the local plaintext message (blobs live in IndexedDB under `<id>:full|thumb`). */
export interface ChatLocalMedia {
	kind: ChatMediaKind;
	mime: string;
	width: number;
	height: number;
	durationMs: number | null;
	/** Poster MIME for videos (the `:thumb` local blob); null when there is no poster. */
	posterMime: string | null;
}

/**
 * Status of an own message on the device that sent it:
 *  - 'sending' → being prepared/encrypted/uploaded right now (shown as a dash);
 *  - 'queued'  → saved on this device, waiting for a connection (shown as a clock; sent in order);
 *  - 'sent'    → relay accepted the envelope (grey dot; "received" by the relay);
 *  - 'read'    → the other person opened Chat and sent an encrypted read receipt (sender-coloured dot);
 *  - 'failed'  → the relay permanently rejected it (shown as a warning; can be deleted).
 */
export type ChatMessageStatus = 'sending' | 'queued' | 'sent' | 'read' | 'failed';

/** Human-readable status for the bubble footer / accessibility label. */
export function chatStatusLabel(status: ChatMessageStatus): string {
	switch (status) {
		case 'sending':
			return 'Sending';
		case 'queued':
			return 'Queued — sends when online';
		case 'failed':
			return 'Not sent';
		case 'sent':
			return 'Received';
		case 'read':
			return 'Read';
	}
}

/**
 * Status of a rendered entry: a single message keeps its own status; an album is only "read" when
 * every item is read, otherwise it surfaces the most urgent non-final item status.
 */
export function chatEntryStatus(statuses: readonly ChatMessageStatus[], album: boolean): ChatMessageStatus {
	if (statuses.length === 0) return 'sent';
	if (!album) return statuses[0];
	for (const urgent of ['sending', 'queued', 'failed'] as const) {
		if (statuses.includes(urgent)) return urgent;
	}
	return statuses.every((status) => status === 'read') ? 'read' : 'sent';
}

/** True while an own message has not been accepted by the relay yet. */
export function chatMessageIsPending(status: ChatMessageStatus | undefined): boolean {
	const value = status ?? 'sent';
	return value === 'sending' || value === 'queued';
}

/** Queued offline mutation on one message (edit/delete), shown in that bubble's footer. */
export type ChatPendingAction = 'edit' | 'delete';

/** Footer label for a queued mutation, e.g. "offline - edit queued" / "offline - delete queued". */
export function chatPendingActionLabel(action: ChatPendingAction): string {
	return `offline - ${action} queued`;
}

/** One decrypted chat message stored on this device. */
export interface ChatLocalMessage {
	id: string;
	createdAt: number;
	sender: Role;
	text: string;
	media: ChatLocalMedia | null;
	/** One reaction per person: emoji or null. */
	reactions: Record<Role, string | null>;
	/** Own messages only: sending → sent → read. Older/hand-made records default to 'sent'. */
	status?: ChatMessageStatus;
	/** Incoming messages only: this device already sent a read receipt for it. */
	readReceiptSent?: boolean;
	/** Snapshot of the message this one replies to (absent on non-replies / older records). */
	replyTo?: ChatReplyRef | null;
	/** Shared by the image/video messages of one multi-attachment send (absent for single messages). */
	albumId?: string;
	/**
	 * Sender-only soft delete: when set, the text/media/reactions are stripped and the bubble renders
	 * the italic "Message deleted" placeholder. Kept as a tombstone so both devices converge.
	 */
	deletedAt?: number;
	/** Sender-only edit metadata: when the text/caption was last changed (absent if never edited). */
	editedAt?: number;
	/** Envelope id of the accepted edit — deterministic tie-breaker for equal `editedAt` values. */
	editId?: string;
}

/** Encrypted edit/delete commands relayed to the other devices (sender-only mutations). */
export interface ChatEditPayload {
	v: 1;
	type: 'edit';
	targetId: string;
	text: string;
	createdAt: number;
}

export interface ChatDeletePayload {
	v: 1;
	type: 'delete';
	targetId: string;
	createdAt: number;
}

export type ChatMessageMutation = ChatEditPayload | ChatDeletePayload;

/**
 * Ephemeral typing signal, encrypted with the Chat key and sent over the live typing endpoint
 * (never stored as an envelope). The receiver shows "typing…" and hides it after 1 s without a
 * newer signal.
 */
export interface ChatTypingPayload {
	v: 1;
	type: 'typing';
	createdAt: number;
}

export function buildChatTypingPayload(now = Date.now()): ChatTypingPayload {
	return { v: 1, type: 'typing', createdAt: now };
}

export function parseChatTypingPayload(raw: unknown): ChatTypingPayload | null {
	if (!isRecord(raw) || raw.v !== 1 || raw.type !== 'typing') return null;
	const createdAt = finiteNumber(raw.createdAt);
	if (createdAt === null || createdAt <= 0) return null;
	return { v: 1, type: 'typing', createdAt };
}

/** Media descriptor encrypted inside a message payload (uses server relay blob ids). */
export interface ChatWireMedia {
	kind: ChatMediaKind;
	mime: string;
	width: number;
	height: number;
	durationMs: number | null;
	fullBlobId: string;
	/** Encrypted poster for videos; null for images/voice. */
	thumbBlobId: string | null;
}

export type ChatWirePayload =
	| {
			v: 1;
			type: 'message';
			id: string;
			createdAt: number;
			text: string;
			media: ChatWireMedia | null;
			/** Optional quoted-message snapshot (absent/null for messages that aren't replies). */
			replyTo?: ChatReplyRef;
			/** Optional batch id grouping image/video messages sent together on one device. */
			albumId?: string;
	  }
	| {
			v: 1;
			type: 'reaction';
			targetId: string;
			/** Emoji, or null to remove this person's reaction. */
			emoji: string | null;
			createdAt: number;
	  }
	| ChatEditPayload
	| ChatDeletePayload
	| {
			v: 1;
			/** Encrypted read receipt: the sender's device displayed these messages from the other person. */
			type: 'receipt';
			targetIds: string[];
			createdAt: number;
	  };

const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VIDEO_MIMES = new Set(['video/mp4', 'video/quicktime', 'video/webm']);
const AUDIO_MIMES = new Set(['audio/webm', 'audio/mp4', 'audio/ogg']);
/** Stickers sent in Chat are static WebP images (the sender's library stays private to them). */
const STICKER_MIMES = new Set(['image/webp']);

export function chatLocalBlobKeys(id: string): { full: string; thumb: string } {
	return { full: `${id}:full`, thumb: `${id}:thumb` };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function nonNegativeInt(value: unknown): number {
	const n = finiteNumber(value);
	return n !== null && n >= 0 ? Math.round(n) : 0;
}

function parseWireMedia(raw: unknown): ChatWireMedia | null | undefined {
	if (raw === null || raw === undefined) return null;
	if (!isRecord(raw)) return undefined;
	const kind = raw.kind;
	if (kind !== 'image' && kind !== 'video' && kind !== 'voice' && kind !== 'sticker') return undefined;
	const mime = typeof raw.mime === 'string' ? raw.mime.toLowerCase() : '';
	const allowed =
		kind === 'image'
			? IMAGE_MIMES
			: kind === 'video'
				? VIDEO_MIMES
				: kind === 'sticker'
					? STICKER_MIMES
					: AUDIO_MIMES;
	if (!allowed.has(mime)) return undefined;
	const fullBlobId = raw.fullBlobId;
	if (typeof fullBlobId !== 'string' || !/^chb_[A-Za-z0-9_-]{8,64}$/.test(fullBlobId)) return undefined;
	const thumbRaw = raw.thumbBlobId;
	let thumbBlobId: string | null = null;
	if (kind === 'video') {
		if (typeof thumbRaw !== 'string' || !/^chb_[A-Za-z0-9_-]{8,64}$/.test(thumbRaw)) return undefined;
		thumbBlobId = thumbRaw;
	} else if (thumbRaw !== null && thumbRaw !== undefined) {
		return undefined;
	}
	const dur = finiteNumber(raw.durationMs);
	const durationMs =
		kind === 'voice' && dur !== null && dur > 0 && dur <= LIMITS.maxVoiceDurationMs
			? Math.round(dur)
			: kind === 'video' && dur !== null && dur > 0
				? Math.round(dur)
				: null;
	const width = nonNegativeInt(raw.width);
	const height = nonNegativeInt(raw.height);
	// Sticker bubbles need real dimensions to reserve their aspect ratio (the sender's server
	// normalization always reports them).
	if (kind === 'sticker' && (width <= 0 || height <= 0)) return undefined;
	return {
		kind,
		mime,
		width,
		height,
		durationMs,
		fullBlobId,
		thumbBlobId
	};
}

function parseReplyRef(raw: unknown): ChatReplyRef | null {
	if (!isRecord(raw)) return null;
	if (typeof raw.id !== 'string' || !CHAT_ENVELOPE_ID_RE.test(raw.id)) return null;
	if (raw.sender !== 'owner' && raw.sender !== 'partner') return null;
	if (typeof raw.preview !== 'string') return null;
	const preview = raw.preview.replace(/\s+/g, ' ').trim();
	if (preview.length > CHAT_REPLY_PREVIEW_MAX) return null;
	const mediaRaw = raw.mediaKind;
	if (
		mediaRaw !== null &&
		mediaRaw !== undefined &&
		mediaRaw !== 'image' &&
		mediaRaw !== 'video' &&
		mediaRaw !== 'voice' &&
		mediaRaw !== 'sticker'
	) {
		return null;
	}
	const mediaKind = mediaRaw ?? null;
	// A quote must say something: either a text snippet or a media kind (Photo / Video / Voice / Sticker).
	if (!preview && !mediaKind) return null;
	let sent: ChatSentRef | undefined;
	if (raw.sent !== undefined && raw.sent !== null) {
		if (!isRecord(raw.sent)) return null;
		const seq = finiteNumber(raw.sent.seq);
		if (seq === null || !Number.isInteger(seq) || seq <= 0 || seq > Number.MAX_SAFE_INTEGER) return null;
		const kind = raw.sent.kind;
		if (typeof kind !== 'string' || !(MESSAGE_KINDS as readonly string[]).includes(kind)) return null;
		sent = { seq, kind: kind as MessageKind };
	}
	return { id: raw.id, sender: raw.sender, preview, mediaKind, ...(sent ? { sent } : {}) };
}

/**
 * Validate a decrypted JSON payload from a relayed Chat envelope. Returns a clean object with
 * only known fields, or null when the payload is malformed/unsupported (never throws).
 */
export function parseChatPayload(raw: unknown): ChatWirePayload | null {
	if (!isRecord(raw) || raw.v !== 1) return null;
	const createdAt = finiteNumber(raw.createdAt);
	if (createdAt === null || createdAt <= 0) return null;
	if (raw.type === 'reaction') {
		if (typeof raw.targetId !== 'string' || !CHAT_ENVELOPE_ID_RE.test(raw.targetId)) return null;
		const emoji = raw.emoji;
		if (emoji !== null && (typeof emoji !== 'string' || !(CHAT_REACTIONS as readonly string[]).includes(emoji))) {
			return null;
		}
		return { v: 1, type: 'reaction', targetId: raw.targetId, emoji, createdAt };
	}
	if (raw.type === 'receipt') {
		if (!Array.isArray(raw.targetIds) || raw.targetIds.length < 1 || raw.targetIds.length > 200) return null;
		const targetIds: string[] = [];
		for (const id of raw.targetIds) {
			if (typeof id !== 'string' || !CHAT_ENVELOPE_ID_RE.test(id)) return null;
			if (!targetIds.includes(id)) targetIds.push(id);
		}
		return { v: 1, type: 'receipt', targetIds, createdAt };
	}
	if (raw.type === 'edit' || raw.type === 'delete') {
		if (typeof raw.targetId !== 'string' || !CHAT_ENVELOPE_ID_RE.test(raw.targetId)) return null;
		if (raw.type === 'delete') return { v: 1, type: 'delete', targetId: raw.targetId, createdAt };
		if (typeof raw.text !== 'string' || raw.text.length > LIMITS.chatMaxTextLength) return null;
		// Empty text is allowed here only so a caption can be cleared from a media message; the
		// target-aware apply helper rejects it for text-only messages.
		return { v: 1, type: 'edit', targetId: raw.targetId, text: raw.text, createdAt };
	}
	if (raw.type === 'message') {
		if (typeof raw.id !== 'string' || !CHAT_ENVELOPE_ID_RE.test(raw.id)) return null;
		if (typeof raw.text !== 'string' || raw.text.length > LIMITS.chatMaxTextLength) return null;
		const media = parseWireMedia(raw.media);
		if (media === undefined) return null;
		if (!raw.text.trim() && !media) return null;
		let replyTo: ChatReplyRef | undefined;
		if (raw.replyTo !== undefined && raw.replyTo !== null) {
			const reply = parseReplyRef(raw.replyTo);
			if (!reply || reply.id === raw.id) return null;
			replyTo = reply;
		}
		let albumId: string | undefined;
		if (raw.albumId !== undefined && raw.albumId !== null) {
			if (typeof raw.albumId !== 'string' || !CHAT_ENVELOPE_ID_RE.test(raw.albumId)) return null;
			// Album batches only group photos/videos; never text-only or voice messages.
			if (!media || (media.kind !== 'image' && media.kind !== 'video')) return null;
			albumId = raw.albumId;
		}
		return {
			v: 1,
			type: 'message',
			id: raw.id,
			createdAt,
			text: raw.text,
			media,
			...(replyTo ? { replyTo } : {}),
			...(albumId ? { albumId } : {})
		};
	}
	return null;
}

export interface ChatMutationResult {
	message: ChatLocalMessage;
	/** True when the stored message changed (the caller should persist it + clean up removed media). */
	changed: boolean;
}

/**
 * Apply one encrypted edit/delete command to a local message (pure; IDB persistence/rendering are
 * the caller's job). Both the editing device and every other device run this same function so they
 * converge regardless of envelope arrival order:
 *  - delete is terminal: it strips text, media, reactions, reply quote and album info and sets
 *    `deletedAt`; once deleted a message can never be edited or revived;
 *  - edits use last-write-wins on `createdAt`, with the envelope id (`mutationId`) as a stable
 *    tie-breaker for equal timestamps;
 *  - an empty edit is ignored for text-only messages, but allowed to clear a media caption.
 */
export function applyChatMutation(
	message: ChatLocalMessage,
	mutation: ChatMessageMutation,
	mutationId = ''
): ChatMutationResult {
	if (mutation.targetId !== message.id) return { message, changed: false };
	const at = Math.round(mutation.createdAt);
	if (mutation.type === 'delete') {
		if (message.deletedAt !== undefined && message.deletedAt >= at) return { message, changed: false };
		const next: ChatLocalMessage = {
			...message,
			text: '',
			media: null,
			reactions: { owner: null, partner: null },
			replyTo: null,
			deletedAt: at
		};
		delete next.albumId;
		delete next.editedAt;
		delete next.editId;
		return { message: next, changed: true };
	}
	if (message.deletedAt !== undefined) return { message, changed: false };
	if (typeof mutation.text !== 'string' || mutation.text.length > LIMITS.chatMaxTextLength) {
		return { message, changed: false };
	}
	if (!message.media && !mutation.text.trim()) return { message, changed: false };
	const previousAt = message.editedAt ?? 0;
	const previousId = message.editId ?? '';
	if (at < previousAt || (at === previousAt && mutationId <= previousId)) {
		return { message, changed: false };
	}
	return {
		message: { ...message, text: mutation.text, editedAt: at, editId: mutationId || undefined },
		changed: true
	};
}

/** Local media metadata from a validated wire descriptor (blob ids are not stored locally). */
export function chatLocalMediaFromWire(media: ChatWireMedia): ChatLocalMedia {
	return {
		kind: media.kind,
		mime: media.mime,
		width: media.width,
		height: media.height,
		durationMs: media.durationMs,
		posterMime: media.kind === 'video' ? 'image/jpeg' : null
	};
}

/** IndexedDB key (database `annoy-me-notify`) holding the 32-byte chat notification key, base64. */
export const CHAT_NOTIFY_KV_KEY = 'chatNotifyKey';
/** Notification tag used for every Chat push so new lines replace the previous notification. */
export const CHAT_NOTIFY_TAG = 'chat';

function clipLine(text: string, max: number): string {
	const flat = text.replace(/\s+/g, ' ').trim();
	return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/**
 * One notification line for a chat message (encrypted before it leaves the device; the service
 * worker decrypts it locally). Flattened to a single line so each message adds one line.
 */
export function buildChatNotifyLine(text: string, mediaKind: ChatMediaKind | null): string {
	const caption = clipLine(text, 90);
	if (mediaKind === 'image') return `📷 Photo${caption ? ` — ${caption}` : ''}`;
	if (mediaKind === 'video') return `🎥 Video${caption ? ` — ${caption}` : ''}`;
	if (mediaKind === 'voice') return `🎤 Voice message${caption ? ` — ${caption}` : ''}`;
	if (mediaKind === 'sticker') return '🧩 Sticker';
	return caption || 'New message';
}

/**
 * Append new chat notification lines to the body of an existing notification, keeping the newest
 * `maxLines`. When the previous notification is gone (dismissed/deleted), `existingBody` is empty
 * and the result starts fresh with the new line(s).
 */
export function mergeChatNotificationBody(
	existingBody: string | null | undefined,
	newLines: readonly string[],
	maxLines = LIMITS.chatNotifyLinesMax
): string {
	const previous = (existingBody ?? '')
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	const incoming = newLines
		.map((line) => line.replace(/\s+/g, ' ').trim())
		.filter(Boolean);
	const combined = [...previous, ...incoming];
	const cap = Math.max(1, Math.floor(maxLines));
	return combined.slice(-cap).join('\n');
}

/** Base MIME without codec parameters (e.g. `audio/mp4;codecs=…` → `audio/mp4`). */
export function baseMime(mime: string | null | undefined): string {
	return (mime ?? '').split(';')[0].trim().toLowerCase();
}

/** Normalise a recorded voice MIME to one of the allowed Chat audio types. */
export function normalizeChatAudioMime(mime: string | null | undefined): string {
	const base = baseMime(mime);
	if (base === 'audio/mp4' || base === 'audio/m4a' || base === 'audio/x-m4a') return 'audio/mp4';
	if (base === 'audio/ogg') return 'audio/ogg';
	return base === 'audio/webm' ? 'audio/webm' : 'audio/webm';
}

import { sendNotification, setVapidDetails } from 'web-push';
import type { DatabaseSync } from 'node:sqlite';
import { config } from '../config';
import { db, tx } from '../db';
import { newId } from '../ids';
import { ApiError } from '../http';
import { logger } from '../logger';
import { LIMITS, USER_IDS } from '#lib/shared/constants.ts';
import { CHAT_NOTIFY_TAG } from '#lib/shared/chat.ts';
import { isVideoMime } from '#lib/shared/media.ts';
import { isAllowedPushEndpoint } from '#lib/shared/push-endpoints.ts';
import type { MessageKind, Platform } from '#lib/shared/types.ts';
import type { AuthContext } from './auth';
import { isChatPresenceActive } from './chat-presence';

export type PushErrorCode =
	| 'gone'
	| 'rate_limited'
	| 'server_error'
	| 'timeout'
	| 'network_error'
	| 'unauthorized'
	| 'bad_request';

export interface PushHint {
	v: 1;
	type: 'message' | 'test' | 'location_request' | 'spicy' | 'chat' | 'game';
	seq?: number;
	kind?: MessageKind;
	title?: string;
	body?: string;
	/** Chat only: encrypted notification preview lines (the server can never read them). */
	previews?: string[];
	tag?: string;
	url?: string;
}

/** Content-free doorbell for new Spicy content (the server never sees the ciphertext plaintext). */
export const SPICY_PUSH_BODY = 'Something spicy happened 🔥';

let vapidConfigured = false;

function ensureVapid(): void {
	if (vapidConfigured) return;
	if (!config.pushEnabled || !config.vapidPublicKey || !config.vapidPrivateKey) {
		throw new Error('Push is not configured');
	}
	setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
	vapidConfigured = true;
}

function clip(text: string, max = 180): string {
	return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
}

/** Build the doorbell payload for a message. `silent` never reaches this function. */
export function buildMessageHint(
	message: {
		seq: number;
		kind: MessageKind;
		body: string | null;
		preview: boolean;
		/** Media MIME type when known, so `picture` messages can say "video" vs "picture". */
		mediaMime?: string | null;
	},
	senderName: string
): PushHint {
	const preview = message.preview && Boolean(message.body);
	let body: string;
	if (message.kind === 'notify') {
		body = preview && message.body ? clip(message.body) : 'Sent you something 🙃';
	} else if (message.kind === 'picture') {
		const fallback = isVideoMime(message.mediaMime)
			? '🎥 Sent you a video'
			: '📷 Sent you a picture';
		body = preview && message.body ? clip(message.body) : fallback;
	} else if (message.kind === 'drawing') {
		body = preview && message.body ? clip(message.body) : '✏️ Sent you a drawing';
	} else if (message.kind === 'voice') {
		body = preview && message.body ? clip(message.body) : '🎤 Sent you a voice message';
	} else {
		body = 'Sent you something 🙃';
	}
	return {
		v: 1,
		type: 'message',
		seq: message.seq,
		kind: message.kind,
		title: senderName,
		body,
		tag: `msg-${message.seq}`,
		url: `/?m=${message.seq}`
	};
}

/** "Something spicy happened 🔥" — hints that the other person added a Spicy photo or note. */
export function buildSpicyHint(senderName: string): PushHint {
	return {
		v: 1,
		type: 'spicy',
		title: senderName || 'Spicy',
		body: SPICY_PUSH_BODY,
		tag: 'spicy',
		url: '/spicy'
	};
}

/** Chat push: partner name + encrypted preview line(s); same tag so notifications replace/append. */
export function buildChatHint(senderName: string, previews: string[]): PushHint {
	return {
		v: 1,
		type: 'chat',
		title: senderName || 'Chat',
		previews: [...previews],
		tag: CHAT_NOTIFY_TAG,
		url: '/chat'
	};
}

export function testHint(): PushHint {
	return { v: 1, type: 'test' };
}

/** New game started: "{sender} has challenged you to a game of {gameTitle}". */
export function buildGameChallengeHint(senderName: string, gameTitle: string): PushHint {
	const name = senderName.trim() || 'Someone';
	return {
		v: 1,
		type: 'game',
		title: senderName.trim() || 'Annoy Me',
		body: `${name} has challenged you to a game of ${gameTitle}`,
		tag: 'game-challenge',
		url: '/'
	};
}

/** Offer to stop the running game and start another: "{sender} has offered to switch game to {gameTitle}". */
export function buildGameVoteHint(senderName: string, gameTitle: string): PushHint {
	const name = senderName.trim() || 'Someone';
	return {
		v: 1,
		type: 'game',
		title: senderName.trim() || 'Annoy Me',
		body: `${name} has offered to switch game to ${gameTitle}`,
		tag: 'game-vote',
		url: '/'
	};
}

/** "Alex has requested a location update" — sent to the other person's devices; their app takes a fresh fix on receipt. */
export function buildLocationRequestHint(requesterName: string): PushHint {
	return {
		v: 1,
		type: 'location_request',
		title: 'Location request',
		body: `${requesterName} has requested a location update`,
		tag: 'location-request',
		url: '/'
	};
}

// ---------------------------------------------------------------------------
// Subscriptions
// ---------------------------------------------------------------------------

export function upsertSubscription(
	auth: AuthContext,
	input: {
		endpoint: string;
		keys: { p256dh: string; auth: string };
		platform?: Platform;
		userAgent: string | null;
	}
): { id: string; reactivated: boolean; previousDisabledReason: string | null } {
	if (!isAllowedPushEndpoint(input.endpoint)) {
		throw new ApiError(
			400,
			'validation_error',
			'That push endpoint is not from a supported Web Push provider.'
		);
	}
	const now = Date.now();
	const existing = db()
		.prepare('SELECT id, disabled_at, disabled_reason FROM push_subscriptions WHERE endpoint = ?')
		.get(input.endpoint) as
		| { id: string; disabled_at: number | null; disabled_reason: string | null }
		| undefined;
	if (!existing) {
		const count = db()
			.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?')
			.get(auth.user.id) as { n: number };
		if (count.n >= LIMITS.maxPushSubscriptionsPerUser) {
			throw new ApiError(
				400,
				'validation_error',
				'Too many push subscriptions for this account. Remove a device first.'
			);
		}
	}
	const id = existing?.id ?? newId('ps', 12);
	db()
		.prepare(
			`INSERT INTO push_subscriptions
			   (id, device_id, user_id, endpoint, p256dh, auth, user_agent, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(endpoint) DO UPDATE SET
			   device_id = excluded.device_id,
			   user_id = excluded.user_id,
			   p256dh = excluded.p256dh,
			   auth = excluded.auth,
			   user_agent = excluded.user_agent,
			   updated_at = excluded.updated_at,
			   failure_count = 0,
			   disabled_at = NULL,
			   disabled_reason = NULL`
		)
		.run(
			id,
			auth.device.id,
			auth.user.id,
			input.endpoint,
			input.keys.p256dh,
			input.keys.auth,
			input.userAgent?.slice(0, 300) ?? null,
			now,
			now
		);
	if (input.platform && input.platform !== auth.device.platform) {
		db().prepare('UPDATE devices SET platform = ? WHERE id = ?').run(input.platform, auth.device.id);
	}
	// Tell the client when this endpoint had been disabled server-side (e.g. the push service
	// returned 410 Gone): the browser may still hand out that dead endpoint, so the client asks
	// the browser for a brand-new subscription instead of re-registering the same dead one.
	const previousDisabledReason = existing?.disabled_at != null ? existing.disabled_reason : null;
	return { id, reactivated: previousDisabledReason !== null, previousDisabledReason };
}

export function removeSubscription(auth: AuthContext, endpoint: string): void {
	db().prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(
		endpoint,
		auth.user.id
	);
}

interface SubscriptionRow {
	id: string;
	device_id: string;
	user_id: string;
	endpoint: string;
	p256dh: string;
	auth: string;
	failure_count: number;
	disabled_at: number | null;
}

/**
 * Called inside the message-creation transaction. Enqueues one job per subscription of the
 * recipient (the other person): partner → owner's devices, owner → partner's devices.
 */
export function enqueuePushJobs(
	database: DatabaseSync,
	message: {
		seq: number;
		kind: MessageKind;
		body: string | null;
		preview: boolean;
		senderId: string;
	},
	now: number
): void {
	if (message.kind === 'silent' || !config.pushEnabled) return;
	const recipientId = message.senderId === USER_IDS.owner ? USER_IDS.partner : USER_IDS.owner;
	const subs = database
		.prepare(
			`SELECT id FROM push_subscriptions
			 WHERE user_id = ? AND disabled_at IS NULL`
		)
		.all(recipientId) as Array<{ id: string }>;
	const insert = database.prepare(
		`INSERT OR IGNORE INTO push_jobs (message_seq, subscription_id, provider, status, attempts, next_attempt_at, created_at)
		 VALUES (?, ?, 'webpush', 'pending', 0, ?, ?)`
	);
	for (const sub of subs) insert.run(message.seq, sub.id, now, now);
}

/**
 * Enqueue a content-free Spicy notification for the other person's enabled subscriptions when
 * they add a Spicy picture or note. Skipped when push is disabled or the recipient turned off
 * Spicy notifications in Settings. The stored hint JSON never contains any Spicy content.
 */
export function enqueueSpicyPush(
	database: DatabaseSync,
	message: { senderId: string; senderName: string },
	now: number
): number {
	if (!config.pushEnabled) return 0;
	const recipientId = message.senderId === USER_IDS.owner ? USER_IDS.partner : USER_IDS.owner;
	const prefs = database
		.prepare('SELECT spicy_notifications FROM users WHERE id = ?')
		.get(recipientId) as { spicy_notifications: number } | undefined;
	if (!prefs || prefs.spicy_notifications === 0) return 0;
	const subs = database
		.prepare(
			`SELECT id FROM push_subscriptions
			 WHERE user_id = ? AND disabled_at IS NULL`
		)
		.all(recipientId) as Array<{ id: string }>;
	if (subs.length === 0) return 0;
	const hintJson = JSON.stringify(buildSpicyHint(message.senderName));
	const insert = database.prepare(
		`INSERT INTO push_jobs
		   (message_seq, subscription_id, provider, status, attempts, next_attempt_at, created_at, hint_json)
		 VALUES (NULL, ?, 'webpush', 'pending', 0, ?, ?, ?)`
	);
	for (const sub of subs) insert.run(sub.id, now, now, hintJson);
	return subs.length;
}

/**
 * Enqueue a Chat notification for the other person's enabled subscriptions, unless they have the
 * Chat tab open and visible right now (ephemeral presence; expired/missed pings count as away).
 * The preview line(s) are already encrypted on the sending device; the server only relays them.
 */
export function enqueueChatPush(
	database: DatabaseSync,
	message: { senderId: string; senderName: string; previews: string[] },
	now = Date.now()
): number {
	if (!config.pushEnabled || message.previews.length === 0) return 0;
	const recipientId = message.senderId === USER_IDS.owner ? USER_IDS.partner : USER_IDS.owner;
	if (isChatPresenceActive(recipientId, now)) return 0;
	const subs = database
		.prepare(
			`SELECT id FROM push_subscriptions
			 WHERE user_id = ? AND disabled_at IS NULL`
		)
		.all(recipientId) as Array<{ id: string }>;
	if (subs.length === 0) return 0;
	const hintJson = JSON.stringify(buildChatHint(message.senderName, message.previews));
	const insert = database.prepare(
		`INSERT INTO push_jobs
		   (message_seq, subscription_id, provider, status, attempts, next_attempt_at, created_at, hint_json)
		 VALUES (NULL, ?, 'webpush', 'pending', 0, ?, ?, ?)`
	);
	for (const sub of subs) insert.run(sub.id, now, now, hintJson);
	return subs.length;
}

/**
 * Enqueue a game notification for the other person's enabled subscriptions (transactional with the
 * game/vote change): `challenge` when a new game starts, `vote` when someone offers to switch.
 */
export function enqueueGamePush(
	database: DatabaseSync,
	message: {
		senderId: string;
		senderName: string;
		action: 'challenge' | 'vote';
		gameTitle: string;
	},
	now = Date.now()
): number {
	if (!config.pushEnabled) return 0;
	const recipientId = message.senderId === USER_IDS.owner ? USER_IDS.partner : USER_IDS.owner;
	const subs = database
		.prepare('SELECT id FROM push_subscriptions WHERE user_id = ? AND disabled_at IS NULL')
		.all(recipientId) as Array<{ id: string }>;
	if (subs.length === 0) return 0;
	const hint =
		message.action === 'challenge'
			? buildGameChallengeHint(message.senderName, message.gameTitle)
			: buildGameVoteHint(message.senderName, message.gameTitle);
	const hintJson = JSON.stringify(hint);
	const insert = database.prepare(
		`INSERT INTO push_jobs
		   (message_seq, subscription_id, provider, status, attempts, next_attempt_at, created_at, hint_json)
		 VALUES (NULL, ?, 'webpush', 'pending', 0, ?, ?, ?)`
	);
	for (const sub of subs) insert.run(sub.id, now, now, hintJson);
	return subs.length;
}

/**
 * Cancel still-pending Chat push jobs for a user (called when their Chat tab becomes active — they
 * are looking at the conversation, so a queued notification is no longer useful). Already-sent
 * notifications are left alone (opening Chat dismisses the Chat notification on the device).
 */
export function cancelPendingChatPushesForUser(userId: string): number {
	const database = db();
	const rows = database
		.prepare(
			`SELECT j.id, j.hint_json
			 FROM push_jobs j JOIN push_subscriptions s ON s.id = j.subscription_id
			 WHERE s.user_id = ? AND j.status = 'pending' AND j.hint_json IS NOT NULL`
		)
		.all(userId) as Array<{ id: number; hint_json: string }>;
	let cancelled = 0;
	for (const row of rows) {
		let type: string | undefined;
		try {
			type = (JSON.parse(row.hint_json) as { type?: string }).type;
		} catch {
			type = undefined;
		}
		if (type !== 'chat') continue;
		const result = database
			.prepare("UPDATE push_jobs SET status = 'cancelled', last_error = 'chat_active' WHERE id = ? AND status = 'pending'")
			.run(row.id);
		cancelled += Number(result.changes);
	}
	return cancelled;
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

class PushSendError extends Error {
	constructor(
		public code: PushErrorCode,
		message: string
	) {
		super(message);
	}
}

function classifyError(err: unknown): PushErrorCode {
	const anyErr = err as { statusCode?: number; code?: string; message?: string };
	const status = anyErr?.statusCode;
	if (status === 404 || status === 410) return 'gone';
	if (status === 429) return 'rate_limited';
	if (status === 401 || status === 403) return 'unauthorized';
	if (typeof status === 'number' && status >= 500) return 'server_error';
	if (typeof status === 'number' && status >= 400) return 'bad_request';
	const code = String(anyErr?.code ?? '').toUpperCase();
	if (code.includes('TIMEOUT') || /timed? ?out/i.test(anyErr?.message ?? '')) return 'timeout';
	return 'network_error';
}

/**
 * How long the push service keeps an undelivered notification (seconds). 24 hours: if the phone is
 * offline for a while (overnight, no signal) the notification is still delivered when it comes
 * back (was 1 hour, originally 10 minutes). Chat pushes are coalesced by their Topic header.
 */
export const PUSH_TTL_SECONDS = 86_400;
/**
 * Web Push `Topic` for Chat doorbells: the push service replaces an older queued Chat
 * notification with the newest one instead of delivering a stale backlog one by one.
 */
export const CHAT_PUSH_TOPIC = 'chat';
/** Declarative Web Push magic version (Safari 18.4+ / iOS 18.4+). */
export const DECLARATIVE_WEB_PUSH_VERSION = 8030;

export interface DeclarativePushNotification {
	title: string;
	body: string;
	navigate: string;
	tag: string;
	data: Record<string, unknown>;
	mutable?: boolean;
}

/** Resolve a hint path against the public origin; never emits a cross-origin navigate URL. */
export function absolutePushUrl(origin: string, path: string | undefined, fallback = '/'): string {
	try {
		const base = new URL(origin);
		const target = new URL(path || fallback, base.origin + '/');
		return target.origin === base.origin ? target.href : new URL(fallback, base.origin).href;
	} catch {
		return path || fallback;
	}
}

/**
 * Declarative Web Push notification for the same hint. Safari 18.4+ / iOS 18.4+ displays an
 * immutable declarative message natively without starting the service worker (and without the
 * silent-push penalty); Chat pushes are `mutable` so the service worker can decrypt the preview
 * line and show it as a replacement, with the generic body as a fallback if the worker can't run.
 */
export function buildDeclarativeNotification(hint: PushHint, origin: string): DeclarativePushNotification {
	const type = hint.type ?? 'message';
	const seq =
		typeof hint.seq === 'number' && Number.isInteger(hint.seq) && hint.seq > 0 ? hint.seq : undefined;
	if (type === 'chat') {
		const url = hint.url || '/chat';
		const title = hint.title || 'Chat';
		const tag = hint.tag || CHAT_NOTIFY_TAG;
		return {
			title,
			body: 'New message',
			navigate: absolutePushUrl(origin, url, '/chat'),
			tag,
			data: { ...hint, type: 'chat', title, url, tag },
			mutable: true
		};
	}
	if (type === 'spicy') {
		const url = hint.url || '/spicy';
		return {
			title: hint.title || 'Spicy',
			body: hint.body || SPICY_PUSH_BODY,
			navigate: absolutePushUrl(origin, url, '/spicy'),
			tag: hint.tag || 'spicy',
			data: { url, kind: 'spicy' }
		};
	}
	if (type === 'location_request') {
		const url = hint.url || '/';
		return {
			title: hint.title || 'Location request',
			body: hint.body || 'has requested a location update',
			navigate: absolutePushUrl(origin, url, '/'),
			tag: hint.tag || 'location-request',
			data: { url, kind: 'location_request' }
		};
	}
	if (type === 'test') {
		return {
			title: 'Annoy Me',
			body: 'Test notification — it works! 🔔',
			navigate: absolutePushUrl(origin, '/', '/'),
			tag: hint.tag || 'annoy',
			data: { url: '/', kind: 'message' }
		};
	}
	if (type === 'game') {
		const url = hint.url || '/';
		return {
			title: hint.title || 'Annoy Me',
			body: hint.body || 'Game update',
			navigate: absolutePushUrl(origin, url, '/'),
			tag: hint.tag || 'game',
			data: { url, kind: 'game' }
		};
	}
	const url = hint.url || (seq ? `/?m=${seq}` : '/');
	return {
		title: hint.title || 'Annoy Me',
		body: hint.body || 'Sent you something',
		navigate: absolutePushUrl(origin, url, '/'),
		tag: hint.tag || (seq ? `msg-${seq}` : 'annoy'),
		data: { url, ...(seq ? { seq } : {}), kind: 'message' }
	};
}

/**
 * Complete Web Push payload: the legacy hint fields at the top level (Chrome/Firefox/older Safari
 * keep using `hint.type` exactly as before) plus the Declarative Web Push envelope Safari 18.4+
 * recognises (`web_push: 8030` + `notification`). Unknown top-level keys are ignored by the
 * declarative parser, so one payload works on every browser.
 */
export function buildPushPayload(hint: PushHint, origin: string): Record<string, unknown> {
	const notification = buildDeclarativeNotification(hint, origin);
	return {
		...hint,
		web_push: DECLARATIVE_WEB_PUSH_VERSION,
		...(notification.mutable ? { mutable: true } : {}),
		notification
	};
}

async function sendWebPush(sub: SubscriptionRow, hint: PushHint): Promise<void> {
	// Defence in depth: even if a legacy/tampered row contains a foreign URL, never make an
	// outbound request to anything but a known Web Push provider (SSRF guard).
	if (!isAllowedPushEndpoint(sub.endpoint)) {
		throw new PushSendError('bad_request', 'Push endpoint host is not allowed.');
	}
	ensureVapid();
	try {
		await sendNotification(
			{ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
			JSON.stringify(buildPushPayload(hint, config.origin)),
			{
				TTL: PUSH_TTL_SECONDS,
				urgency: 'high',
				timeout: 10_000,
				contentEncoding: 'aes128gcm',
				...(hint.type === 'chat' ? { topic: CHAT_PUSH_TOPIC } : {})
			}
		);
	} catch (err) {
		throw new PushSendError(classifyError(err), (err as Error).message || 'push failed');
	}
}

/**
 * Backoff for transient push-service failures (5xx / timeout / network / 429). The last delay
 * repeats while the job is still inside the 24 h push TTL window, so a push-service outage or a
 * flaky server uplink no longer drops the notification after ~12 minutes.
 */
const BACKOFF_MS = [30_000, 120_000, 600_000, 1_800_000, 3_600_000, 6 * 60 * 60 * 1000];
/** Stop retrying transient failures once the push service itself would have expired the hint. */
const JOB_RETRY_WINDOW_MS = PUSH_TTL_SECONDS * 1000;
const MAX_FAILURES_BEFORE_DISABLE = 10;

interface DueJobRow {
	job_id: number;
	message_seq: number | null;
	subscription_id: string;
	attempts: number;
	created_at: number;
	hint_json: string | null;
	kind: MessageKind | null;
	body: string | null;
	preview: number | null;
	media_mime: string | null;
	sender_name: string | null;
	recipient_user_id: string;
	endpoint: string;
	p256dh: string;
	auth: string;
	failure_count: number;
}

function hintForJob(job: DueJobRow): PushHint {
	if (job.hint_json) {
		try {
			const parsed = JSON.parse(job.hint_json) as PushHint;
			if (parsed && typeof parsed === 'object') return parsed;
		} catch {
			// fall through to a generic hint
		}
		return {
			v: 1,
			type: 'spicy',
			title: job.sender_name || 'Spicy',
			body: SPICY_PUSH_BODY,
			tag: 'spicy',
			url: '/spicy'
		};
	}
	return buildMessageHint(
		{
			seq: job.message_seq ?? 0,
			kind: job.kind ?? 'notify',
			body: job.body,
			preview: job.preview === 1,
			mediaMime: job.media_mime
		},
		job.sender_name ?? 'Annoy Me'
	);
}

const PUSH_JOB_BATCH = 20;
/** Due jobs are sent concurrently (bounded) so one slow/unreachable device never delays others. */
const PUSH_SEND_CONCURRENCY = 4;
/** Coalesce bursts of enqueues into one drain pass a few milliseconds later. */
const PUSH_KICK_DELAY_MS = 15;

/** Process one due push job (send it, or cancel a Chat push if the recipient has Chat open). */
async function processPushJob(job: DueJobRow): Promise<void> {
	const sub: SubscriptionRow = {
		id: job.subscription_id,
		device_id: '',
		user_id: '',
		endpoint: job.endpoint,
		p256dh: job.p256dh,
		auth: job.auth,
		failure_count: job.failure_count,
		disabled_at: null
	};
	const hint = hintForJob(job);
	if (hint.type === 'chat' && isChatPresenceActive(job.recipient_user_id)) {
		// The recipient opened Chat after this job was queued — skip the notification.
		db()
			.prepare("UPDATE push_jobs SET status = 'cancelled', last_error = 'chat_active' WHERE id = ? AND status = 'pending'")
			.run(job.job_id);
		return;
	}
	try {
		await sendWebPush(sub, hint);
		const done = Date.now();
		tx((database) => {
			database
				.prepare(
					"UPDATE push_jobs SET status = 'sent', sent_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?"
				)
				.run(done, job.job_id);
			database
				.prepare(
					'UPDATE push_subscriptions SET last_success_at = ?, failure_count = 0 WHERE id = ?'
				)
				.run(done, job.subscription_id);
		});
	} catch (err) {
		const code = err instanceof PushSendError ? err.code : 'network_error';
		const done = Date.now();
		tx((database) => {
			if (code === 'gone') {
				database
					.prepare(
						"UPDATE push_jobs SET status = 'failed', attempts = attempts + 1, last_error = 'gone' WHERE id = ?"
					)
					.run(job.job_id);
				database
					.prepare(
						"UPDATE push_subscriptions SET disabled_at = ?, disabled_reason = 'gone', failure_count = failure_count + 1, last_failure_at = ? WHERE id = ?"
					)
					.run(done, done, job.subscription_id);
				database
					.prepare(
						"UPDATE push_jobs SET status = 'cancelled', last_error = 'subscription_disabled' WHERE subscription_id = ? AND status = 'pending'"
					)
					.run(job.subscription_id);
				return;
			}
			if (code === 'unauthorized') {
				database
					.prepare(
						"UPDATE push_jobs SET status = 'failed', attempts = attempts + 1, last_error = 'unauthorized' WHERE id = ?"
					)
					.run(job.job_id);
				database
					.prepare(
						'UPDATE push_subscriptions SET failure_count = failure_count + 1, last_failure_at = ? WHERE id = ?'
					)
					.run(done, job.subscription_id);
				return;
			}
			const attempts = job.attempts + 1;
			if (code === 'bad_request') {
				// Malformed subscription/request (e.g. invalid keys): retrying won't help.
				database
					.prepare('UPDATE push_jobs SET status = ?, attempts = ?, last_error = ? WHERE id = ?')
					.run('failed', attempts, code, job.job_id);
				database
					.prepare(
						'UPDATE push_subscriptions SET failure_count = failure_count + 1, last_failure_at = ? WHERE id = ?'
					)
					.run(done, job.subscription_id);
				if (job.failure_count + 1 >= MAX_FAILURES_BEFORE_DISABLE) {
					database
						.prepare(
							"UPDATE push_subscriptions SET disabled_at = ?, disabled_reason = 'too_many_failures' WHERE id = ?"
						)
						.run(done, job.subscription_id);
				}
				return;
			}
			// Transient push-service/network failure (5xx, timeout, network, 429): keep the job
			// pending and retry with exponential backoff, without marking the subscription unhealthy
			// or disabled — a temporary outage must not kill notifications until the app reopens.
			const expired = done >= job.created_at + JOB_RETRY_WINDOW_MS;
			if (!expired) {
				const delay = BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)];
				database
					.prepare(
						"UPDATE push_jobs SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?"
					)
					.run(attempts, done + delay, code, job.job_id);
				return;
			}
			// Still failing after the full 24 h window: give up on this job and count it against
			// the subscription (10 such expired jobs disable it with 'too_many_failures').
			database
				.prepare('UPDATE push_jobs SET status = ?, attempts = ?, last_error = ? WHERE id = ?')
				.run('failed', attempts, code, job.job_id);
			database
				.prepare(
					'UPDATE push_subscriptions SET failure_count = failure_count + 1, last_failure_at = ? WHERE id = ?'
				)
				.run(done, job.subscription_id);
			if (job.failure_count + 1 >= MAX_FAILURES_BEFORE_DISABLE) {
				database
					.prepare(
						"UPDATE push_subscriptions SET disabled_at = ?, disabled_reason = 'too_many_failures' WHERE id = ?"
					)
					.run(done, job.subscription_id);
			}
		});
		logger.warn('push_job_failed', {
			jobId: job.job_id,
			messageSeq: job.message_seq,
			code,
			attempt: job.attempts + 1
		});
	}
}

async function runPushJobsBatch(now: number): Promise<number> {
	if (!config.pushEnabled) return 0;
	const due = db()
		.prepare(
			`SELECT j.id AS job_id, j.message_seq, j.subscription_id, j.attempts, j.created_at, j.hint_json,
			        m.kind, m.body, m.preview, md.mime AS media_mime, u.display_name AS sender_name,
			        s.user_id AS recipient_user_id, s.endpoint, s.p256dh, s.auth, s.failure_count
			 FROM push_jobs j
			 LEFT JOIN messages m ON m.seq = j.message_seq
			 LEFT JOIN media md ON md.id = m.media_id
			 LEFT JOIN users u ON u.id = m.sender_id
			 JOIN push_subscriptions s ON s.id = j.subscription_id
			 WHERE j.status = 'pending' AND j.next_attempt_at <= ?
			 ORDER BY j.id ASC LIMIT ?`
		)
		.all(now, PUSH_JOB_BATCH) as unknown as DueJobRow[];
	if (due.length === 0) return 0;
	const queue = [...due];
	const worker = async (): Promise<void> => {
		for (;;) {
			const job = queue.shift();
			if (!job) return;
			await processPushJob(job);
		}
	};
	await Promise.all(
		Array.from({ length: Math.min(PUSH_SEND_CONCURRENCY, queue.length) }, () => worker())
	);
	return due.length;
}

// Serialize every drain: overlapping ticks/kicks must never select the same pending job twice.
let pushQueue: Promise<void> = Promise.resolve();

/** Drain due push jobs. Safe to call repeatedly (calls are serialized); returns jobs processed. */
export function processPushJobs(now = Date.now()): Promise<number> {
	if (!config.pushEnabled) return Promise.resolve(0);
	const run = pushQueue.then(() => runPushJobsBatch(now));
	pushQueue = run.then(
		() => undefined,
		() => undefined
	);
	return run;
}

/**
 * Drain every currently-due push job (batch after batch, serialized against other drains).
 * Used by the worker timer and by the instant kick after a message/envelope is committed.
 */
export async function drainPushQueue(now = Date.now()): Promise<number> {
	if (!config.pushEnabled) return 0;
	let total = 0;
	for (let round = 0; round < 25; round += 1) {
		const processed = await processPushJobs(now);
		total += processed;
		if (processed < PUSH_JOB_BATCH) break;
	}
	return total;
}

let pushKickEnabled = false;
let pushKickTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Enable immediate push draining. Called by the background worker at startup — unit tests call
 * the services directly and keep jobs pending until they explicitly run `processPushJobs`.
 */
export function enablePushKick(): void {
	pushKickEnabled = true;
}

/** Disable immediate draining and cancel a pending kick (tests / shutdown). */
export function disablePushKick(): void {
	pushKickEnabled = false;
	if (pushKickTimer) {
		clearTimeout(pushKickTimer);
		pushKickTimer = null;
	}
}

/**
 * Wake the push worker right away after a job is committed, instead of waiting for the next
 * safety-net timer tick. Bursts of enqueues coalesce into one drain a few milliseconds later. A
 * no-op until the worker has enabled kicks (and while push is disabled / in unit tests).
 */
export function notifyPushQueued(): void {
	if (!pushKickEnabled || !config.pushEnabled) return;
	if (pushKickTimer) return;
	pushKickTimer = setTimeout(() => {
		pushKickTimer = null;
		void drainPushQueue().catch((err) => {
			logger.error('push_tick_failed', { error: (err as Error).message });
		});
	}, PUSH_KICK_DELAY_MS);
	pushKickTimer.unref?.();
}

function subscriptionToTarget(row: SubscriptionRow) {
	return row;
}

/** Send a hint synchronously to every enabled subscription of a user (no queue). */
async function sendHintToUser(
	userId: string,
	hint: PushHint
): Promise<{ sent: number; failed: number; errors: string[] }> {
	const subs = db()
		.prepare(
			'SELECT id, device_id, user_id, endpoint, p256dh, auth, failure_count, disabled_at FROM push_subscriptions WHERE user_id = ? AND disabled_at IS NULL'
		)
		.all(userId) as unknown as SubscriptionRow[];
	let sent = 0;
	let failed = 0;
	const errors: string[] = [];
	for (const sub of subs) {
		try {
			await sendWebPush(subscriptionToTarget(sub), hint);
			sent += 1;
			db()
				.prepare('UPDATE push_subscriptions SET last_success_at = ?, failure_count = 0 WHERE id = ?')
				.run(Date.now(), sub.id);
		} catch (err) {
			failed += 1;
			const code = err instanceof PushSendError ? err.code : 'network_error';
			errors.push(code);
			const now = Date.now();
			if (code === 'gone') {
				db()
					.prepare(
						"UPDATE push_subscriptions SET disabled_at = ?, disabled_reason = 'gone', failure_count = failure_count + 1, last_failure_at = ? WHERE id = ?"
					)
					.run(now, now, sub.id);
			} else if (code !== 'unauthorized') {
				db()
					.prepare(
						'UPDATE push_subscriptions SET failure_count = failure_count + 1, last_failure_at = ? WHERE id = ?'
					)
					.run(now, sub.id);
			}
		}
	}
	return { sent, failed, errors };
}

/** Send a test notification synchronously to every enabled subscription of the caller. */
export async function sendTestNotification(userId: string): Promise<{
	sent: number;
	failed: number;
	errors: string[];
}> {
	if (!config.pushEnabled) {
		throw new ApiError(400, 'push_disabled', 'Push notifications are not configured on the server.');
	}
	return sendHintToUser(userId, testHint());
}

/**
 * Ask the other person for a fresh location: sends "{name} has requested a location update" to
 * their enabled subscriptions right now (not queued). Their app samples + uploads a fresh spot
 * when it is open, or when they tap the notification to open it.
 */
export async function sendLocationRequest(requester: AuthContext): Promise<{
	sent: number;
	failed: number;
	errors: string[];
}> {
	if (!config.pushEnabled) {
		throw new ApiError(400, 'push_disabled', 'Notifications are not set up on this server.');
	}
	const recipientId = requester.user.id === USER_IDS.owner ? USER_IDS.partner : USER_IDS.owner;
	return sendHintToUser(recipientId, buildLocationRequestHint(requester.user.displayName));
}

/** Remove all push subscriptions and pending jobs (used after rotating VAPID keys). */
export function resetPushData(): void {
	tx((database) => {
		database.prepare("UPDATE push_jobs SET status = 'cancelled' WHERE status = 'pending'").run();
		database.prepare('DELETE FROM push_subscriptions').run();
	});
}

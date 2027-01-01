import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	sendNotification: vi.fn(),
	setVapidDetails: vi.fn()
}));
vi.mock('web-push', () => ({
	sendNotification: mocks.sendNotification,
	setVapidDetails: mocks.setVapidDetails
}));

import { config } from '../src/lib/server/config.ts';
import { db } from '../src/lib/server/db/index.ts';
import { authFor, makeClientId, seedPair } from './helpers.ts';
import * as push from '../src/lib/server/services/push.ts';
import * as chat from '../src/lib/server/services/chat.ts';
import * as messages from '../src/lib/server/services/messages.ts';

const SUB_PREFIX = 'ps_test_delivery_';
const madeSubs: string[] = [];
let ownerDeviceId = '';
let partnerDeviceId = '';

function addSub(id: string, userId: string, deviceId = partnerDeviceId): void {
	void ownerDeviceId;
	const now = Date.now();
	db()
		.prepare(
			`INSERT INTO push_subscriptions (id, device_id, user_id, endpoint, p256dh, auth, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.run(id, deviceId, userId, `https://fcm.googleapis.com/fcm/send/${id}`, 'p256dh-test', 'auth-test', now, now);
	madeSubs.push(id);
}

function jobsForSubs(): Array<{ id: number; status: string; last_error: string | null }> {
	if (madeSubs.length === 0) return [];
	return db()
		.prepare(
			`SELECT id, status, last_error FROM push_jobs
			 WHERE subscription_id IN (${madeSubs.map(() => '?').join(',')}) ORDER BY id`
		)
		.all(...madeSubs) as Array<{ id: number; status: string; last_error: string | null }>;
}

const previousConfig = {
	pushEnabled: config.pushEnabled,
	vapidPublicKey: config.vapidPublicKey,
	vapidPrivateKey: config.vapidPrivateKey
};

beforeEach(() => {
	seedPair('Alex', 'Sam');
	ownerDeviceId = authFor('owner').device.id;
	partnerDeviceId = authFor('partner').device.id;
	config.pushEnabled = true;
	config.vapidPublicKey = 'test-vapid-public-key';
	config.vapidPrivateKey = 'test-vapid-private-key';
	mocks.sendNotification.mockReset();
	mocks.sendNotification.mockResolvedValue({ statusCode: 201 });
	push.disablePushKick();
});

afterEach(() => {
	push.disablePushKick();
	config.pushEnabled = previousConfig.pushEnabled;
	config.vapidPublicKey = previousConfig.vapidPublicKey;
	config.vapidPrivateKey = previousConfig.vapidPrivateKey;
	if (madeSubs.length > 0) {
		db()
			.prepare(
				`DELETE FROM push_subscriptions WHERE id IN (${madeSubs.map(() => '?').join(',')})`
			)
			.run(...madeSubs);
		madeSubs.length = 0;
	}
});

describe('push delivery speed', () => {
	it('wakes the worker right after a message is committed and sends with the tuned options', async () => {
		addSub(`${SUB_PREFIX}msg_1`, 'usr_partner');
		const owner = authFor('owner');

		const message = messages.createMessage(owner, {
			clientId: makeClientId(),
			kind: 'notify',
			body: 'ping!'
		}).message;

		// Before the worker enables kicks (unit-test default), enqueueing only creates the job.
		push.notifyPushQueued();
		expect(mocks.sendNotification).not.toHaveBeenCalled();
		expect(jobsForSubs().map((job) => job.status)).toEqual(['pending']);

		// Once the worker is running, a committed message kicks the drain immediately.
		push.enablePushKick();
		const startedAt = Date.now();
		push.notifyPushQueued();
		await vi.waitFor(() => expect(mocks.sendNotification).toHaveBeenCalledTimes(1));
		expect(Date.now() - startedAt).toBeLessThan(1000);
		await vi.waitFor(() => expect(jobsForSubs()[0]?.status).toBe('sent'));

		const [subscription, payload, options] = mocks.sendNotification.mock.calls[0] as [
			{ endpoint: string },
			string,
			Record<string, unknown>
		];
		expect(subscription.endpoint).toBe(`https://fcm.googleapis.com/fcm/send/${SUB_PREFIX}msg_1`);
		expect(JSON.parse(payload)).toMatchObject({
			v: 1,
			type: 'message',
			seq: message.seq,
			title: 'Alex',
			body: 'ping!',
			// Declarative Web Push envelope appended for Safari 18.4+ (legacy fields kept for others).
			web_push: 8030,
			notification: {
				title: 'Alex',
				body: 'ping!',
				navigate: `http://localhost:5173/?m=${message.seq}`,
				tag: `msg-${message.seq}`
			}
		});
		expect(options).toEqual({
			TTL: push.PUSH_TTL_SECONDS,
			urgency: 'high',
			timeout: 10_000,
			contentEncoding: 'aes128gcm'
		});
		expect(push.PUSH_TTL_SECONDS).toBe(24 * 60 * 60);
		expect(options.topic).toBeUndefined();
	});

	it('sends Chat doorbells with the coalescing Topic header', async () => {
		addSub(`${SUB_PREFIX}chat_1`, 'usr_partner');
		const owner = authFor('owner');

		await chat.createChatEnvelope(owner, {
			id: `env_${crypto.randomUUID()}`,
			ciphertext: crypto.randomBytes(96),
			preview: crypto.randomBytes(140).toString('base64')
		});
		expect(jobsForSubs().map((job) => job.status)).toEqual(['pending']);

		push.enablePushKick();
		push.notifyPushQueued();
		await vi.waitFor(() => expect(mocks.sendNotification).toHaveBeenCalledTimes(1));
		const [, payload, options] = mocks.sendNotification.mock.calls[0] as [
			unknown,
			string,
			Record<string, unknown>
		];
		const parsed = JSON.parse(payload);
		expect(parsed).toMatchObject({
			v: 1,
			type: 'chat',
			title: 'Alex',
			url: '/chat',
			web_push: 8030,
			mutable: true,
			notification: {
				title: 'Alex',
				body: 'New message',
				navigate: 'http://localhost:5173/chat',
				tag: 'chat',
				mutable: true
			}
		});
		// The mutable Safari path gets the legacy hint (with the opaque preview) through notification.data.
		expect(parsed.notification.data).toMatchObject({ v: 1, type: 'chat', title: 'Alex', tag: 'chat', url: '/chat' });
		expect(Array.isArray(parsed.notification.data.previews)).toBe(true);
		expect(options.topic).toBe(push.CHAT_PUSH_TOPIC);
		expect(push.CHAT_PUSH_TOPIC).toBe('chat');
		expect(options.TTL).toBe(push.PUSH_TTL_SECONDS);
		expect(options.urgency).toBe('high');
	});

	it('coalesces a burst of enqueues into one immediate drain', async () => {
		addSub(`${SUB_PREFIX}burst_1`, 'usr_partner');
		const owner = authFor('owner');
		push.enablePushKick();
		for (let i = 0; i < 3; i += 1) {
			messages.createMessage(owner, {
				clientId: makeClientId(),
				kind: 'notify',
				body: `burst ${i}`
			});
			push.notifyPushQueued();
		}
		await vi.waitFor(() => expect(mocks.sendNotification).toHaveBeenCalledTimes(3));
		await vi.waitFor(() =>
			expect(jobsForSubs().every((job) => job.status === 'sent')).toBe(true)
		);
	});

	it('sends due jobs concurrently and never double-sends when drains overlap', async () => {
		for (let i = 0; i < 4; i += 1) {
			addSub(`${SUB_PREFIX}conc_${i}`, 'usr_partner');
		}
		const owner = authFor('owner');
		messages.createMessage(owner, {
			clientId: makeClientId(),
			kind: 'notify',
			body: 'concurrent'
		});

		const resolvers: Array<() => void> = [];
		mocks.sendNotification.mockImplementation(
			() =>
				new Promise((resolve) => {
					resolvers.push(() => resolve({ statusCode: 201 }));
				})
		);

		const first = push.processPushJobs();
		// All 4 sends are in flight at once (concurrency), instead of one-by-one in sequence.
		await vi.waitFor(() => expect(mocks.sendNotification).toHaveBeenCalledTimes(4));
		// A second drain started while the first is still awaiting the push services must wait,
		// then find nothing pending — it must not pick up the same in-flight jobs again.
		const second = push.processPushJobs();
		expect(mocks.sendNotification).toHaveBeenCalledTimes(4);

		for (const resolve of resolvers) resolve();
		await Promise.all([first, second]);
		expect(mocks.sendNotification).toHaveBeenCalledTimes(4);
		await vi.waitFor(() =>
			expect(jobsForSubs().map((job) => job.status)).toEqual(['sent', 'sent', 'sent', 'sent'])
		);
	});

	it('drains every due batch in one call (more than 20 jobs)', async () => {
		for (let i = 0; i < 23; i += 1) {
			addSub(`${SUB_PREFIX}bulk_${i}`, 'usr_partner');
		}
		const owner = authFor('owner');
		messages.createMessage(owner, {
			clientId: makeClientId(),
			kind: 'notify',
			body: 'bulk'
		});

		const processed = await push.drainPushQueue();
		expect(processed).toBe(23);
		expect(mocks.sendNotification).toHaveBeenCalledTimes(23);
		expect(jobsForSubs().every((job) => job.status === 'sent')).toBe(true);
	});

	it('does not spin on failing jobs (retry backoff still applies)', async () => {
		addSub(`${SUB_PREFIX}fail_1`, 'usr_partner');
		const owner = authFor('owner');
		mocks.sendNotification.mockRejectedValue(
			Object.assign(new Error('service unavailable'), { statusCode: 503 })
		);
		messages.createMessage(owner, {
			clientId: makeClientId(),
			kind: 'notify',
			body: 'will fail once'
		});

		const processed = await push.drainPushQueue();
		expect(processed).toBe(1);
		expect(mocks.sendNotification).toHaveBeenCalledTimes(1);
		const [job] = jobsForSubs();
		expect(job).toMatchObject({ status: 'pending', last_error: 'server_error' });
	});

	it('retries transient push-service failures for the full 24 h window without disabling the subscription', async () => {
		addSub(`${SUB_PREFIX}retry_1`, 'usr_partner');
		const owner = authFor('owner');
		mocks.sendNotification.mockRejectedValue(
			Object.assign(new Error('service unavailable'), { statusCode: 503 })
		);
		const subState = () =>
			db()
				.prepare('SELECT failure_count, disabled_at, disabled_reason FROM push_subscriptions WHERE id = ?')
				.get(`${SUB_PREFIX}retry_1`) as {
				failure_count: number;
				disabled_at: number | null;
				disabled_reason: string | null;
			};
		const jobState = () =>
			db()
				.prepare(
					'SELECT id, status, attempts, last_error, next_attempt_at, created_at FROM push_jobs WHERE subscription_id = ?'
				)
				.get(`${SUB_PREFIX}retry_1`) as {
				id: number;
				status: string;
				attempts: number;
				last_error: string | null;
				next_attempt_at: number;
				created_at: number;
			};
		messages.createMessage(owner, {
			clientId: makeClientId(),
			kind: 'notify',
			body: 'retry me'
		});

		await push.drainPushQueue();
		expect(jobsForSubs()).toEqual([
			expect.objectContaining({ status: 'pending', last_error: 'server_error' })
		]);
		expect(jobState().attempts).toBe(1);
		expect(jobState().next_attempt_at).toBeGreaterThan(Date.now() + 25_000);
		// A transient push-service failure is not the subscription's fault.
		expect(subState()).toEqual({ failure_count: 0, disabled_at: null, disabled_reason: null });

		// Second attempt (forced due): backoff grows to ~2 min, subscription still healthy and enabled.
		const firstId = jobState().id;
		db().prepare('UPDATE push_jobs SET next_attempt_at = 0 WHERE id = ?').run(firstId);
		await push.drainPushQueue();
		const second = jobState();
		expect(second.status).toBe('pending');
		expect(second.attempts).toBe(2);
		expect(second.next_attempt_at - Date.now()).toBeGreaterThan(110_000);
		expect(subState()).toEqual({ failure_count: 0, disabled_at: null, disabled_reason: null });

		// Once the job is older than the 24 h push TTL window, the next failure gives up on THIS job
		// (counted against the subscription) but leaves the subscription enabled for other messages.
		db()
			.prepare('UPDATE push_jobs SET created_at = ?, next_attempt_at = 0 WHERE id = ?')
			.run(Date.now() - 24 * 60 * 60 * 1000 - 1000, second.id);
		await push.drainPushQueue();
		expect(jobState()).toMatchObject({ status: 'failed', last_error: 'server_error', attempts: 3 });
		expect(subState()).toEqual({ failure_count: 1, disabled_at: null, disabled_reason: null });
		db().prepare('DELETE FROM push_jobs WHERE subscription_id = ?').run(`${SUB_PREFIX}retry_1`);
	});

	it('still disables a subscription immediately when the push service reports it Gone (410)', async () => {
		addSub(`${SUB_PREFIX}gone_1`, 'usr_partner');
		addSub(`${SUB_PREFIX}gone_2`, 'usr_partner');
		const owner = authFor('owner');
		mocks.sendNotification.mockImplementation(async (subscription: { endpoint: string }) => {
			if (subscription.endpoint.endsWith(`${SUB_PREFIX}gone_1`)) {
				throw Object.assign(new Error('gone'), { statusCode: 410 });
			}
			return { statusCode: 201 };
		});
		messages.createMessage(owner, {
			clientId: makeClientId(),
			kind: 'notify',
			body: 'gone test'
		});

		await push.drainPushQueue();
		const subs = db()
			.prepare('SELECT id, disabled_at, disabled_reason FROM push_subscriptions WHERE id IN (?, ?)')
			.all(`${SUB_PREFIX}gone_1`, `${SUB_PREFIX}gone_2`) as Array<{
			id: string;
			disabled_at: number | null;
			disabled_reason: string | null;
		}>;
		const byId = new Map(subs.map((row) => [row.id, row]));
		expect(byId.get(`${SUB_PREFIX}gone_1`)?.disabled_reason).toBe('gone');
		expect(byId.get(`${SUB_PREFIX}gone_1`)?.disabled_at).not.toBeNull();
		expect(byId.get(`${SUB_PREFIX}gone_2`)).toMatchObject({ disabled_at: null, disabled_reason: null });
		const jobs = db()
			.prepare(
				'SELECT subscription_id, status, last_error FROM push_jobs WHERE subscription_id IN (?, ?) ORDER BY subscription_id'
			)
			.all(`${SUB_PREFIX}gone_1`, `${SUB_PREFIX}gone_2`) as Array<{
			subscription_id: string;
			status: string;
			last_error: string | null;
		}>;
		expect(jobs).toEqual([
			{ subscription_id: `${SUB_PREFIX}gone_1`, status: 'failed', last_error: 'gone' },
			{ subscription_id: `${SUB_PREFIX}gone_2`, status: 'sent', last_error: null }
		]);
	});
});

describe('push subscription self-healing', () => {
	it('reports a previously disabled endpoint so the client can request a fresh subscription', () => {
		const partner = authFor('partner');
		const endpoint = `https://fcm.googleapis.com/fcm/send/${SUB_PREFIX}upsert_1`;
		const keys = { p256dh: 'p256dh-key', auth: 'auth-key' };
		const first = push.upsertSubscription(partner, { endpoint, keys, userAgent: null });
		expect(first).toMatchObject({ reactivated: false, previousDisabledReason: null });
		expect(
			push.upsertSubscription(partner, { endpoint, keys, userAgent: null })
		).toEqual({ id: first.id, reactivated: false, previousDisabledReason: null });

		db()
			.prepare(
				"UPDATE push_subscriptions SET disabled_at = ?, disabled_reason = 'gone', failure_count = 3 WHERE id = ?"
			)
			.run(Date.now(), first.id);
		const healed = push.upsertSubscription(partner, { endpoint, keys, userAgent: null });
		expect(healed).toEqual({ id: first.id, reactivated: true, previousDisabledReason: 'gone' });
		expect(
			db()
				.prepare('SELECT disabled_at, disabled_reason, failure_count FROM push_subscriptions WHERE id = ?')
				.get(first.id)
		).toEqual({ disabled_at: null, disabled_reason: null, failure_count: 0 });

		db()
			.prepare(
				"UPDATE push_subscriptions SET disabled_at = ?, disabled_reason = 'too_many_failures' WHERE id = ?"
			)
			.run(Date.now(), first.id);
		expect(
			push.upsertSubscription(partner, { endpoint, keys, userAgent: null })
		).toEqual({ id: first.id, reactivated: true, previousDisabledReason: 'too_many_failures' });
		db().prepare('DELETE FROM push_subscriptions WHERE id = ?').run(first.id);
	});
});

describe('declarative push payload', () => {
	const origin = 'http://localhost:5173';

	it('wraps the legacy hint with a web_push 8030 notification and absolute navigate URL', () => {
		const hint = push.buildMessageHint(
			{ seq: 42, kind: 'notify', body: 'hi', preview: true },
			'Sam'
		);
		const payload = push.buildPushPayload(hint, origin) as Record<string, unknown>;
		expect(payload).toMatchObject({
			v: 1,
			type: 'message',
			seq: 42,
			title: 'Sam',
			body: 'hi',
			tag: 'msg-42',
			url: '/?m=42',
			web_push: 8030,
			notification: {
				title: 'Sam',
				body: 'hi',
				navigate: 'http://localhost:5173/?m=42',
				tag: 'msg-42',
				data: { url: '/?m=42', seq: 42, kind: 'message' }
			}
		});
		expect(payload.mutable).toBeUndefined();
		expect(Buffer.byteLength(JSON.stringify(payload), 'utf8')).toBeLessThan(3993);
	});

	it('makes Chat declarative messages mutable with a generic fallback body and the hint for the SW', () => {
		// Largest possible preview ciphertext (1024 bytes → 1368 base64 chars): worst-case payload size.
		const preview = Buffer.alloc(1024, 5).toString('base64');
		const hint = push.buildChatHint('Sam', [preview]);
		const payload = push.buildPushPayload(hint, origin) as Record<string, any>;
		expect(payload).toMatchObject({
			v: 1,
			type: 'chat',
			title: 'Sam',
			tag: 'chat',
			url: '/chat',
			previews: [preview],
			web_push: 8030,
			mutable: true,
			notification: {
				title: 'Sam',
				body: 'New message',
				navigate: 'http://localhost:5173/chat',
				tag: 'chat',
				mutable: true,
				data: { v: 1, type: 'chat', title: 'Sam', previews: [preview], tag: 'chat', url: '/chat' }
			}
		});
		// The plain fallback body never contains the (encrypted) preview line.
		expect(payload.notification.body).toBe('New message');
		expect(Buffer.byteLength(JSON.stringify(payload), 'utf8')).toBeLessThan(3993);
	});

	it('builds declarative notifications for Spicy, location requests and test pushes', () => {
		const spicy = push.buildPushPayload(push.buildSpicyHint('Sam'), origin) as Record<string, any>;
		expect(spicy.notification).toMatchObject({
			title: 'Sam',
			body: 'Something spicy happened 🔥',
			navigate: 'http://localhost:5173/spicy',
			tag: 'spicy',
			data: { url: '/spicy', kind: 'spicy' }
		});
		const location = push.buildPushPayload(push.buildLocationRequestHint('Alex'), origin) as Record<
			string,
			any
		>;
		expect(location.notification).toMatchObject({
			title: 'Location request',
			body: 'Alex has requested a location update',
			navigate: 'http://localhost:5173/',
			tag: 'location-request'
		});
		const test = push.buildPushPayload(push.testHint(), origin) as Record<string, any>;
		expect(test.notification).toMatchObject({
			title: 'Annoy Me',
			body: 'Test notification — it works! 🔔',
			navigate: 'http://localhost:5173/',
			tag: 'annoy'
		});
	});

	it('never emits a cross-origin navigate URL', () => {
		const payload = push.buildPushPayload(
			{
				v: 1,
				type: 'message',
				title: 'Sam',
				body: 'x',
				tag: 't',
				url: 'https://evil.example/phish'
			},
			origin
		) as Record<string, any>;
		expect(payload.notification.navigate).toBe('http://localhost:5173/');
	});
});

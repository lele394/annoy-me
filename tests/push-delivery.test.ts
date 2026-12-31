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
			body: 'ping!'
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
		expect(JSON.parse(payload)).toMatchObject({ v: 1, type: 'chat', title: 'Alex', url: '/chat' });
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
});

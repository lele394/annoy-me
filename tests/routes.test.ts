import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { db } from '../src/lib/server/db/index.ts';
import { publishLiveEvent } from '../src/lib/server/services/live-events.ts';
import { clearChatTyping, publishChatTyping } from '../src/lib/server/services/chat-typing.ts';
import { resetRateLimits } from '../src/lib/server/rate-limit.ts';
import { LIMITS, USER_IDS } from '../src/lib/shared/constants.ts';
import { authFor, seedPair } from './helpers.ts';
import { callRoute, errorBody, makeEvent } from './http-helpers.ts';

type Handler = (event: RequestEvent) => Response | Promise<Response>;
type RouteModule = Partial<Record<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', Handler>>;

const modules = import.meta.glob<RouteModule>('../src/routes/api/**/+server.ts', {
	eager: true
}) as Record<string, RouteModule>;

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

/** The only API routes an anonymous caller may reach (onboarding + liveness). */
const PUBLIC_ROUTE_SUFFIXES = [
	'/api/v1/health/+server.ts',
	'/api/v1/auth/state/+server.ts',
	'/api/v1/auth/invite/+server.ts',
	'/api/v1/auth/redeem/+server.ts',
	'/api/v1/auth/first-account/+server.ts'
];

function isPublicRoute(key: string): boolean {
	return PUBLIC_ROUTE_SUFFIXES.some((suffix) => key.endsWith(suffix));
}

describe('API route auth coverage (table-driven over every route module)', () => {
	beforeAll(() => {
		seedPair();
		resetRateLimits();
	});

	it('discovers every route module and its handlers', () => {
		expect(Object.keys(modules).length).toBeGreaterThanOrEqual(60);
	});

	it('rejects every non-public handler with 401 unauthenticated when called anonymously', async () => {
		const failures: string[] = [];
		let checked = 0;
		for (const [key, mod] of Object.entries(modules)) {
			if (isPublicRoute(key)) continue;
			for (const method of METHODS) {
				const handler = mod[method];
				if (typeof handler !== 'function') continue;
				checked += 1;
				const res = await callRoute(handler, {
					method,
					path: `/api/v1/${key.split('/api/v1/')[1]?.replace('/+server.ts', '') ?? 'test'}`,
					json: method === 'GET' ? undefined : {},
					params: { id: 'missing', seq: '1', part: 'x', code: 'x', imageId: 'missing' },
					ip: `10.0.0.${checked % 250}`
				});
				const label = `${method} ${key}`;
				if (res.status !== 401) {
					failures.push(`${label} → ${res.status}`);
					continue;
				}
				try {
					if (errorBody(res.body).code !== 'unauthenticated') failures.push(`${label} → wrong code`);
				} catch (err) {
					failures.push(`${label} → ${(err as Error).message}`);
				}
			}
		}
		expect(failures).toEqual([]);
		expect(checked).toBeGreaterThanOrEqual(70);
	});

	it('keeps the public onboarding/liveness routes reachable anonymously', async () => {
		resetRateLimits();
		const health = await callRoute(modules['../src/routes/api/v1/health/+server.ts']!.GET!, {
			path: '/api/v1/health'
		});
		expect(health.status).toBe(200);
		expect((health.body as { status: string }).status).toBe('ok');

		const state = await callRoute(modules['../src/routes/api/v1/auth/state/+server.ts']!.GET!, {
			path: '/api/v1/auth/state'
		});
		expect(state.status).toBe(200);
		expect(state.body).toHaveProperty('firstAccountAvailable');

		const invite = await callRoute(modules['../src/routes/api/v1/auth/invite/+server.ts']!.GET!, {
			path: '/api/v1/auth/invite?code=not-a-real-invite-code',
			ip: '10.9.0.1'
		});
		expect(invite.status).toBe(400);
		expect(errorBody(invite.body).code).toBe('invite_invalid');

		const redeem = await callRoute(modules['../src/routes/api/v1/auth/redeem/+server.ts']!.POST!, {
			method: 'POST',
			path: '/api/v1/auth/redeem',
			json: { code: 'not-a-real-invite-code', deviceName: 'Test phone' },
			ip: '10.9.0.2'
		});
		expect(redeem.status).toBe(400);
		expect(errorBody(redeem.body).code).toBe('invite_invalid');
	});
});

describe('API error envelope + input validation', () => {
	let owner: ReturnType<typeof authFor>;

	beforeAll(() => {
		seedPair();
		owner = authFor('owner');
		resetRateLimits();
	});

	const messages = () => modules['../src/routes/api/v1/messages/+server.ts']!;

	it('returns 400 validation_error for malformed JSON', async () => {
		const res = await callRoute(messages().POST!, {
			method: 'POST',
			path: '/api/v1/messages',
			auth: owner,
			rawBody: '{"clientId": ',
			headers: { 'content-type': 'application/json' },
			ip: '10.1.0.1'
		});
		expect(res.status).toBe(400);
		const err = errorBody(res.body);
		expect(err.code).toBe('validation_error');
		expect(err.message).toMatch(/valid JSON/);
	});

	it('returns 400 validation_error with issue paths for schema failures', async () => {
		const res = await callRoute(messages().POST!, {
			method: 'POST',
			path: '/api/v1/messages',
			auth: owner,
			json: { kind: 'not-a-kind' },
			ip: '10.1.0.2'
		});
		expect(res.status).toBe(400);
		const err = errorBody(res.body);
		expect(err.code).toBe('validation_error');
		expect(Array.isArray(err.details)).toBe(true);
		const paths = (err.details as Array<{ path: string }>).map((d) => d.path);
		expect(paths).toContain('clientId');
		expect(paths).toContain('kind');
	});

	it('validates GET query parameters and returns the list envelope', async () => {
		const bad = await callRoute(messages().GET!, {
			path: '/api/v1/messages?limit=abc',
			auth: owner,
			ip: '10.1.0.3'
		});
		expect(bad.status).toBe(400);
		expect(errorBody(bad.body).code).toBe('validation_error');

		const good = await callRoute(messages().GET!, {
			path: '/api/v1/messages?limit=5',
			auth: owner,
			ip: '10.1.0.4'
		});
		expect(good.status).toBe(200);
		expect(good.body).toMatchObject({ messages: [], hasMore: false, unreadCount: 0 });
		expect(typeof (good.body as { latestSeq: number }).latestSeq).toBe('number');
	});

	it('creates a message (201), replays the same clientId (200) and keeps the thread consistent', async () => {
		const clientId = crypto.randomUUID();
		const created = await callRoute(messages().POST!, {
			method: 'POST',
			path: '/api/v1/messages',
			auth: owner,
			json: { clientId, kind: 'notify', body: 'Route test hello' },
			ip: '10.1.0.5'
		});
		expect(created.status).toBe(201);
		const message = (created.body as { message: { seq: number; body: string; sender: string } }).message;
		expect(message.body).toBe('Route test hello');
		expect(message.sender).toBe('owner');

		const replay = await callRoute(messages().POST!, {
			method: 'POST',
			path: '/api/v1/messages',
			auth: owner,
			json: { clientId, kind: 'notify', body: 'Route test hello' },
			ip: '10.1.0.6'
		});
		expect(replay.status).toBe(200);
		expect((replay.body as { message: { seq: number } }).message.seq).toBe(message.seq);

		const listed = await callRoute(messages().GET!, {
			path: '/api/v1/messages?limit=5',
			auth: owner,
			ip: '10.1.0.7'
		});
		expect(listed.status).toBe(200);
		const seqs = (listed.body as { messages: Array<{ seq: number }> }).messages.map((m) => m.seq);
		expect(seqs).toContain(message.seq);
	});
});

describe('API access control (route level)', () => {
	let owner: ReturnType<typeof authFor>;
	let partner: ReturnType<typeof authFor>;

	beforeAll(() => {
		seedPair();
		owner = authFor('owner');
		partner = authFor('partner');
		resetRateLimits();
	});

	it('lets the owner remove any device but makes another account’s device invisible to the partner', async () => {
		const devices = modules['../src/routes/api/v1/devices/[id]/+server.ts']!;
		const ownerDeviceId = owner.device.id;
		const partnerDeviceId = partner.device.id;

		const forbidden = await callRoute(devices.DELETE!, {
			method: 'DELETE',
			path: `/api/v1/devices/${ownerDeviceId}`,
			auth: partner,
			params: { id: ownerDeviceId }
		});
		expect(forbidden.status).toBe(404);
		expect(errorBody(forbidden.body).code).toBe('not_found');
		expect(db().prepare('SELECT 1 FROM devices WHERE id = ?').get(ownerDeviceId)).toBeTruthy();

		const allowed = await callRoute(devices.DELETE!, {
			method: 'DELETE',
			path: `/api/v1/devices/${partnerDeviceId}`,
			auth: owner,
			params: { id: partnerDeviceId }
		});
		expect(allowed.status).toBe(204);
		expect(db().prepare('SELECT 1 FROM devices WHERE id = ?').get(partnerDeviceId)).toBeUndefined();

		// Re-create a partner device so later tests still have a valid auth context.
		partner = authFor('partner');
	});

	it('restricts the in-app install reset to the owner and requires the RESET confirmation', async () => {
		const reset = modules['../src/routes/api/v1/admin/reset/+server.ts']!;
		const denied = await callRoute(reset.POST!, {
			method: 'POST',
			path: '/api/v1/admin/reset',
			auth: partner,
			json: { confirm: 'RESET' },
			ip: '10.2.0.1'
		});
		expect(denied.status).toBe(403);
		expect(errorBody(denied.body).code).toBe('forbidden');

		const badConfirm = await callRoute(reset.POST!, {
			method: 'POST',
			path: '/api/v1/admin/reset',
			auth: owner,
			json: { confirm: 'nope' },
			ip: '10.2.0.2'
		});
		expect(badConfirm.status).toBe(400);
		expect(errorBody(badConfirm.body).code).toBe('validation_error');
		// Nothing was reset: the seeded users are still there.
		expect(db().prepare('SELECT COUNT(*) AS n FROM users').get()).toMatchObject({ n: 2 });
	});

	it('only lets a person mint device links for their own account', async () => {
		const invites = modules['../src/routes/api/v1/invites/+server.ts']!;
		const crossAccount = await callRoute(invites.POST!, {
			method: 'POST',
			path: '/api/v1/invites',
			auth: partner,
			json: { role: 'owner', kind: 'device' },
			ip: '10.2.0.3'
		});
		expect(crossAccount.status).toBe(403);
		expect(errorBody(crossAccount.body).code).toBe('forbidden');

		const ownDevice = await callRoute(invites.POST!, {
			method: 'POST',
			path: '/api/v1/invites',
			auth: partner,
			json: { role: 'partner', kind: 'device' },
			ip: '10.2.0.4'
		});
		expect(ownDevice.status).toBe(201);
		expect((ownDevice.body as { url: string }).url).toContain('/join/');
		expect((ownDevice.body as { role: string }).role).toBe('partner');
	});

	it('rejects push subscriptions pointing at internal or non-provider endpoints', async () => {
		const subs = modules['../src/routes/api/v1/push/subscriptions/+server.ts']!;
		const res = await callRoute(subs.POST!, {
			method: 'POST',
			path: '/api/v1/push/subscriptions',
			auth: owner,
			json: {
				endpoint: 'https://169.254.169.254/latest/meta-data/',
				keys: { p256dh: 'BOr6S8Yb0n0m2bYq0m8n9m3n5x7c9v1', auth: 'abcdefghijklmnop' }
			},
			ip: '10.2.0.5'
		});
		expect(res.status).toBe(400);
		expect(errorBody(res.body).code).toBe('validation_error');
	});
});

describe('upload limits + bounded free-form input', () => {
	let owner: ReturnType<typeof authFor>;

	beforeAll(() => {
		seedPair();
		owner = authFor('owner');
		resetRateLimits();
	});

	const mediaRoute = () => modules['../src/routes/api/v1/media/+server.ts']!;
	const chatBlobRoute = () => modules['../src/routes/api/v1/chat/blobs/+server.ts']!;
	const tripsRoute = () => modules['../src/routes/api/v1/trips/+server.ts']!;

	it('rejects an upload from its declared Content-Length before reading the body', async () => {
		const tooBig = String(LIMITS.maxVideoUploadBytes + LIMITS.videoPosterMaxBytes + 10 * 1024 * 1024);
		const res = await callRoute(mediaRoute().POST!, {
			method: 'POST',
			path: '/api/v1/media',
			auth: owner,
			rawBody: 'x',
			headers: { 'content-type': 'multipart/form-data; boundary=xyz', 'content-length': tooBig },
			ip: '10.3.0.1'
		});
		expect(res.status).toBe(413);
		const err = errorBody(res.body);
		expect(err.code).toBe('payload_too_large');
		expect(err.message).toMatch(/too large/);
		expect((err.details as { limitBytes: number }).limitBytes).toBe(
			LIMITS.maxVideoUploadBytes + LIMITS.videoPosterMaxBytes + LIMITS.multipartOverheadBytes
		);
	});

	it('rejects an encrypted chat blob from Content-Length and a sticker upload path the same way', async () => {
		const blob = await callRoute(chatBlobRoute().POST!, {
			method: 'POST',
			path: '/api/v1/chat/blobs',
			auth: owner,
			rawBody: 'x',
			headers: {
				'content-type': 'multipart/form-data; boundary=xyz',
				'content-length': String(LIMITS.chatMaxBlobBytes + LIMITS.multipartOverheadBytes + 1)
			},
			ip: '10.3.0.2'
		});
		expect(blob.status).toBe(413);
		expect(errorBody(blob.body).code).toBe('payload_too_large');

		const sticker = await callRoute(modules['../src/routes/api/v1/stickers/+server.ts']!.POST!, {
			method: 'POST',
			path: '/api/v1/stickers',
			auth: owner,
			rawBody: 'x',
			headers: {
				'content-type': 'multipart/form-data; boundary=xyz',
				'content-length': String(LIMITS.stickerMaxUploadBytes + LIMITS.multipartOverheadBytes + 1)
			},
			ip: '10.3.0.3'
		});
		expect(sticker.status).toBe(413);
		expect(errorBody(sticker.body).code).toBe('payload_too_large');
	});

	it('rejects an oversized image upload as an image (not as a video) without copying it', async () => {
		const form = new FormData();
		const bytes = new Uint8Array(LIMITS.maxUploadBytes + 1);
		bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		form.set('file', new File([bytes], 'big.png', { type: 'image/png' }));
		const res = await callRoute(mediaRoute().POST!, {
			method: 'POST',
			path: '/api/v1/media',
			auth: owner,
			form,
			ip: '10.3.0.4'
		});
		expect(res.status).toBe(413);
		const err = errorBody(res.body);
		expect(err.code).toBe('payload_too_large');
		expect(err.message).toBe('That image is too large.');
	});

	it('caps trip notes length on create and update while allowing notes at the limit', async () => {
		const tooLong = 'x'.repeat(LIMITS.tripNotesMaxLength + 1);

		const created = await callRoute(tripsRoute().POST!, {
			method: 'POST',
			path: '/api/v1/trips',
			auth: owner,
			json: { title: 'Notes cap', kind: 'personal', notes: tooLong },
			ip: '10.3.0.5'
		});
		expect(created.status).toBe(400);
		expect(errorBody(created.body).code).toBe('validation_error');

		const atLimit = await callRoute(tripsRoute().POST!, {
			method: 'POST',
			path: '/api/v1/trips',
			auth: owner,
			json: { title: 'Notes at limit', kind: 'personal', notes: 'x'.repeat(LIMITS.tripNotesMaxLength) },
			ip: '10.3.0.6'
		});
		expect(atLimit.status).toBe(201);
		const tripId = (atLimit.body as { trip: { id: string } }).trip.id;

		const patched = await callRoute(modules['../src/routes/api/v1/trips/[id]/+server.ts']!.PATCH!, {
			method: 'PATCH',
			path: `/api/v1/trips/${tripId}`,
			auth: owner,
			params: { id: tripId },
			json: { notes: tooLong },
			ip: '10.3.0.7'
		});
		expect(patched.status).toBe(400);
		expect(errorBody(patched.body).code).toBe('validation_error');
	});
});

describe('SSE doorbell route', () => {
	beforeAll(() => {
		seedPair();
		resetRateLimits();
	});
	beforeEach(() => {
		clearChatTyping();
	});
	afterAll(() => {
		clearChatTyping();
	});

	it('streams the connected preamble and forwards live events for the signed-in user', async () => {
		const auth = authFor('owner');
		const { event } = makeEvent({
			method: 'GET',
			path: '/api/v1/events',
			auth,
			headers: { accept: 'text/event-stream' }
		});
		const handler = modules['../src/routes/api/v1/events/+server.ts']!.GET!;
		const response = await handler(event);
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toMatch(/text\/event-stream/);
		expect(response.headers.get('cache-control')).toContain('no-store');

		const reader = response.body!.getReader();
		const decoder = new TextDecoder();
		const first = await reader.read();
		expect(decoder.decode(first.value)).toContain(': connected');

		publishLiveEvent({ v: 1, type: 'message', seq: 42 }, { sourceDeviceId: 'some-other-device' });
		const second = await reader.read();
		const chunk = decoder.decode(second.value);
		expect(chunk).toContain('"type":"message"');
		expect(chunk).toContain('"seq":42');
		await reader.cancel();
	});

	it('carries Chat typing on the same stream: replays a fresh signal, then forwards live ones', async () => {
		const auth = authFor('owner');
		const cipherA = 'A'.repeat(60);
		const cipherB = 'B'.repeat(64);
		// The other person is typing right now → a newly opened stream gets the fresh signal once.
		publishChatTyping(USER_IDS.partner, cipherA);

		const handler = modules['../src/routes/api/v1/events/+server.ts']!.GET!;
		const { event } = makeEvent({ method: 'GET', path: '/api/v1/events', auth });
		const response = await handler(event);
		const reader = response.body!.getReader();
		const decoder = new TextDecoder();
		const first = decoder.decode((await reader.read()).value);
		expect(first).toContain(': connected');
		const replayed = decoder.decode((await reader.read()).value);
		expect(replayed).toContain('event: typing');
		expect(replayed).toContain('"ciphertext":"' + cipherA + '"');

		// A second signal from the other person arrives live on the same stream.
		publishChatTyping(USER_IDS.partner, cipherB);
		const live = decoder.decode((await reader.read()).value);
		expect(live).toContain('event: typing');
		expect(live).toContain('"ciphertext":"' + cipherB + '"');
		await reader.cancel();
	});

	it('does not send the signed-in person their own typing signal', async () => {
		const auth = authFor('owner');
		// Owner typing goes to the partner's devices, not to the owner's own stream.
		publishChatTyping(USER_IDS.owner, 'C'.repeat(60));
		const handler = modules['../src/routes/api/v1/events/+server.ts']!.GET!;
		const { event } = makeEvent({ method: 'GET', path: '/api/v1/events', auth });
		const response = await handler(event);
		const reader = response.body!.getReader();
		const decoder = new TextDecoder();
		const first = decoder.decode((await reader.read()).value);
		expect(first).toContain(': connected');
		expect(first).not.toContain('event: typing');
		await reader.cancel();
	});
});

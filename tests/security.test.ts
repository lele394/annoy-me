import { describe, expect, it } from 'vitest';
import { db } from '../src/lib/server/db/index.ts';
import { clientIp } from '../src/lib/server/guards.ts';
import { upsertSubscription } from '../src/lib/server/services/push.ts';
import { LIMITS, USER_IDS } from '../src/lib/shared/constants.ts';
import { isAllowedPushEndpoint } from '../src/lib/shared/push-endpoints.ts';
import { PushSubscribeSchema, PushUnsubscribeSchema } from '../src/lib/shared/schemas.ts';
import { authFor, seedPair } from './helpers.ts';

describe('push endpoint allowlist (SSRF guard)', () => {
	it('accepts real Web Push provider endpoints', () => {
		for (const url of [
			'https://fcm.googleapis.com/fcm/send/abc123:def',
			'https://updates.push.services.mozilla.com/wpush/v2/abc',
			'https://web.push.apple.com/QFabcdef',
			'https://wns2-par02p.notify.windows.com/w/?token=abc',
			'https://x.push.apple.com/abc'
		]) {
			expect(isAllowedPushEndpoint(url), url).toBe(true);
		}
	});

	it('rejects internal, non-https, spoofed and non-provider endpoints', () => {
		for (const url of [
			'http://fcm.googleapis.com/fcm/send/abc',
			'https://127.0.0.1/hook',
			'https://localhost:5185/chat',
			'https://169.254.169.254/latest/meta-data/',
			'https://[::1]/hook',
			'https://10.0.0.5/internal',
			'https://evil.example/hook',
			'https://fcm.googleapis.com.evil.example/x',
			'https://evilfcm.googleapis.com/x',
			'https://user:pass@fcm.googleapis.com/x',
			'https://fcm.googleapis.com:8443/x',
			'https://notify.windows.com.evil.example/x',
			'not a url',
			''
		]) {
			expect(isAllowedPushEndpoint(url), url).toBe(false);
		}
	});

	it('enforces the allowlist in PushSubscribeSchema but still lets clients unsubscribe old endpoints', () => {
		const keys = { p256dh: 'BOr6S8Yb0n0m2bYq0m8n9m3n5x7c9v1', auth: 'abcdefghijklmnop' };
		expect(PushSubscribeSchema.safeParse({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys }).success).toBe(true);
		expect(PushSubscribeSchema.safeParse({ endpoint: 'https://127.0.0.1:5185/x', keys }).success).toBe(false);
		expect(PushSubscribeSchema.safeParse({ endpoint: 'https://169.254.169.254/latest/meta-data', keys }).success).toBe(false);
		expect(PushSubscribeSchema.safeParse({ endpoint: 'http://fcm.googleapis.com/x', keys }).success).toBe(false);
		expect(PushUnsubscribeSchema.safeParse({ endpoint: 'https://old.example/endpoint' }).success).toBe(true);
	});

	it('rejects disallowed endpoints and caps subscriptions per user in upsertSubscription', () => {
		seedPair();
		const owner = authFor('owner');
		const keys = { p256dh: 'BOr6S8Yb0n0m2bYq0m8n9m3n5x7c9v1', auth: 'abcdefghijklmnop' };
		expect(() =>
			upsertSubscription(owner, { endpoint: 'https://127.0.0.1:5185/x', keys, userAgent: null })
		).toThrowError(/supported Web Push provider/);
		db().prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(USER_IDS.owner);
		for (let i = 0; i < LIMITS.maxPushSubscriptionsPerUser; i += 1) {
			upsertSubscription(owner, {
				endpoint: `https://fcm.googleapis.com/fcm/send/cap-${i}`,
				keys,
				userAgent: null
			});
		}
		// Updating an existing endpoint still works at the cap…
		expect(() =>
			upsertSubscription(owner, {
				endpoint: 'https://fcm.googleapis.com/fcm/send/cap-0',
				keys,
				userAgent: null
			})
		).not.toThrow();
		// …but a new endpoint is refused.
		expect(() =>
			upsertSubscription(owner, {
				endpoint: 'https://fcm.googleapis.com/fcm/send/one-too-many',
				keys,
				userAgent: null
			})
		).toThrowError(/Too many push subscriptions/);
		db().prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(USER_IDS.owner);
	});
});

describe('clientIp (rate-limit bucket source)', () => {
	function event(remote: string, cf?: string) {
		const headers: Record<string, string> = {};
		if (cf !== undefined) headers['cf-connecting-ip'] = cf;
		return {
			request: new Request('http://localhost/api/v1/auth/state', { headers }),
			getClientAddress: () => remote
		} as never;
	}

	it('uses Cloudflare client IP only from the local loopback tunnel', () => {
		expect(clientIp(event('127.0.0.1', '203.0.113.9'))).toBe('203.0.113.9');
		expect(clientIp(event('::1', '203.0.113.9'))).toBe('203.0.113.9');
		expect(clientIp(event('::ffff:127.0.0.1', '203.0.113.9'))).toBe('203.0.113.9');
	});

	it('ignores spoofed cf-connecting-ip from direct/LAN clients and validates the IP format', () => {
		expect(clientIp(event('10.0.0.5', '203.0.113.9'))).toBe('10.0.0.5');
		expect(clientIp(event('198.51.100.7', '203.0.113.9'))).toBe('198.51.100.7');
		expect(clientIp(event('127.0.0.1', 'not-an-ip'))).toBe('127.0.0.1');
		expect(clientIp(event('127.0.0.1'))).toBe('127.0.0.1');
	});
});

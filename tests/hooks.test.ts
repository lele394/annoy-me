import { beforeAll, describe, expect, it } from 'vitest';
import { handle } from '../src/hooks.server.ts';
import { db } from '../src/lib/server/db/index.ts';
import { seedPair } from './helpers.ts';
import { TEST_ORIGIN, errorBody, makeEvent, mintSession, type TestEventOptions } from './http-helpers.ts';

interface HandleResult {
	response: Response;
	resolved: boolean;
	seenAuth: { user: { role: string; id: string }; device: { id: string } } | null;
	cookieSets: Array<{ name: string; value: string | undefined; opts?: Record<string, unknown>; deleted?: boolean }>;
}

async function runHandle(opts: TestEventOptions = {}): Promise<HandleResult> {
	seedPair();
	const { event, cookieSets } = makeEvent(opts);
	let resolved = false;
	let seenAuth: HandleResult['seenAuth'] = null;
	const resolve = async (resolvedEvent: typeof event) => {
		resolved = true;
		seenAuth = resolvedEvent.locals.auth as HandleResult['seenAuth'];
		return new Response(JSON.stringify({ ok: true }), {
			status: 200,
			headers: { 'content-type': 'application/json' }
		});
	};
	const response = await (handle as unknown as (input: { event: typeof event; resolve: typeof resolve }) => Promise<Response>)({
		event,
		resolve
	});
	return { response, resolved, seenAuth, cookieSets };
}

const SECURITY_HEADERS: Array<[string, string]> = [
	['x-content-type-options', 'nosniff'],
	['referrer-policy', 'strict-origin-when-cross-origin'],
	['x-frame-options', 'DENY'],
	['cross-origin-opener-policy', 'same-origin'],
	['cross-origin-resource-policy', 'same-origin']
];

describe('hooks.server.ts — CSRF/origin guard for API mutations', () => {
	beforeAll(() => seedPair());

	it('rejects an API POST with no Origin header (403 forbidden) without calling resolve', async () => {
		const res = await runHandle({
			method: 'POST',
			path: '/api/v1/messages',
			rawBody: '{}',
			headers: { 'content-type': 'application/json' }
		});
		expect(res.resolved).toBe(false);
		expect(res.response.status).toBe(403);
		expect(errorBody(await res.response.json()).code).toBe('forbidden');
		for (const [name, value] of SECURITY_HEADERS) {
			expect(res.response.headers.get(name), name).toBe(value);
		}
	});

	it('rejects an API mutation from another origin', async () => {
		const res = await runHandle({
			method: 'DELETE',
			path: '/api/v1/devices/dev_x',
			headers: { origin: 'https://evil.example', 'content-type': 'application/json' }
		});
		expect(res.resolved).toBe(false);
		expect(res.response.status).toBe(403);
		expect(errorBody(await res.response.json()).code).toBe('forbidden');
	});

	it('rejects an allowed origin when the content type is not JSON or multipart', async () => {
		const res = await runHandle({
			method: 'POST',
			path: '/api/v1/messages',
			rawBody: '{}',
			headers: { origin: TEST_ORIGIN, 'content-type': 'text/plain' }
		});
		expect(res.resolved).toBe(false);
		expect(res.response.status).toBe(403);
	});

	it('allows same-origin JSON mutations, multipart mutations and all API GETs', async () => {
		const json = await runHandle({
			method: 'PATCH',
			path: '/api/v1/me',
			rawBody: '{}',
			headers: { origin: TEST_ORIGIN, 'content-type': 'application/json; charset=utf-8' }
		});
		expect(json.resolved).toBe(true);
		expect(json.response.status).toBe(200);

		const form = new FormData();
		form.set('kind', 'voice');
		const multipart = await runHandle({
			method: 'POST',
			path: '/api/v1/media',
			form,
			headers: { origin: TEST_ORIGIN }
		});
		expect(multipart.resolved).toBe(true);

		const get = await runHandle({ method: 'GET', path: '/api/v1/messages' });
		expect(get.resolved).toBe(true);
	});

	it('does not apply the API guard to non-API routes', async () => {
		const res = await runHandle({ method: 'POST', path: '/join', rawBody: 'x' });
		expect(res.resolved).toBe(true);
	});

	it('applies the security headers to every resolved response', async () => {
		const res = await runHandle({ method: 'GET', path: '/api/v1/health' });
		expect(res.response.status).toBe(200);
		for (const [name, value] of SECURITY_HEADERS) {
			expect(res.response.headers.get(name), name).toBe(value);
		}
		expect(res.response.headers.get('permissions-policy')).toContain('geolocation=(self)');
		expect(res.response.headers.get('permissions-policy')).toContain('microphone=(self)');
		// Not production: no HSTS in tests.
		expect(res.response.headers.get('strict-transport-security')).toBeNull();
	});
});

describe('hooks.server.ts — session resolution + sliding cookie', () => {
	beforeAll(() => seedPair());

	it('resolves a valid session cookie into event.locals.auth', async () => {
		const { token, auth } = mintSession('owner', 'Hook test device');
		const res = await runHandle({
			method: 'GET',
			path: '/api/v1/me',
			cookies: { session: token }
		});
		expect(res.resolved).toBe(true);
		expect(res.seenAuth?.user.role).toBe('owner');
		expect(res.seenAuth?.user.id).toBe(auth.user.id);
		expect(res.seenAuth?.device.id).toBe(auth.device.id);
	});

	it('leaves locals.auth null for missing, unknown and revoked session tokens', async () => {
		const missing = await runHandle({ method: 'GET', path: '/api/v1/me' });
		expect(missing.seenAuth).toBeNull();

		const unknown = await runHandle({
			method: 'GET',
			path: '/api/v1/me',
			cookies: { session: 'not-a-real-session-token' }
		});
		expect(unknown.seenAuth).toBeNull();

		const { token, auth } = mintSession('partner');
		db().prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').run(Date.now(), auth.sessionId);
		const revoked = await runHandle({
			method: 'GET',
			path: '/api/v1/me',
			cookies: { session: token }
		});
		expect(revoked.seenAuth).toBeNull();
	});

	it('re-issues the session cookie at most once a day (sliding lifetime) and refreshes last_used_at', async () => {
		const { token, auth } = mintSession('partner');
		const old = Date.now() - 10 * 24 * 60 * 60 * 1000;
		db().prepare('UPDATE sessions SET last_used_at = ? WHERE id = ?').run(old, auth.sessionId);

		const first = await runHandle({
			method: 'GET',
			path: '/api/v1/me',
			cookies: { session: token }
		});
		const issued = first.cookieSets.find((c) => c.name === 'session');
		expect(issued).toBeTruthy();
		expect(issued?.value).toBe(token);
		expect(issued?.opts).toMatchObject({ path: '/', httpOnly: true, sameSite: 'lax' });
		const row = db()
			.prepare('SELECT last_used_at FROM sessions WHERE id = ?')
			.get(auth.sessionId) as { last_used_at: number };
		expect(row.last_used_at).toBeGreaterThan(old + 1_000_000);

		const second = await runHandle({
			method: 'GET',
			path: '/api/v1/me',
			cookies: { session: token }
		});
		expect(second.cookieSets.find((c) => c.name === 'session')).toBeUndefined();
	});
});

import type { RequestEvent } from '@sveltejs/kit';
import { db } from '../src/lib/server/db/index.ts';
import { newToken, sha256hex } from '../src/lib/server/ids.ts';
import { resolveAccentColor } from '../src/lib/shared/accents.ts';
import type { AuthContext } from '../src/lib/server/services/auth.ts';
import type { Role } from '../src/lib/shared/types.ts';
import { OWNER, PARTNER, makeDevice, seedPair } from './helpers.ts';

/** The origin the test config expects (ORIGIN=http://localhost:5173 in tests/setup.ts). */
export const TEST_ORIGIN = 'http://localhost:5173';

export interface TestEventOptions {
	method?: string;
	path?: string;
	/** Signed-in caller for `event.locals.auth` (null / omitted = anonymous). */
	auth?: AuthContext | null;
	/** JSON request body (sets content-type: application/json). */
	json?: unknown;
	/** Raw request body string (caller supplies content-type in `headers`). */
	rawBody?: string;
	/** FormData body (sets multipart/form-data with boundary). */
	form?: FormData;
	headers?: Record<string, string>;
	params?: Record<string, string>;
	cookies?: Record<string, string>;
	ip?: string;
}

export interface CookieSet {
	name: string;
	value: string | undefined;
	opts?: Record<string, unknown>;
	deleted?: boolean;
}

/**
 * Build a minimal RequestEvent for calling route handlers directly (no HTTP server needed).
 * Also returns the in-memory cookie jar + a log of cookies set/deleted, so tests can assert on
 * session cookies and CSRF rejections.
 */
export function makeEvent(opts: TestEventOptions = {}): {
	event: RequestEvent;
	cookies: Map<string, string>;
	cookieSets: CookieSet[];
} {
	const method = (opts.method ?? 'GET').toUpperCase();
	const url = new URL(opts.path ?? '/api/v1/test', TEST_ORIGIN);
	const headers = new Headers(opts.headers ?? {});
	let body: BodyInit | undefined;
	if (opts.form) {
		body = opts.form;
	} else if (opts.rawBody !== undefined) {
		body = opts.rawBody;
	} else if (opts.json !== undefined) {
		body = JSON.stringify(opts.json);
		headers.set('content-type', 'application/json');
	}
	const hasBody = method !== 'GET' && method !== 'HEAD';
	const request = new Request(url, { method, headers, body: hasBody ? body : undefined });

	const cookieMap = new Map(Object.entries(opts.cookies ?? {}));
	const cookieSets: CookieSet[] = [];
	const cookies = {
		get: (name: string) => cookieMap.get(name),
		getAll: () => [...cookieMap].map(([name, value]) => ({ name, value })),
		set: (name: string, value: string, setOpts?: Record<string, unknown>) => {
			cookieMap.set(name, value);
			cookieSets.push({ name, value, opts: setOpts });
		},
		delete: (name: string, delOpts?: Record<string, unknown>) => {
			cookieMap.delete(name);
			cookieSets.push({ name, value: undefined, opts: delOpts, deleted: true });
		},
		serialize: (name: string, value: string) => `${name}=${value}`
	};

	const event = {
		url,
		request,
		params: opts.params ?? {},
		locals: { auth: opts.auth ?? null },
		cookies,
		platform: undefined,
		route: { id: null },
		isDataRequest: false,
		isSubRequest: false,
		isRemoteRequest: false,
		getClientAddress: () => opts.ip ?? '127.0.0.1',
		fetch,
		setHeaders: () => {},
		parent: async () => ({}),
		depends: () => {},
		untrack: <T>(fn: () => T) => fn()
	};
	return { event: event as unknown as RequestEvent, cookies: cookieMap, cookieSets };
}

export interface RouteResult {
	status: number;
	/** Parsed JSON body when the response is JSON, otherwise null. */
	body: unknown;
	headers: Headers;
	response: Response;
}

/** Invoke a route handler directly with a test event and decode a JSON response if present. */
export async function callRoute(
	handler: (event: RequestEvent) => Response | Promise<Response>,
	opts: TestEventOptions = {}
): Promise<RouteResult> {
	const { event } = makeEvent(opts);
	const response = await handler(event);
	const contentType = response.headers.get('content-type') ?? '';
	const body =
		contentType.includes('application/json') && response.status !== 204 ? await response.json() : null;
	return { status: response.status, body, headers: response.headers, response };
}

/** Type guard for the API error envelope `{ error: { code, message, details? } }`. */
export function errorBody(body: unknown): { code: string; message: string; details?: unknown } {
	const error = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)
		?.error;
	if (!error || typeof error.code !== 'string' || typeof error.message !== 'string') {
		throw new Error(`Expected an API error envelope, got: ${JSON.stringify(body)}`);
	}
	return { code: error.code, message: error.message, details: error.details };
}

/**
 * Create a device + a real, non-revoked session row for a role and return the raw cookie token
 * plus the matching AuthContext (so hooks/tests can authenticate through the real session lookup).
 */
export function mintSession(role: Role, deviceName = `${role} device`): { token: string; auth: AuthContext } {
	seedPair();
	const userId = role === 'owner' ? OWNER : PARTNER;
	const deviceId = makeDevice(userId, deviceName, 'other');
	const user = db()
		.prepare('SELECT id, role, display_name, accent_color FROM users WHERE role = ?')
		.get(role) as { id: string; role: Role; display_name: string; accent_color: string | null };
	const token = newToken();
	const sessionId = sha256hex(token);
	const now = Date.now();
	db()
		.prepare(
			'INSERT INTO sessions (id, user_id, device_id, created_at, last_used_at, expires_at) VALUES (?, ?, ?, ?, ?, 0)'
		)
		.run(sessionId, userId, deviceId, now, now);
	return {
		token,
		auth: {
			user: {
				id: user.id,
				role: user.role,
				displayName: user.display_name,
				accentColor: resolveAccentColor(user.role, user.accent_color)
			},
			device: { id: deviceId, name: deviceName, platform: 'other' },
			sessionId,
			token
		}
	};
}

import type { Handle } from '@sveltejs/kit/hooks';
import { config } from '#lib/server/config.ts';
import { ApiError, errorResponse } from '#lib/server/http.ts';
import { startJobs } from '#lib/server/jobs.ts';
import { logger } from '#lib/server/logger.ts';
import { resolveSession, setSessionCookie, sessionCookieName } from '#lib/server/services/auth.ts';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Is this `Origin` header allowed to call the API?
 * - Always: the configured ORIGIN (scheme + host + port).
 * - Development only: an origin whose host matches the Host the request actually arrived on.
 *   This is what makes phone testing over the LAN work (page at http://192.168.x.x:5173 while
 *   ORIGIN still says http://localhost:5173). Production stays strict to ORIGIN.
 */
function originAllowed(originHeader: string, requestHost: string | null): boolean {
	try {
		const parsed = new URL(originHeader);
		if (parsed.origin === new URL(config.origin).origin) return true;
		if (!config.isProd && requestHost && parsed.host === requestHost) return true;
		return false;
	} catch {
		return false;
	}
}

function safeHost(value: string): string | null {
	try {
		return new URL(value).host;
	} catch {
		return null;
	}
}

function applySecurityHeaders(response: Response): Response {
	const headers = response.headers;
	headers.set('X-Content-Type-Options', 'nosniff');
	// Sends only the origin (never the path) to cross-origin destinations. OSM's tile
	// policy expects a valid Referer; invite codes in /join/<code> are never leaked.
	headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	// microphone=(self) is required for voice messages (MediaRecorder / getUserMedia); microphone=()
	// makes the browser reject recording immediately without ever showing the permission prompt.
	headers.set('Permissions-Policy', 'geolocation=(self), camera=(self), microphone=(self), payment=(), usb=()');
	headers.set('Cross-Origin-Opener-Policy', 'same-origin');
	headers.set('Cross-Origin-Resource-Policy', 'same-origin');
	headers.set('X-Frame-Options', 'DENY');
	if (config.isProd) {
		headers.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
	}
	return response;
}

export const handle: Handle = async ({ event, resolve }) => {
	startJobs();

	const { pathname } = event.url;
	const method = event.request.method;

	// Cross-site request forgery guard for API mutations: JSON/multipart only + same-origin.
	if (pathname.startsWith('/api/') && MUTATING.has(method)) {
		const origin = event.request.headers.get('origin');
		const contentType = event.request.headers.get('content-type') ?? '';
		const isJson = contentType.toLowerCase().startsWith('application/json');
		const isMultipart = contentType.toLowerCase().startsWith('multipart/form-data');
		if (!origin || !originAllowed(origin, event.request.headers.get('host')) || (!isJson && !isMultipart)) {
			logger.warn('csrf_rejected', {
				path: pathname,
				hasOrigin: Boolean(origin),
				originHost: origin ? safeHost(origin) : null,
				requestHost: event.request.headers.get('host'),
				contentTypeOk: isJson || isMultipart
			});
			return applySecurityHeaders(
				errorResponse(
					new ApiError(
						403,
						'forbidden',
						"Request rejected as cross-origin. Open the app from the same address the server expects (ORIGIN in .env)."
					)
				)
			);
		}
	}

	const rawToken = event.cookies.get(sessionCookieName());
	const resolved = resolveSession(rawToken);
	if (resolved) {
		event.locals.auth = resolved.auth;
		if (resolved.extended) setSessionCookie(event.cookies, resolved.auth.token);
	} else {
		event.locals.auth = null;
	}

	const startedAt = Date.now();
	let response: Response;
	try {
		response = await resolve(event);
	} catch (err) {
		logger.error('unhandled_error', {
			path: pathname,
			method,
			error: err instanceof Error ? err.message : String(err)
		});
		throw err;
	}

	if (pathname.startsWith('/api/')) {
		logger.info('api', {
			method,
			path: pathname,
			status: response.status,
			ms: Date.now() - startedAt,
			role: resolved?.auth.user.role ?? 'anon'
		});
	}
	return applySecurityHeaders(response);
};

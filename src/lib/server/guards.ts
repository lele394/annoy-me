import { isIP } from 'node:net';
import type { RequestEvent } from '@sveltejs/kit';
import { ApiError } from './http';
import type { AuthContext } from './services/auth';

export function requireAuth(event: RequestEvent): AuthContext {
	const auth = event.locals.auth;
	if (!auth) throw new ApiError(401, 'unauthenticated', 'Sign in with your invite link.');
	return auth;
}

export function requireOwner(event: RequestEvent): AuthContext {
	const auth = requireAuth(event);
	if (auth.user.role !== 'owner') throw new ApiError(403, 'forbidden', 'Only the owner can do that.');
	return auth;
}

export function clientIp(event: RequestEvent): string {
	let remote = 'unknown';
	try {
		remote = event.getClientAddress();
	} catch {
		remote = 'unknown';
	}
	// Trust Cloudflare's client-IP header only when the request arrived through a local tunnel
	// (cloudflared connects from loopback). Direct LAN/remote clients cannot spoof the header to
	// get fresh rate-limit buckets; behind a remote reverse proxy use the proxy's own IP.
	const loopback =
		remote === '127.0.0.1' ||
		remote === '::1' ||
		remote === '::ffff:127.0.0.1' ||
		remote === '::ffff:7f00:1';
	const cf = event.request.headers.get('cf-connecting-ip')?.trim();
	if (loopback && cf && isIP(cf) !== 0) return cf;
	return remote;
}

export function parseSeq(value: string | undefined): number {
	const seq = Number(value);
	if (!Number.isInteger(seq) || seq < 1) throw new ApiError(404, 'not_found', 'Message not found.');
	return seq;
}

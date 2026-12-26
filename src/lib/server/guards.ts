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
	const cf = event.request.headers.get('cf-connecting-ip');
	if (cf) return cf;
	try {
		return event.getClientAddress();
	} catch {
		return 'unknown';
	}
}

export function parseSeq(value: string | undefined): number {
	const seq = Number(value);
	if (!Number.isInteger(seq) || seq < 1) throw new ApiError(404, 'not_found', 'Message not found.');
	return seq;
}

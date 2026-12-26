import { api, noContent } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { clearSessionCookie, revokeSession } from '#lib/server/services/auth.ts';

export const POST = api(async (event) => {
	const auth = requireAuth(event);
	revokeSession(auth.sessionId);
	clearSessionCookie(event.cookies);
	return noContent();
});

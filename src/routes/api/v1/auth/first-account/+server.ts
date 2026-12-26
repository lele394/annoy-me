import { api, json, parseJson } from '#lib/server/http.ts';
import { clientIp } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { registerFirstAccount, setSessionCookie } from '#lib/server/services/auth.ts';
import { FirstAccountSchema } from '#lib/shared/schemas.ts';

/**
 * Fresh install only: the first person creates user one's account and gets a 24-hour invite link
 * for user two in the response. Later calls → `409 already_claimed`.
 */
export const POST = api(async (event) => {
	checkRateLimit(`first-account:${clientIp(event)}`, 5, 60 * 60 * 1000);
	const input = await parseJson(event.request, FirstAccountSchema);
	const result = registerFirstAccount(input, event.request.headers.get('user-agent'));
	setSessionCookie(event.cookies, result.token);
	return json({ user: result.user, device: result.device, invite: result.invite }, 201);
});

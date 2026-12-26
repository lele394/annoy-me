import { api, json, parseJson } from '#lib/server/http.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { clientIp } from '#lib/server/guards.ts';
import { redeemInvite, setSessionCookie } from '#lib/server/services/auth.ts';
import { RedeemSchema } from '#lib/shared/schemas.ts';

export const POST = api(async (event) => {
	checkRateLimit(`redeem:${clientIp(event)}`, 10, 60 * 60 * 1000);
	const input = await parseJson(event.request, RedeemSchema);
	const result = redeemInvite(input, event.request.headers.get('user-agent'));
	setSessionCookie(event.cookies, result.token);
	return json({ user: result.user, device: result.device });
});

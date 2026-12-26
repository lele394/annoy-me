import { api, json } from '#lib/server/http.ts';
import { clientIp } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { previewInvite } from '#lib/server/services/auth.ts';

/** Public: lets the join page know whether a link is a first-time person invite or a device link. */
export const GET = api(async (event) => {
	checkRateLimit(`invite-preview:${clientIp(event)}`, 60, 60 * 60 * 1000);
	const code = event.url.searchParams.get('code') ?? '';
	return json(previewInvite(code));
});

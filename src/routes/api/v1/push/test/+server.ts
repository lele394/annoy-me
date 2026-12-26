import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { sendTestNotification } from '#lib/server/services/push.ts';

export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`push-test:${auth.user.id}`, 10, 60 * 60 * 1000);
	const result = await sendTestNotification(auth.user.id);
	return json(result);
});

import { api, json, noContent, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { removeSubscription, upsertSubscription } from '#lib/server/services/push.ts';
import { PushSubscribeSchema, PushUnsubscribeSchema } from '#lib/shared/schemas.ts';

export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`push-sub:${auth.user.id}`, 60, 60 * 60 * 1000);
	const input = await parseJson(event.request, PushSubscribeSchema);
	const result = upsertSubscription(auth, {
		endpoint: input.endpoint,
		keys: input.keys,
		platform: input.platform,
		userAgent: event.request.headers.get('user-agent')
	});
	return json(result, 201);
});

export const DELETE = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`push-sub:${auth.user.id}`, 60, 60 * 60 * 1000);
	const input = await parseJson(event.request, PushUnsubscribeSchema);
	removeSubscription(auth, input.endpoint);
	return noContent();
});

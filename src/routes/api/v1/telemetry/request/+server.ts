import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { sendLocationRequest } from '#lib/server/services/push.ts';

/** Ask the other person for a fresh location: pushes "{name} has requested a location update" to them. */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`location-request:${auth.user.id}`, 5, 60 * 1000);
	return json(await sendLocationRequest(auth));
});

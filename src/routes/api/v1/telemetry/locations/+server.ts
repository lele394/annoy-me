import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { deleteLocationHistory, insertLocationBatch } from '#lib/server/services/telemetry.ts';
import { LocationBatchSchema } from '#lib/shared/schemas.ts';

// Live-map location *history* (tracks) is gone — the app only keeps the latest spot per person.
export const POST = api(async (event) => {
	// Both people upload their own location samples.
	const auth = requireAuth(event);
	checkRateLimit(`telemetry:${auth.user.id}`, 120, 60 * 60 * 1000);
	const input = await parseJson(event.request, LocationBatchSchema);
	return json(insertLocationBatch(auth, input));
});

export const DELETE = api(async (event) => {
	// Deletes only the caller's own location history.
	const auth = requireAuth(event);
	const sharing = deleteLocationHistory(auth.user.id);
	return json({ sharing });
});

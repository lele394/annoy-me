import { api, json, noContent, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { deleteTrip, getTrip, updateTrip } from '#lib/server/services/trips.ts';
import { TripPatchSchema } from '#lib/shared/schemas.ts';

export const GET = api(async (event) => {
	const auth = requireAuth(event);
	return json({ trip: getTrip(auth, event.params.id ?? '') });
});

/** Edit the name and/or the free-form notes. Owner(s) only: creator of a personal trip, both on a duo trip. */
export const PATCH = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`trips:edit:${auth.user.id}`, 300, 60 * 60 * 1000);
	const input = await parseJson(event.request, TripPatchSchema);
	return json({ trip: updateTrip(auth, event.params.id ?? '', input) });
});

/** Delete a trip and all of its photos. Owner(s) only. */
export const DELETE = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`trips:delete:${auth.user.id}`, 60, 60 * 60 * 1000);
	await deleteTrip(auth, event.params.id ?? '');
	return noContent();
});

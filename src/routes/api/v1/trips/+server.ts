import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { createTrip, listTrips } from '#lib/server/services/trips.ts';
import { TripCreateSchema } from '#lib/shared/schemas.ts';

/** Every trip of the pair (newest first) — personal and duo trips are visible to both people. */
export const GET = api(async (event) => {
	const auth = requireAuth(event);
	return json({ trips: listTrips(auth) });
});

/** Create a trip: `{ title, kind: 'personal' | 'duo', notes? }`. The caller becomes its creator. */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`trips:create:${auth.user.id}`, 30, 60 * 60 * 1000);
	const input = await parseJson(event.request, TripCreateSchema);
	const trip = createTrip(auth, input);
	return json({ trip }, 201);
});

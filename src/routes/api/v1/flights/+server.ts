import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { createFlight, listFlights } from '#lib/server/services/flights.ts';
import { FlightCreateSchema } from '#lib/shared/schemas.ts';

/** All tracked + past flights for the signed-in pair (tracked first, then history newest first). */
export const GET = api(async (event) => {
	requireAuth(event);
	return json({ flights: listFlights() });
});

/**
 * Add a flight by number: looks up the route (adsbdb.com) + current live state (adsb.lol), stores
 * it in the flight database and returns `{ flight }` (with empty track). Up to 4 scheduled/active
 * flights may be tracked at once; `alreadyLanded: true` adds a history-only entry.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`flights:create:${auth.user.id}`, 120, 60 * 60 * 1000);
	const input = await parseJson(event.request, FlightCreateSchema);
	const flight = await createFlight(auth, input);
	return json({ flight }, 201);
});

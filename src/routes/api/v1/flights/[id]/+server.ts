import { api, json, noContent, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { deleteFlight, getFlightDetail, updateFlight } from '#lib/server/services/flights.ts';
import { FlightUpdateSchema } from '#lib/shared/schemas.ts';

/** One flight with its sampled ADS-B track (for the detail / map focus view). */
export const GET = api(async (event) => {
	requireAuth(event);
	return json({ flight: getFlightDetail(event.params.id ?? '') });
});

/** Edit departure date/time or manually set scheduled / active / landed. */
export const PATCH = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`flights:update:${auth.user.id}`, 120, 60 * 60 * 1000);
	const input = await parseJson(event.request, FlightUpdateSchema);
	return json({ flight: updateFlight(auth, event.params.id ?? '', input) });
});

/** Delete a flight and its sampled positions. Either person can remove a flight. */
export const DELETE = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`flights:delete:${auth.user.id}`, 120, 60 * 60 * 1000);
	deleteFlight(auth, event.params.id ?? '');
	return noContent();
});

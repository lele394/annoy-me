import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { listFlightsForMap } from '#lib/server/services/flights.ts';

/** Every flight with a thinned track for the all-flights map (colours are derived client-side). */
export const GET = api(async (event) => {
	requireAuth(event);
	return json({ flights: listFlightsForMap() });
});

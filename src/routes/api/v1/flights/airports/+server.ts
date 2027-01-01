import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { searchAirports } from '#lib/server/services/flight-airports.ts';

/** Search the bundled OurAirports dataset for manual origin/destination overrides. */
export const GET = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`flights:airports:${auth.user.id}`, 600, 60 * 60 * 1000);
	const q = (event.url.searchParams.get('q') ?? '').trim().slice(0, 60);
	if (!q) return json({ airports: [] });
	return json({ airports: searchAirports(q, 8) });
});

import { api, json, ApiError } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { lookupFlight } from '#lib/server/services/flights.ts';

/** Preview a flight number (adsbdb route + optional current adsb.lol live state) before adding it. */
export const GET = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`flights:lookup:${auth.user.id}`, 120, 60 * 60 * 1000);
	const raw = event.url.searchParams.get('number') ?? event.url.searchParams.get('flight') ?? '';
	if (!raw.trim()) {
		throw new ApiError(400, 'validation_error', 'Enter a flight number like BA117 or BAW117.');
	}
	const lookup = await lookupFlight(raw);
	return json({ lookup });
});

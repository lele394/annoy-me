import { api, json, ApiError } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { pollTrackedFlights } from '#lib/server/services/flights.ts';

function rateLimited(retryAfterSeconds: number | null): ApiError {
	const wait = Math.max(1, retryAfterSeconds ?? 60);
	return new ApiError(
		429,
		'flight_upstream_rate_limited',
		`Flight data provider rate limit reached — try again in ${wait} s.`,
		undefined,
		{ 'retry-after': String(wait) }
	);
}

/**
 * Ask for fresh live ADS-B positions now (throttled server-side; one batched callsign request covers
 * every tracked flight). Returns `{ polled, updated, flights, polledAt }`.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`flights:refresh:${auth.user.id}`, 120, 60 * 60 * 1000);
	const result = await pollTrackedFlights({ minIntervalMs: 20_000 });
	if (result.rateLimited) throw rateLimited(result.retryAfterSeconds);
	return json({
		polled: result.polled,
		updated: result.updated,
		flights: result.flights,
		polledAt: result.lastPolledAt
	});
});

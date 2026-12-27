import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { listTripMediaForHistory } from '#lib/server/services/trips.ts';

/**
 * Trip photos & videos for the History timeline (when the user's `includeTripMediaInTimeline`
 * setting is on): every item from every trip, newest taken first, with trip title/kind, media
 * info, taken date, location and favorite flag. Any signed-in member (all trips are pair-visible).
 */
export const GET = api(async (event) => {
	requireAuth(event);
	return json({ items: listTripMediaForHistory() });
});

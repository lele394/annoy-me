import { api, json, ApiError } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import {
	listTripMediaForHistoryPage,
	parseTripHistoryCursor
} from '#lib/server/services/trips.ts';

/**
 * Trip photos & videos for the History timeline (when the user's `includeTripMediaInTimeline`
 * setting is on): every item from every trip, newest taken first, with trip title/kind, media
 * info, taken date, location and favorite flag. Any signed-in member (all trips are pair-visible).
 *
 * Query: `limit` (1–200, default 50), `before` (keyset cursor from the previous page's
 * `nextCursor`), `likedBy=me|other|both` to keep only items liked by the caller, the other person
 * or both people (the timeline's two like filters; legacy `favorite=1` = `likedBy=me`).
 */
export const GET = api(async (event) => {
	const auth = requireAuth(event);
	const params = event.url.searchParams;
	const limitRaw = params.get('limit');
	let limit = 50;
	if (limitRaw !== null && limitRaw !== '') {
		limit = Number(limitRaw);
		if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
			throw new ApiError(400, 'validation_error', 'limit must be between 1 and 200.');
		}
	}
	const beforeRaw = params.get('before');
	let before: string | null = null;
	if (beforeRaw !== null && beforeRaw !== '') {
		if (!parseTripHistoryCursor(beforeRaw)) {
			throw new ApiError(400, 'validation_error', 'before must be a cursor returned by this endpoint.');
		}
		before = beforeRaw;
	}
	const likedByRaw = params.get('likedBy');
	let likedBy: 'me' | 'other' | 'both' | null = null;
	if (likedByRaw !== null && likedByRaw !== '') {
		if (likedByRaw !== 'me' && likedByRaw !== 'other' && likedByRaw !== 'both') {
			throw new ApiError(400, 'validation_error', 'likedBy must be "me", "other" or "both".');
		}
		likedBy = likedByRaw;
	}
	const favoriteRaw = params.get('favorite');
	if (likedBy === null && (favoriteRaw === '1' || favoriteRaw === 'true')) likedBy = 'me';
	return json(
		listTripMediaForHistoryPage({ limit, before, likedBy, viewerRole: auth.user.role })
	);
});

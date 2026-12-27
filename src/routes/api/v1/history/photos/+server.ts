import { api, json, ApiError } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { listPhotoHistory } from '#lib/server/services/messages.ts';

/**
 * Timeline + map data: every picture and drawing from both people, newest first, with the saved
 * location of pictures (drawings never carry one, so they only appear in the timeline).
 * `favorite=1` restricts the list to hearted items (timeline Favorites filter; `before` paging
 * works the same).
 */
export const GET = api(async (event) => {
	requireAuth(event);
	const beforeRaw = event.url.searchParams.get('before');
	const limitRaw = event.url.searchParams.get('limit');
	let before: number | undefined;
	if (beforeRaw !== null && beforeRaw !== '') {
		before = Number(beforeRaw);
		if (!Number.isInteger(before) || before < 1) {
			throw new ApiError(400, 'validation_error', 'before must be a positive message id.');
		}
	}
	let limit = 100;
	if (limitRaw !== null && limitRaw !== '') {
		limit = Number(limitRaw);
		if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
			throw new ApiError(400, 'validation_error', 'limit must be between 1 and 200.');
		}
	}
	const favoriteRaw = event.url.searchParams.get('favorite');
	const favoritesOnly = favoriteRaw === '1' || favoriteRaw === 'true';
	return json(listPhotoHistory({ before, limit, favoritesOnly }));
});

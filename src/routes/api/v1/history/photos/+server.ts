import { api, json, ApiError } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { listPhotoHistory } from '#lib/server/services/messages.ts';

/**
 * Timeline + map data: every picture, drawing and voice message from both people, newest first,
 * with both people's likes, the caller's own `favorite` flag and the saved location of pictures.
 * Drawings, videos and voice messages never carry a location, so they only appear in the timeline
 * (voice messages cannot be liked either).
 *
 * `likedBy=me|other|both` restricts the list to items liked by the caller, the other person, or
 * both people (timeline like filters; `before` paging works the same). The legacy `favorite=1`
 * parameter is an alias for `likedBy=me`.
 */
export const GET = api(async (event) => {
	const auth = requireAuth(event);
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
	const likedByRaw = event.url.searchParams.get('likedBy');
	let likedBy: 'me' | 'other' | 'both' | null = null;
	if (likedByRaw !== null && likedByRaw !== '') {
		if (likedByRaw !== 'me' && likedByRaw !== 'other' && likedByRaw !== 'both') {
			throw new ApiError(400, 'validation_error', 'likedBy must be "me", "other" or "both".');
		}
		likedBy = likedByRaw;
	}
	const favoriteRaw = event.url.searchParams.get('favorite');
	if (likedBy === null && (favoriteRaw === '1' || favoriteRaw === 'true')) likedBy = 'me';
	return json(listPhotoHistory({ before, limit, likedBy, viewerRole: auth.user.role }));
});

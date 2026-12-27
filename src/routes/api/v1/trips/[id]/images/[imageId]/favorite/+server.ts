import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { setTripImageFavorite } from '#lib/server/services/trips.ts';
import { FavoritePatchSchema } from '#lib/shared/schemas.ts';

/**
 * Heart / unheart one trip photo or video (`{ favorite: boolean }`). Any signed-in member;
 * favorites are shared pair state. Returns the updated TripImage.
 */
export const PATCH = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`favorite:${auth.user.id}`, 600, 60 * 60 * 1000);
	const input = await parseJson(event.request, FavoritePatchSchema);
	const image = setTripImageFavorite(
		auth,
		event.params.id ?? '',
		event.params.imageId ?? '',
		input.favorite
	);
	return json({ image });
});

import { api, json, parseJson } from '#lib/server/http.ts';
import { parseSeq, requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { setMessageFavorite } from '#lib/server/services/messages.ts';
import { FavoritePatchSchema } from '#lib/shared/schemas.ts';

/**
 * Heart / unheart a picture or drawing message (`{ favorite: boolean }`). Any signed-in member;
 * favorites are shared pair state. Quiet notes and notifications cannot be favorited (400).
 */
export const PATCH = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`favorite:${auth.user.id}`, 600, 60 * 60 * 1000);
	const seq = parseSeq(event.params.seq);
	const input = await parseJson(event.request, FavoritePatchSchema);
	return json({ message: setMessageFavorite(auth, seq, input.favorite) });
});

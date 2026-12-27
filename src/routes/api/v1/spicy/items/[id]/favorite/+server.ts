import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { setSpicyItemFavorite } from '#lib/server/services/spicy.ts';
import { FavoritePatchSchema } from '#lib/shared/schemas.ts';

/**
 * Flame / unflame one Spicy picture (`{ favorite: boolean }`). Any signed-in member; each person's
 * like is their own (both people's likes are returned so the timeline can filter by them). The
 * like is metadata only — the picture itself stays ciphertext.
 */
export const PATCH = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`spicy:favorite:${auth.user.id}`, 600, 60 * 60 * 1000);
	const input = await parseJson(event.request, FavoritePatchSchema);
	return json({ item: setSpicyItemFavorite(auth, event.params.id ?? '', input.favorite) });
});

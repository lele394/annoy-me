import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { setSpicyItemRating } from '#lib/server/services/spicy.ts';
import { SpicyRatingPatchSchema } from '#lib/shared/schemas.ts';

/**
 * Grade one Spicy picture's spiciness (`{ rating: 0..5 }`, whole number). Only the person who did
 * NOT add the picture can rate it — the uploader gets `403 forbidden` for their own picture. The
 * rating is metadata only; the picture stays ciphertext.
 */
export const PATCH = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`spicy:rating:${auth.user.id}`, 600, 60 * 60 * 1000);
	const input = await parseJson(event.request, SpicyRatingPatchSchema);
	return json({ item: setSpicyItemRating(auth, event.params.id ?? '', input.rating) });
});

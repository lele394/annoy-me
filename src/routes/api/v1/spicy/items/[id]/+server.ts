import { api, noContent } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { deleteSpicyItem } from '#lib/server/services/spicy.ts';

/** Delete one encrypted Spicy picture (either person can) + its ciphertext files. */
export const DELETE = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`spicy:delete:${auth.user.id}`, 600, 60 * 60 * 1000);
	await deleteSpicyItem(event.params.id ?? '');
	return noContent();
});

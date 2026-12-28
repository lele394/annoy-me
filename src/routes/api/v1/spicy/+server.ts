import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { clearSpicyContent } from '#lib/server/services/spicy.ts';

/**
 * Erase every Spicy item and note + their ciphertext files for both people. The shared E2E key
 * material (master password) is managed in Settings → E2E Encryption and is shared with Chat, so
 * it stays untouched. Either signed-in member can do this after explicit confirmation.
 */
export const DELETE = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`spicy:reset:${auth.user.id}`, 10, 60 * 60 * 1000);
	return json({ removed: await clearSpicyContent() });
});

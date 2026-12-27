import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { resetSpicy } from '#lib/server/services/spicy.ts';

/**
 * Erase everything in Spicy for both people: encrypted pictures + files, encrypted notes and the
 * master-key material (migration `0012_spicy.sql`). Either signed-in member can do this after the
 * explicit confirmation in Settings. The master password itself is never known to the server.
 */
export const DELETE = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`spicy:reset:${auth.user.id}`, 10, 60 * 60 * 1000);
	return json({ removed: await resetSpicy() });
});

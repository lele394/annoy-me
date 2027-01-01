import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { resignGame } from '#lib/server/services/games.ts';

/** End the active game early — the other person wins. */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`games:resign:${auth.user.id}`, 120, 60 * 60 * 1000);
	return json({ game: resignGame(auth, event.params.id ?? '') });
});

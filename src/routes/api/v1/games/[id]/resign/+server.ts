import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { getGameState, resignGame } from '#lib/server/services/games.ts';

/** End the active game early — the other person wins (any open switch vote is cancelled). */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`games:resign:${auth.user.id}`, 120, 60 * 60 * 1000);
	resignGame(auth, event.params.id ?? '');
	return json(getGameState(auth));
});

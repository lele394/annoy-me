import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { getGameState } from '#lib/server/services/games.ts';

/**
 * The current mini-game for the signed-in person, redacted for their side: the active game, or
 * (when none is active) the latest finished game so an open game sheet can show the result, plus
 * any open switch vote.
 */
export const GET = api(async (event) => {
	const auth = requireAuth(event);
	return json(getGameState(auth));
});

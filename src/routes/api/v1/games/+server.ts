import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { createGame, getGameState } from '#lib/server/services/games.ts';
import { GameCreateSchema } from '#lib/shared/schemas.ts';

/**
 * Start a new game from the library. Only allowed when no game is active — while a game is
 * running, use POST /games/{id}/vote to offer a switch. Sends the challenge push.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`games:create:${auth.user.id}`, 120, 60 * 60 * 1000);
	const input = await parseJson(event.request, GameCreateSchema);
	createGame(auth, input.gameId);
	return json(getGameState(auth), 201);
});

import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { getGameState, submitGameMove } from '#lib/server/services/games.ts';
import { GameMoveSchema } from '#lib/shared/schemas.ts';

/** Apply one move to the active game; illegal moves return 400 invalid_move with a friendly reason. */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`games:move:${auth.user.id}`, 1800, 60 * 60 * 1000);
	const input = await parseJson(event.request, GameMoveSchema);
	submitGameMove(auth, event.params.id ?? '', input.move);
	return json(getGameState(auth));
});

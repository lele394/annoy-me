import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { createGame } from '#lib/server/services/games.ts';
import { GameCreateSchema } from '#lib/shared/schemas.ts';

/** Start a new game from the library; the previous active game (if any) is abandoned. */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`games:create:${auth.user.id}`, 120, 60 * 60 * 1000);
	const input = await parseJson(event.request, GameCreateSchema);
	return json({ game: createGame(auth, input.gameId) }, 201);
});

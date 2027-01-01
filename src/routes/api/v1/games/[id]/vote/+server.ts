import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { createGameVote } from '#lib/server/services/games.ts';
import { GameVoteCreateSchema } from '#lib/shared/schemas.ts';

/**
 * Offer to stop the active game and start `gameId` (body `{ gameId }`). The other person must
 * accept; a new offer replaces any open one. Sends the "offered to switch game" push.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`games:vote:${auth.user.id}`, 240, 60 * 60 * 1000);
	const input = await parseJson(event.request, GameVoteCreateSchema);
	return json(createGameVote(auth, event.params.id ?? '', input.gameId));
});

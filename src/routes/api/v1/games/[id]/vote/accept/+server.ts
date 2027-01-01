import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { acceptGameVote } from '#lib/server/services/games.ts';

/**
 * Accept the open switch vote (only the other person, never the proposer): the running game is
 * abandoned, the proposed game starts, and the challenge push goes to the proposer.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`games:vote:${auth.user.id}`, 240, 60 * 60 * 1000);
	return json(acceptGameVote(auth, event.params.id ?? ''));
});

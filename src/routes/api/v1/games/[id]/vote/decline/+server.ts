import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { declineGameVote } from '#lib/server/services/games.ts';

/**
 * Decline someone else's switch offer, or cancel your own open offer (`POST`, no body needed).
 * The active game keeps running untouched and the vote disappears for both people.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`games:vote:${auth.user.id}`, 240, 60 * 60 * 1000);
	return json(declineGameVote(auth, event.params.id ?? ''));
});

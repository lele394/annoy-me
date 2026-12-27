import { api, json, noContent, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { clearCountdown, getCountdown, setCountdown } from '#lib/server/services/countdown.ts';
import { CountdownSetSchema } from '#lib/shared/schemas.ts';

/** The pair's shared "until we see each other again" countdown (both people see the same one). */
export const GET = api(async (event) => {
	requireAuth(event);
	return json({ countdown: getCountdown(), serverTime: new Date().toISOString() });
});

/** Set or edit the countdown (future ISO target + optional label). Either person can. */
export const PUT = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`countdown:set:${auth.user.id}`, 120, 60 * 60 * 1000);
	const input = await parseJson(event.request, CountdownSetSchema);
	return json({
		countdown: setCountdown(auth, input),
		serverTime: new Date().toISOString()
	});
});

/** Clear the countdown for both people. */
export const DELETE = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`countdown:clear:${auth.user.id}`, 120, 60 * 60 * 1000);
	clearCountdown();
	return noContent();
});

import { api, json, noContent, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { deleteSpicyNote, updateSpicyNote } from '#lib/server/services/spicy.ts';
import { SpicyNoteBodySchema } from '#lib/shared/schemas.ts';

/** Edit a shared Spicy note: the client sends a freshly encrypted body (either person can). */
export const PATCH = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`spicy:note:edit:${auth.user.id}`, 300, 60 * 60 * 1000);
	const input = await parseJson(event.request, SpicyNoteBodySchema);
	return json({ note: updateSpicyNote(auth, event.params.id ?? '', input.body) });
});

/** Delete a shared Spicy note (either person can). */
export const DELETE = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`spicy:note:delete:${auth.user.id}`, 300, 60 * 60 * 1000);
	deleteSpicyNote(event.params.id ?? '');
	return noContent();
});

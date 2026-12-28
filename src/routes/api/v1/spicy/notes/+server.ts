import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { createSpicyNote, listSpicyNotes } from '#lib/server/services/spicy.ts';
import { SpicyNoteBodySchema } from '#lib/shared/schemas.ts';

/** Every shared Spicy note, newest first — each `body` is still ciphertext (base64). */
export const GET = api(async (event) => {
	requireAuth(event);
	return json({ notes: listSpicyNotes() });
});

/** Create a shared Spicy note from its encrypted body (sends a content-free "Something spicy happened 🔥" push). */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`spicy:notes:${auth.user.id}`, 300, 60 * 60 * 1000);
	const input = await parseJson(event.request, SpicyNoteBodySchema);
	return json({ note: createSpicyNote(auth, input.body) }, 201);
});

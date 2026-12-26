import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { markRead } from '#lib/server/services/messages.ts';
import { ReadSchema } from '#lib/shared/schemas.ts';

export const POST = api(async (event) => {
	// Both people can mark the other's messages as read now.
	const auth = requireAuth(event);
	const input = await parseJson(event.request, ReadSchema);
	return json(markRead(auth, input.upTo));
});

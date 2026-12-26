import { api, json, noContent, ApiError } from '#lib/server/http.ts';
import { parseSeq, requireAuth } from '#lib/server/guards.ts';
import { deleteMessage, getMessageFor } from '#lib/server/services/messages.ts';

export const GET = api(async (event) => {
	const auth = requireAuth(event);
	const seq = parseSeq(event.params.seq);
	const message = getMessageFor(auth, seq);
	if (!message) throw new ApiError(404, 'not_found', 'Message not found.');
	return json({ message });
});

export const DELETE = api(async (event) => {
	const auth = requireAuth(event);
	const seq = parseSeq(event.params.seq);
	await deleteMessage(auth, seq);
	return noContent();
});

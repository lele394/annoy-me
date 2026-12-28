import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { ackChatEnvelopes } from '#lib/server/services/chat.ts';
import { ChatAckSchema } from '#lib/shared/schemas.ts';

/**
 * Acknowledge that this device has stored the listed envelopes locally (decrypted + media blobs
 * saved in IndexedDB). Once every active device of both people has acknowledged an envelope, the
 * server deletes it and its relay blobs.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`chat:ack:${auth.user.id}`, 1200, 60 * 60 * 1000);
	const input = await parseJson(event.request, ChatAckSchema);
	return json(await ackChatEnvelopes(auth, input.ids));
});

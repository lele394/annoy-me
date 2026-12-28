import { api, json, parseJson, ApiError } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { createChatEnvelope, listChatEnvelopes } from '#lib/server/services/chat.ts';
import { LIMITS } from '#lib/shared/constants.ts';
import { ChatEnvelopeCreateSchema } from '#lib/shared/schemas.ts';

/**
 * List encrypted Chat envelopes waiting for this device (oldest first, at most 100 per call).
 * Only opaque ciphertext + blob ids are returned; the server cannot read any message content.
 */
export const GET = api(async (event) => {
	const auth = requireAuth(event);
	const params = event.url.searchParams;
	const limitRaw = params.get('limit');
	let limit: number = LIMITS.chatPageDefault;
	if (limitRaw !== null && limitRaw !== '') {
		limit = Number(limitRaw);
		if (!Number.isInteger(limit) || limit < 1 || limit > LIMITS.chatPageMax) {
			throw new ApiError(400, 'validation_error', `limit must be between 1 and ${LIMITS.chatPageMax}.`);
		}
	}
	const afterRaw = params.get('after');
	let afterSeq: number | undefined;
	if (afterRaw !== null && afterRaw !== '') {
		afterSeq = Number(afterRaw);
		if (!Number.isInteger(afterSeq) || afterSeq < 0) {
			throw new ApiError(400, 'validation_error', 'after must be a non-negative envelope sequence.');
		}
	}
	return json(listChatEnvelopes(auth, { limit, afterSeq }));
});

/**
 * Relay one encrypted Chat envelope (`{ id, ciphertext, blobIds }`). The sender device gets an
 * immediate receipt; the envelope + blobs are deleted once every active device has acknowledged.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`chat:envelope:${auth.user.id}`, 1200, 60 * 60 * 1000);
	const input = await parseJson(event.request, ChatEnvelopeCreateSchema);
	const result = await createChatEnvelope(auth, {
		id: input.id,
		ciphertext: Buffer.from(input.ciphertext, 'base64'),
		blobIds: input.blobIds,
		preview: input.preview ?? null
	});
	return json({ envelope: result }, result.replayed ? 200 : 201);
});

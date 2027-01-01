import { api, json, ApiError, assertDeclaredBodyFits, parseMultipartForm } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { createChatBlob } from '#lib/server/services/chat.ts';
import { LIMITS } from '#lib/shared/constants.ts';

/**
 * Upload one encrypted Chat relay blob as multipart/form-data field `file` (photo/video/poster/voice
 * ciphertext produced on the device, ≤ 61 MB). The bytes are stored untouched in DATA_DIR/chat and
 * referenced by a later encrypted envelope. The server never sniffs or decodes them.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`chat:blob:${auth.user.id}`, 300, 60 * 60 * 1000);
	const maxMb = Math.round(LIMITS.chatMaxBlobBytes / (1024 * 1024));
	assertDeclaredBodyFits(
		event.request,
		LIMITS.chatMaxBlobBytes + LIMITS.multipartOverheadBytes,
		`That encrypted chat file is too large (max ${maxMb} MB).`
	);
	const form = await parseMultipartForm(
		event.request,
		'Send the encrypted file as multipart/form-data in a field named "file".'
	);
	const file = form.get('file');
	if (!(file instanceof File)) {
		throw new ApiError(400, 'validation_error', 'No encrypted file was uploaded.');
	}
	if (file.size > LIMITS.chatMaxBlobBytes) {
		const mb = Math.round(LIMITS.chatMaxBlobBytes / (1024 * 1024));
		throw new ApiError(413, 'payload_too_large', `That encrypted chat file is too large (max ${mb} MB).`);
	}
	const buffer = Buffer.from(await file.arrayBuffer());
	const blob = await createChatBlob(auth, buffer);
	return json({ blob }, 201);
});

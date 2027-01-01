import { api, json, ApiError, assertDeclaredBodyFits, parseMultipartForm } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { createSticker, listStickers } from '#lib/server/services/stickers.ts';
import { LIMITS } from '#lib/shared/constants.ts';

/**
 * The signed-in person's own sticker collection (never the other person's). Metadata only — each
 * image is fetched separately from `GET /api/v1/stickers/{id}` and cached on the device.
 */
export const GET = api(async (event) => {
	const auth = requireAuth(event);
	return json({ stickers: listStickers(auth.user.id) });
});

/**
 * Add one sticker as multipart/form-data field `file`: a JPEG, PNG or WebP image (the app sends
 * the already-cropped/compressed zone, ≤ 512 px; anything larger is normalised again). The server
 * stores a static WebP (longest side ≤ 512 px, metadata stripped, transparency kept) under
 * DATA_DIR/stickers/<role>/ and returns its metadata.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`stickers:upload:${auth.user.id}`, LIMITS.stickerUploadsPerHour, 60 * 60 * 1000);
	assertDeclaredBodyFits(
		event.request,
		LIMITS.stickerMaxUploadBytes + LIMITS.multipartOverheadBytes,
		'That sticker image is too large.'
	);
	const form = await parseMultipartForm(
		event.request,
		'Send the sticker as multipart/form-data in a field named "file".'
	);
	const file = form.get('file');
	if (!(file instanceof File)) {
		throw new ApiError(400, 'validation_error', 'No sticker image was uploaded.');
	}
	if (file.size > LIMITS.stickerMaxUploadBytes) {
		const mb = (LIMITS.stickerMaxUploadBytes / (1024 * 1024)).toFixed(0);
		throw new ApiError(413, 'payload_too_large', `That sticker image is too large (max ${mb} MB).`);
	}
	const buffer = Buffer.from(await file.arrayBuffer());
	const sticker = await createSticker(auth, buffer);
	return json({ sticker }, 201);
});

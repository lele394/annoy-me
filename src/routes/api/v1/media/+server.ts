import { api, json, ApiError } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { createMediaFromUpload } from '#lib/server/services/media.ts';
import { LIMITS } from '#lib/shared/constants.ts';

export const POST = api(async (event) => {
	const auth = requireAuth(event);
	// Generous enough for adding a batch of trip photos at once; still bounded per hour.
	checkRateLimit(`media:${auth.user.id}`, 120, 60 * 60 * 1000);
	let form: FormData;
	try {
		form = await event.request.formData();
	} catch {
		throw new ApiError(400, 'validation_error', 'Send the image as multipart/form-data in a field named "file".');
	}
	const file = form.get('file');
	if (!(file instanceof File)) {
		throw new ApiError(400, 'validation_error', 'No image was uploaded.');
	}
	if (file.size > LIMITS.maxUploadBytes) {
		throw new ApiError(413, 'payload_too_large', 'That image is too large.');
	}
	const buffer = Buffer.from(await file.arrayBuffer());
	const media = await createMediaFromUpload(buffer, auth.user.id);
	return json({ media }, 201);
});

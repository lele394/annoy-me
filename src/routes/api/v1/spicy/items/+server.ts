import { api, json, ApiError } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import {
	createSpicyItem,
	listSpicyItems,
	parseSpicyItemCursor
} from '#lib/server/services/spicy.ts';
import { LIMITS } from '#lib/shared/constants.ts';

/**
 * List encrypted Spicy pictures, newest first. Query: `limit` (1–100, default 50), `before` (the
 * `nextCursor` of the previous page). The response contains only ids, uploader role, timestamps and
 * ciphertext sizes — captions and image data live inside encrypted blobs fetched separately.
 */
export const GET = api(async (event) => {
	requireAuth(event);
	const params = event.url.searchParams;
	const limitRaw = params.get('limit');
	let limit: number = LIMITS.spicyPageDefault;
	if (limitRaw !== null && limitRaw !== '') {
		limit = Number(limitRaw);
		if (!Number.isInteger(limit) || limit < 1 || limit > LIMITS.spicyPageMax) {
			throw new ApiError(
				400,
				'validation_error',
				`limit must be between 1 and ${LIMITS.spicyPageMax}.`
			);
		}
	}
	const beforeRaw = params.get('before');
	let before: string | null = null;
	if (beforeRaw !== null && beforeRaw !== '') {
		if (!parseSpicyItemCursor(beforeRaw)) {
			throw new ApiError(400, 'validation_error', 'before must be a cursor returned by this endpoint.');
		}
		before = beforeRaw;
	}
	return json(listSpicyItems({ limit, before }));
});

/**
 * Upload one encrypted picture as multipart/form-data with three ciphertext fields:
 * `full` (encrypted image), `thumb` (encrypted thumbnail) and `meta` (encrypted JSON metadata).
 * The server stores the bytes untouched in DATA_DIR/spicy — it never decodes or inspects them.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`spicy:upload:${auth.user.id}`, 240, 60 * 60 * 1000);
	let form: FormData;
	try {
		form = await event.request.formData();
	} catch {
		throw new ApiError(
			400,
			'validation_error',
			'Send the encrypted picture as multipart/form-data fields "full", "thumb" and "meta".'
		);
	}
	const full = form.get('full');
	const thumb = form.get('thumb');
	const meta = form.get('meta');
	if (!(full instanceof File) || !(thumb instanceof File) || !(meta instanceof File)) {
		throw new ApiError(400, 'validation_error', 'Send the encrypted fields "full", "thumb" and "meta".');
	}
	if (full.size > LIMITS.spicyMaxFullBytes) {
		throw new ApiError(413, 'payload_too_large', 'That encrypted picture is too large.');
	}
	if (thumb.size > LIMITS.spicyMaxThumbBytes) {
		throw new ApiError(413, 'payload_too_large', 'That encrypted thumbnail is too large.');
	}
	if (meta.size > LIMITS.spicyMaxMetaBytes) {
		throw new ApiError(413, 'payload_too_large', 'That encrypted metadata is too large.');
	}
	const item = await createSpicyItem(auth, {
		full: Buffer.from(await full.arrayBuffer()),
		thumb: Buffer.from(await thumb.arrayBuffer()),
		meta: Buffer.from(await meta.arrayBuffer())
	});
	return json({ item }, 201);
});

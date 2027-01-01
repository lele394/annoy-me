import { api, json, ApiError, assertDeclaredBodyFits, parseMultipartForm } from '#lib/server/http.ts';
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
 * `nextCursor` of the previous page) and `likedBy=me|other|both` (timeline like filters: liked by
 * the caller, the other person, or both people; the legacy `favorite=1` is an alias for `me`).
 * The response contains only ids, uploader role, timestamps, ciphertext sizes, both people's
 * likes (`likes`) and the caller's own like (`favorite`) — captions and image data live inside
 * encrypted blobs fetched separately.
 */
export const GET = api(async (event) => {
	const auth = requireAuth(event);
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
	const likedByRaw = params.get('likedBy');
	let likedBy: 'me' | 'other' | 'both' | null = null;
	if (likedByRaw !== null && likedByRaw !== '') {
		if (likedByRaw !== 'me' && likedByRaw !== 'other' && likedByRaw !== 'both') {
			throw new ApiError(400, 'validation_error', 'likedBy must be "me", "other" or "both".');
		}
		likedBy = likedByRaw;
	}
	const favoriteRaw = params.get('favorite');
	const favoritesOnly = likedBy === null && (favoriteRaw === '1' || favoriteRaw === 'true');
	return json(
		listSpicyItems({
			limit,
			before,
			viewerRole: auth.user.role,
			likedBy,
			favoritesOnly
		})
	);
});

/**
 * Upload one encrypted timeline item (photo or video) as multipart/form-data with three
 * ciphertext fields: `full` (encrypted photo/video, up to the video-sized hard cap),
 * `thumb` (encrypted thumbnail or video poster) and `meta` (encrypted JSON metadata, which says
 * whether it is a photo or a video). The server stores the bytes untouched in DATA_DIR/spicy —
 * it never decodes, sniffs or inspects them and cannot tell photos from videos.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`spicy:upload:${auth.user.id}`, 240, 60 * 60 * 1000);
	assertDeclaredBodyFits(
		event.request,
		LIMITS.spicyMaxFullPartBytes + LIMITS.spicyMaxThumbBytes + LIMITS.spicyMaxMetaBytes + LIMITS.multipartOverheadBytes,
		'That encrypted upload is too large.'
	);
	const form = await parseMultipartForm(
		event.request,
		'Send the encrypted item as multipart/form-data fields "full", "thumb" and "meta".'
	);
	const full = form.get('full');
	const thumb = form.get('thumb');
	const meta = form.get('meta');
	if (!(full instanceof File) || !(thumb instanceof File) || !(meta instanceof File)) {
		throw new ApiError(400, 'validation_error', 'Send the encrypted fields "full", "thumb" and "meta".');
	}
	if (full.size > LIMITS.spicyMaxFullPartBytes) {
		throw new ApiError(413, 'payload_too_large', 'That encrypted file is too large.');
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

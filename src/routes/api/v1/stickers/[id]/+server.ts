import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { readSticker, updateSticker } from '#lib/server/services/stickers.ts';
import { LIMITS } from '#lib/shared/constants.ts';
import { StickerPatchSchema } from '#lib/shared/schemas.ts';

/**
 * Serve one sticker image to its owner only (authenticated session of the same person). The
 * partner gets the same 404 as for an unknown id. Responses are `no-store`: devices keep their own
 * offline copy in IndexedDB instead of relying on the browser HTTP cache.
 */
export const GET = api(async (event) => {
	const auth = requireAuth(event);
	const { data, mime } = await readSticker(auth, event.params.id ?? '');
	return new Response(new Uint8Array(data), {
		status: 200,
		headers: {
			'content-type': mime,
			'content-length': String(data.length),
			'content-disposition': 'inline',
			'cache-control': 'no-store',
			'x-content-type-options': 'nosniff'
		}
	});
});

/**
 * Apply a picker action to one of the caller's own stickers:
 *  - `{ action: "use" }` → bump `lastUsedAt` (latest-use order);
 *  - `{ action: "pin" }` → pin (favorite) to the top;
 *  - `{ action: "unpin" }` → release the pin back to its latest-use position.
 * Returns the updated sticker metadata so every device can re-sort.
 */
export const PATCH = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`stickers:action:${auth.user.id}`, LIMITS.stickerActionsPerHour, 60 * 60 * 1000);
	const input = await parseJson(event.request, StickerPatchSchema);
	const sticker = updateSticker(auth, event.params.id ?? '', input.action);
	return json({ sticker });
});

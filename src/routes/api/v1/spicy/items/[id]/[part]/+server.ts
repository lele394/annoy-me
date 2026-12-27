import { api, ApiError } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { readSpicyItemPart } from '#lib/server/services/spicy.ts';
import type { SpicyItemPart } from '#lib/shared/types.ts';

function parsePart(raw: string | undefined): SpicyItemPart {
	if (raw === 'full' || raw === 'thumb' || raw === 'meta') return raw;
	throw new ApiError(404, 'not_found', 'Spicy item not found.');
}

/**
 * Fetch one ciphertext part of a Spicy picture (`full`, `thumb` or `meta`) for any signed-in
 * member. Always returned as opaque `application/octet-stream` with `no-store` and an attachment
 * disposition — the server never presents it as an image and browsers/proxies must not cache it.
 * Decryption happens only in the app on the device.
 */
export const GET = api(async (event) => {
	requireAuth(event);
	const part = parsePart(event.params.part);
	const { data } = await readSpicyItemPart(event.params.id ?? '', part);
	return new Response(new Uint8Array(data), {
		status: 200,
		headers: {
			'content-type': 'application/octet-stream',
			'content-length': String(data.length),
			'content-disposition': 'attachment',
			'cache-control': 'private, no-store',
			'x-content-type-options': 'nosniff'
		}
	});
});

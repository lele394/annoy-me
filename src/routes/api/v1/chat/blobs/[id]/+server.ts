import { api, ApiError } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { readChatBlob } from '#lib/server/services/chat.ts';

/**
 * Fetch one encrypted Chat relay blob for any signed-in pair member. Always returned as opaque
 * `application/octet-stream` with `no-store` and an attachment disposition; never sniffed, never
 * presented as media. Decryption happens only in the app on the receiving device.
 */
export const GET = api(async (event) => {
	requireAuth(event);
	const id = event.params.id ?? '';
	if (!id || !/^chb_[A-Za-z0-9_-]{8,64}$/.test(id)) {
		throw new ApiError(404, 'not_found', 'Chat blob not found.');
	}
	const data = await readChatBlob(id);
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

import fs from 'node:fs/promises';
import { api, ApiError } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { getMediaRow, mediaFilePath } from '#lib/server/services/media.ts';

export const GET = api(async (event) => {
	// Both people are part of the same private pair now, so any signed-in member may view a
	// picture (owner's pictures show up in the partner's history/map too). Anonymous → 401.
	requireAuth(event);
	const id = event.params.id;
	if (!id) throw new ApiError(404, 'not_found', 'Image not found.');
	const row = getMediaRow(id);
	if (!row) throw new ApiError(404, 'not_found', 'Image not found.');
	const variant = event.url.searchParams.get('variant') === 'thumb' ? 'thumb' : 'full';
	const etag = `"${row.sha256.slice(0, 20)}-${variant}"`;
	if (event.request.headers.get('if-none-match') === etag) {
		return new Response(null, {
			status: 304,
			headers: { etag, 'cache-control': 'private, max-age=86400, immutable' }
		});
	}
	let data: Buffer;
	try {
		data = await fs.readFile(mediaFilePath(row, variant));
	} catch {
		throw new ApiError(404, 'not_found', 'Image not found.');
	}
	return new Response(new Uint8Array(data), {
		status: 200,
		headers: {
			'content-type': row.mime,
			'content-length': String(data.length),
			'content-disposition': 'inline',
			'cache-control': 'private, max-age=86400, immutable',
			etag,
			'x-content-type-options': 'nosniff'
		}
	});
});

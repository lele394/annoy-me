import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { api, ApiError } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { getMediaRow, mediaFilePath } from '#lib/server/services/media.ts';
import { isVideoMime, parseByteRange } from '#lib/shared/media.ts';

export const GET = api(async (event) => {
	// Both people are part of the same private pair now, so any signed-in member may view media
	// (owner's pictures show up in the partner's history/map too). Anonymous → 401.
	requireAuth(event);
	const id = event.params.id;
	const row = id ? getMediaRow(id) : undefined;
	if (!row) throw new ApiError(404, 'not_found', 'Media not found.');
	const variant = event.url.searchParams.get('variant') === 'thumb' ? 'thumb' : 'full';
	const etag = `"${row.sha256.slice(0, 20)}-${variant}"`;
	const cacheHeaders = { etag, 'cache-control': 'private, max-age=86400, immutable' };

	// Videos: stream the original file with byte-range support (Safari needs 206 responses to
	// play and seek). `variant=thumb` is the WebP poster frame, served like an image below.
	if (variant === 'full' && isVideoMime(row.mime)) {
		let size: number;
		try {
			size = (await fs.stat(mediaFilePath(row, 'full'))).size;
		} catch {
			throw new ApiError(404, 'not_found', 'Media not found.');
		}
		const range = parseByteRange(event.request.headers.get('range'), size);
		if (range === 'invalid') {
			return new Response(null, {
				status: 416,
				headers: { 'content-range': `bytes */${size}`, 'accept-ranges': 'bytes' }
			});
		}
		if (!range && event.request.headers.get('if-none-match') === etag) {
			return new Response(null, { status: 304, headers: cacheHeaders });
		}
		const start = range ? range.start : 0;
		const end = range ? range.end : size - 1;
		const headers: Record<string, string> = {
			'content-type': row.mime,
			'content-length': String(end - start + 1),
			'content-disposition': 'inline',
			'accept-ranges': 'bytes',
			...cacheHeaders,
			'x-content-type-options': 'nosniff'
		};
		if (range) headers['content-range'] = `bytes ${start}-${end}/${size}`;
		const stream = createReadStream(mediaFilePath(row, 'full'), { start, end });
		return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
			status: range ? 206 : 200,
			headers
		});
	}

	if (event.request.headers.get('if-none-match') === etag) {
		return new Response(null, { status: 304, headers: cacheHeaders });
	}
	let data: Buffer;
	try {
		data = await fs.readFile(mediaFilePath(row, variant));
	} catch {
		throw new ApiError(404, 'not_found', 'Media not found.');
	}
	return new Response(new Uint8Array(data), {
		status: 200,
		headers: {
			// Thumbs are always WebP (for videos too — the poster frame); full images are WebP.
			'content-type': variant === 'thumb' ? 'image/webp' : row.mime,
			'content-length': String(data.length),
			'content-disposition': 'inline',
			'cache-control': 'private, max-age=86400, immutable',
			etag,
			'x-content-type-options': 'nosniff'
		}
	});
});

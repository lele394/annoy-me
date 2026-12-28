import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { config } from '#lib/server/config.ts';
import { api, ApiError } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { getImageDerivative, getMediaRow, mediaFilePath } from '#lib/server/services/media.ts';
import { isAudioMime, isVideoMime, parseByteRange } from '#lib/shared/media.ts';
import { derivativeCacheKey } from '#lib/shared/media-cache.ts';

type Variant = 'thumb' | 'full' | 'original';

function parseVariant(raw: string | null): Variant {
	if (raw === 'thumb') return 'thumb';
	if (raw === 'original') return 'original';
	return 'full';
}

async function readStored(file: string, contentType: string, etag: string): Promise<Response> {
	let data: Buffer;
	try {
		data = await fs.readFile(file);
	} catch {
		throw new ApiError(404, 'not_found', 'Media not found.');
	}
	return new Response(new Uint8Array(data), {
		status: 200,
		headers: {
			'content-type': contentType,
			'content-length': String(data.length),
			'content-disposition': 'inline',
			'cache-control': 'private, max-age=86400, immutable',
			etag,
			'x-content-type-options': 'nosniff'
		}
	});
}

/**
 * Serve media to any signed-in member (both people are part of the same private pair):
 *  - `variant=thumb` (default for tiles): stored WebP thumbnail (480 px); for videos the poster;
 *  - default (`full`): pictures → WebP derivative (long edge ≤ MEDIA_DERIVATIVE_MAX_EDGE, default
 *    1200 px) built on the fly from the stored JPEG and served from the derivative cache once it
 *    is hot; videos and voice recordings → the original file streamed with HTTP Range support;
 *  - `variant=original`: the stored original (good-quality JPEG for new pictures, legacy WebP for
 *    older ones, the original file for videos and voice recordings) — used by "Save image" /
 *    "Save video" / "Save voice message".
 */
export const GET = api(async (event) => {
	requireAuth(event);
	const id = event.params.id;
	const row = id ? getMediaRow(id) : undefined;
	if (!row) throw new ApiError(404, 'not_found', 'Media not found.');
	const variant = parseVariant(event.url.searchParams.get('variant'));

	if (isAudioMime(row.mime) && variant === 'thumb') {
		throw new ApiError(404, 'not_found', 'Media not found.');
	}

	// Videos and voice recordings: stream the original file with byte-range support (Safari needs
	// 206 responses to play and seek audio/video). `variant=thumb` is the WebP poster frame below.
	if ((isVideoMime(row.mime) || isAudioMime(row.mime)) && variant !== 'thumb') {
		const etag = `"${row.sha256.slice(0, 20)}-${isAudioMime(row.mime) ? 'audio' : 'video'}"`;
		const cacheHeaders = { etag, 'cache-control': 'private, max-age=86400, immutable' };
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

	if (variant === 'thumb') {
		const etag = `"${row.sha256.slice(0, 20)}-thumb"`;
		if (event.request.headers.get('if-none-match') === etag) {
			return new Response(null, {
				status: 304,
				headers: { etag, 'cache-control': 'private, max-age=86400, immutable' }
			});
		}
		return readStored(mediaFilePath(row, 'thumb'), 'image/webp', etag);
	}

	if (variant === 'original') {
		const etag = `"${row.sha256.slice(0, 20)}-original"`;
		if (event.request.headers.get('if-none-match') === etag) {
			return new Response(null, {
				status: 304,
				headers: { etag, 'cache-control': 'private, max-age=86400, immutable' }
			});
		}
		return readStored(mediaFilePath(row, 'full'), row.mime, etag);
	}

	// Default picture request: the app-facing WebP derivative (≤ MEDIA_DERIVATIVE_MAX_EDGE).
	const etag = `"${row.sha256.slice(0, 20)}-${derivativeCacheKey(config.mediaDerivativeMaxEdge)}"`;
	const cacheHeaders = { etag, 'cache-control': 'private, max-age=86400, immutable' };
	if (event.request.headers.get('if-none-match') === etag) {
		return new Response(null, { status: 304, headers: cacheHeaders });
	}
	let result: Awaited<ReturnType<typeof getImageDerivative>>;
	try {
		result = await getImageDerivative(row);
	} catch {
		throw new ApiError(422, 'image_unprocessable', "Couldn't process that image.");
	}
	return new Response(new Uint8Array(result.data), {
		status: 200,
		headers: {
			'content-type': 'image/webp',
			'content-length': String(result.data.length),
			'content-disposition': 'inline',
			...cacheHeaders,
			etag: result.etag,
			'x-content-type-options': 'nosniff',
			'x-media-cache': result.fromCache ? 'hit' : 'miss'
		}
	});
});

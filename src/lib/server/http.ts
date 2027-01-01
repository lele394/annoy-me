import type { RequestEvent, RequestHandler } from '@sveltejs/kit';
import type { z } from 'zod';
import { config } from './config';
import { logger } from './logger';
import { formatLimitBytes } from '#lib/shared/upload-limits.ts';

export class ApiError extends Error {
	constructor(
		public status: number,
		public code: string,
		message: string,
		public details?: unknown,
		public headers?: Record<string, string>
	) {
		super(message);
		this.name = 'ApiError';
	}
}

const BASE_HEADERS = {
	'content-type': 'application/json; charset=utf-8',
	'cache-control': 'no-store'
};

export function json(data: unknown, status = 200, headers?: Record<string, string>): Response {
	return new Response(JSON.stringify(data), {
		status,
		headers: { ...BASE_HEADERS, ...(headers ?? {}) }
	});
}

export function noContent(): Response {
	return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}

export function errorResponse(err: ApiError): Response {
	const body: Record<string, unknown> = { code: err.code, message: err.message };
	if (err.details !== undefined) body.details = err.details;
	return json({ error: body }, err.status, err.headers);
}

/**
 * Cheap pre-parse guard for upload routes: reject an obviously oversized request from its declared
 * `Content-Length` before `request.formData()` buffers the whole body into memory. Requests without
 * a usable Content-Length fall through to the parser and adapter-node's `BODY_SIZE_LIMIT`.
 */
export function assertDeclaredBodyFits(request: Request, maxBytes: number, message: string): void {
	const raw = request.headers.get('content-length');
	if (!raw) return;
	const length = Number(raw);
	if (Number.isFinite(length) && length > maxBytes) {
		throw new ApiError(413, 'payload_too_large', message, { limitBytes: maxBytes });
	}
}

/**
 * Parse multipart/form-data, turning adapter-node's body-size rejections (SvelteKit 413 stream
 * error when Content-Length / received bytes exceed `BODY_SIZE_LIMIT`) into a clear ApiError with
 * the limit attached. Other parse failures keep the route's "send the file as multipart" message.
 */
export async function parseMultipartForm(
	request: Request,
	missingMessage: string
): Promise<FormData> {
	try {
		return await request.formData();
	} catch (err) {
		const status = (err as { status?: number } | null)?.status;
		if (status === 413) {
			const limit = config.bodySizeLimitBytes;
			throw new ApiError(
				413,
				'request_too_large',
				limit
					? `That upload is too large for the server (max ${formatLimitBytes(limit)} per request — raise BODY_SIZE_LIMIT to allow bigger files).`
					: 'That upload is too large for the server.',
				limit ? { limitBytes: limit } : undefined
			);
		}
		throw new ApiError(400, 'validation_error', missingMessage);
	}
}

export async function parseJson<T extends z.ZodType>(
	request: Request,
	schema: T
): Promise<z.infer<T>> {
	let raw: unknown;
	try {
		raw = await request.json();
	} catch {
		throw new ApiError(400, 'validation_error', 'Request body must be valid JSON');
	}
	const result = schema.safeParse(raw);
	if (!result.success) {
		const details = result.error.issues.map((issue) => ({
			path: issue.path.join('.'),
			message: issue.message
		}));
		const first = details[0];
		const message = first
			? `${first.path ? `${first.path}: ` : ''}${first.message}`
			: 'Invalid request';
		throw new ApiError(400, 'validation_error', message, details);
	}
	return result.data as z.infer<T>;
}

/** Wrap a SvelteKit endpoint so thrown ApiErrors become JSON error responses. */
export function api(
	handler: (event: RequestEvent) => Promise<Response> | Response
): RequestHandler {
	return async (event) => {
		try {
			return await handler(event);
		} catch (err) {
			if (err instanceof ApiError) {
				if (err.status >= 500) {
					logger.error('api_error', { path: event.url.pathname, status: err.status, code: err.code });
				}
				return errorResponse(err);
			}
			logger.error('unhandled_api_error', {
				path: event.url.pathname,
				method: event.request.method,
				error: err instanceof Error ? err.message : String(err)
			});
			return errorResponse(new ApiError(500, 'internal_error', 'Something went wrong'));
		}
	};
}

import type { ApiErrorBody } from '#lib/shared/types.ts';
import { online } from './online.svelte.ts';

export class ApiError extends Error {
	constructor(
		public status: number,
		public code: string,
		message: string,
		/** Validation issues (array) or endpoint-specific details (e.g. duplicate_media.uploadedBy). */
		public details?: unknown,
		public retryAfter?: number
	) {
		super(message);
		this.name = 'ApiError';
	}
}

interface FetchOptions {
	method?: string;
	body?: unknown;
	formData?: FormData;
	signal?: AbortSignal;
	timeoutMs?: number;
}

export async function apiFetch<T>(path: string, options: FetchOptions = {}): Promise<T> {
	const headers: Record<string, string> = { accept: 'application/json' };
	const method = options.method ?? 'GET';
	let body: BodyInit | undefined;
	if (options.formData) {
		body = options.formData;
	} else if (options.body !== undefined) {
		headers['content-type'] = 'application/json';
		body = JSON.stringify(options.body);
	} else if (method !== 'GET' && method !== 'HEAD') {
		// The server's CSRF guard requires a JSON content type on every mutation — including
		// DELETEs and empty POSTs, which carry no payload but still must declare one.
		headers['content-type'] = 'application/json';
		body = '{}';
	}

	const timeout = AbortSignal.timeout(options.timeoutMs ?? 15_000);
	const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

	let response: Response;
	try {
		response = await fetch(path, {
			method,
			headers,
			body,
			credentials: 'same-origin',
			signal
		});
	} catch (err) {
		const name = (err as Error)?.name;
		if (name === 'TimeoutError' || name === 'AbortError') {
			throw new ApiError(0, 'timeout', 'The server took too long to answer.');
		}
		// Transport failure: tell the connectivity store (unless the caller aborted deliberately).
		if (!options.signal?.aborted) online.reportNetworkError();
		throw new ApiError(0, 'network_error', "Can't reach the server.");
	}
	// The server answered (any status) → it is reachable again.
	online.reportNetworkSuccess();

	if (response.status === 204) return undefined as T;
	let payload: unknown = null;
	try {
		payload = await response.json();
	} catch {
		// non-JSON body
	}
	if (!response.ok) {
		const errBody = (payload as ApiErrorBody | null)?.error;
		const retryAfter = Number(response.headers.get('retry-after')) || undefined;
		if (response.status === 401 && typeof window !== 'undefined') {
			window.dispatchEvent(new CustomEvent('am:unauthorized'));
		}
		throw new ApiError(
			response.status,
			errBody?.code ?? 'error',
			errBody?.message ?? `Request failed (${response.status}).`,
			errBody?.details,
			retryAfter
		);
	}
	return payload as T;
}

export const api = {
	get: <T>(path: string, signal?: AbortSignal) => apiFetch<T>(path, { signal }),
	post: <T>(path: string, body?: unknown) => apiFetch<T>(path, { method: 'POST', body: body ?? {} }),
	patch: <T>(path: string, body: unknown) => apiFetch<T>(path, { method: 'PATCH', body }),
	put: <T>(path: string, body: unknown) => apiFetch<T>(path, { method: 'PUT', body }),
	del: <T>(path: string, body?: unknown) =>
		apiFetch<T>(path, body === undefined ? { method: 'DELETE' } : { method: 'DELETE', body }),
	upload: <T>(path: string, formData: FormData) =>
		// Videos can be up to 90 MB, so uploads get a longer timeout than ordinary API calls.
		apiFetch<T>(path, { method: 'POST', formData, timeoutMs: 180_000 })
};

export function errorMessage(err: unknown, fallback = 'Something went wrong.'): string {
	if (err instanceof ApiError) {
		if (err.status === 429 && err.retryAfter) {
			return `Slow down a little — try again in ${err.retryAfter} s.`;
		}
		return err.message;
	}
	return fallback;
}

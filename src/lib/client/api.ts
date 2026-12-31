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

export interface UploadProgress {
	loaded: number;
	total: number;
	/** 0–100 whole percent of the request body sent to the server. */
	percent: number;
}

export interface UploadOptions {
	/** Called as the multipart body is sent (XHR upload progress events). */
	onProgress?: (progress: UploadProgress) => void;
	signal?: AbortSignal;
	timeoutMs?: number;
}

/**
 * Upload multipart/form-data with upload progress (XMLHttpRequest; fetch has no upload progress
 * events). Mirrors apiFetch's error handling: ApiError with the server's code/message/details,
 * 401 → `am:unauthorized`, network failures reported to the connectivity store, long timeout.
 */
export function uploadWithProgress<T>(
	path: string,
	formData: FormData,
	options: UploadOptions = {}
): Promise<T> {
	const timeoutMs = options.timeoutMs ?? 180_000;
	if (typeof XMLHttpRequest === 'undefined') {
		return apiFetch<T>(path, { method: 'POST', formData, signal: options.signal, timeoutMs });
	}
	return new Promise<T>((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		let settled = false;
		const finish = (fn: () => void) => {
			if (settled) return;
			settled = true;
			options.signal?.removeEventListener('abort', onAbort);
			fn();
		};
		const onAbort = () => {
			try {
				xhr.abort();
			} catch {
				// already finished
			}
		};
		xhr.open('POST', path);
		xhr.setRequestHeader('accept', 'application/json');
		xhr.timeout = timeoutMs;
		xhr.upload.onprogress = (event) => {
			if (!event.lengthComputable || event.total <= 0) return;
			const percent = Math.max(0, Math.min(100, Math.round((event.loaded / event.total) * 100)));
			options.onProgress?.({ loaded: event.loaded, total: event.total, percent });
		};
		xhr.onload = () => {
			online.reportNetworkSuccess();
			const status = xhr.status;
			let payload: unknown = null;
			try {
				payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
			} catch {
				// non-JSON body
			}
			if (status === 204) {
				finish(() => resolve(undefined as T));
				return;
			}
			if (status >= 200 && status < 300) {
				finish(() => resolve(payload as T));
				return;
			}
			const errBody = (payload as ApiErrorBody | null)?.error;
			const retryAfter = Number(xhr.getResponseHeader('retry-after')) || undefined;
			if (status === 401 && typeof window !== 'undefined') {
				window.dispatchEvent(new CustomEvent('am:unauthorized'));
			}
			finish(() =>
				reject(
					new ApiError(
						status,
						errBody?.code ?? 'error',
						errBody?.message ?? `Request failed (${status}).`,
						errBody?.details,
						retryAfter
					)
				)
			);
		};
		xhr.onerror = () => {
			if (!options.signal?.aborted) online.reportNetworkError();
			finish(() => reject(new ApiError(0, 'network_error', "Can't reach the server.")));
		};
		xhr.ontimeout = () => {
			finish(() => reject(new ApiError(0, 'timeout', 'The server took too long to answer.')));
		};
		xhr.onabort = () => {
			finish(() =>
				reject(
					new ApiError(
						0,
						options.signal?.aborted ? 'aborted' : 'network_error',
						options.signal?.aborted ? 'Upload cancelled.' : "Can't reach the server."
					)
				)
			);
		};
		if (options.signal) {
			if (options.signal.aborted) {
				finish(() => reject(new ApiError(0, 'aborted', 'Upload cancelled.')));
				return;
			}
			options.signal.addEventListener('abort', onAbort, { once: true });
		}
		try {
			xhr.send(formData);
		} catch {
			if (!options.signal?.aborted) online.reportNetworkError();
			finish(() => reject(new ApiError(0, 'network_error', "Can't reach the server.")));
		}
	});
}

export const api = {
	get: <T>(path: string, signal?: AbortSignal) => apiFetch<T>(path, { signal }),
	post: <T>(path: string, body?: unknown) => apiFetch<T>(path, { method: 'POST', body: body ?? {} }),
	patch: <T>(path: string, body: unknown) => apiFetch<T>(path, { method: 'PATCH', body }),
	put: <T>(path: string, body: unknown) => apiFetch<T>(path, { method: 'PUT', body }),
	del: <T>(path: string, body?: unknown) =>
		apiFetch<T>(path, body === undefined ? { method: 'DELETE' } : { method: 'DELETE', body }),
	upload: <T>(path: string, formData: FormData, options: UploadOptions = {}) =>
		// Videos can be up to 90 MB, so uploads get a longer timeout than ordinary API calls; XHR
		// gives progress events for the percent indicators.
		uploadWithProgress<T>(path, formData, options)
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

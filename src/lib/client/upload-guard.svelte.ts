// Client-side preflight for the server's per-request upload limit (`BODY_SIZE_LIMIT`, exposed as
// `me.config.bodySizeLimitBytes`). Surfaces ask `TooBigController` when a prepared media upload
// would exceed the limit; the shared `MediaTooBigDialog` offers "Increase compression",
// "Ignore and upload anyway" or "Cancel".
import { ApiError } from './api.ts';
import { session } from './session.svelte.ts';
import { resolveServerBodyLimit } from '#lib/shared/upload-limits.ts';

export interface TooBigPromptState {
	/** Human media noun: "video", "photo", "voice message", "drawing", "sticker"… */
	label: string;
	/** Estimated request body size in bytes. */
	sizeBytes: number;
	/** Server's per-request body limit in bytes (0 when unknown). */
	limitBytes: number;
	/** Whether "Increase compression" can meaningfully shrink this media. */
	canCompress: boolean;
	busy: boolean;
	/** 0–100 of the extra compression pass (null while not compressing). */
	progress: number | null;
	error: string | null;
}

export type TooBigChoice = 'ignore' | 'compressed' | 'cancel';

export interface TooBigAskInput {
	label: string;
	sizeBytes: number;
	limitBytes: number;
	canCompress: boolean;
	error?: string | null;
}

/** Reactive prompt + promise resolver for one media surface. */
export class TooBigController {
	prompt = $state<TooBigPromptState | null>(null);
	private resolver: ((choice: TooBigChoice) => void) | null = null;

	/** Show the dialog and wait for the person's choice. */
	ask(input: TooBigAskInput): Promise<TooBigChoice> {
		this.finish('cancel');
		return new Promise((resolve) => {
			this.resolver = resolve;
			this.prompt = {
				label: input.label,
				sizeBytes: input.sizeBytes,
				limitBytes: input.limitBytes,
				canCompress: input.canCompress,
				busy: false,
				progress: null,
				error: input.error ?? null
			};
		});
	}

	setBusy(busy: boolean, error: string | null = null): void {
		if (!this.prompt) return;
		this.prompt = {
			...this.prompt,
			busy,
			progress: busy ? this.prompt.progress : null,
			error
		};
	}

	setProgress(percent: number | null): void {
		if (!this.prompt) return;
		this.prompt = {
			...this.prompt,
			progress: percent === null ? null : Math.max(0, Math.min(99, Math.round(percent)))
		};
	}

	/** Resolve the pending choice (ignore / compressed / cancel) and close the dialog. */
	finish(choice: TooBigChoice): void {
		const resolve = this.resolver;
		this.resolver = null;
		this.prompt = null;
		resolve?.(choice);
	}

	cancel(): void {
		this.finish('cancel');
	}

	/** Resolve any pending ask as cancel (call on destroy so awaiting handlers unwind). */
	reset(): void {
		this.finish('cancel');
	}
}

/** Server per-request body limit from the signed-in session config (null when unknown). */
export function serverUploadLimit(): number | null {
	return resolveServerBodyLimit(session.me?.config);
}

/** True for any server "too big" rejection (body limit or per-endpoint media cap). */
export function isTooLargeApiError(err: unknown): err is ApiError {
	return (
		err instanceof ApiError &&
		(err.status === 413 || err.code === 'request_too_large' || err.code === 'payload_too_large')
	);
}

/** Optional `limitBytes` detail carried by body-limit errors. */
export function tooLargeLimitFromError(err: ApiError): number | null {
	const details = err.details as { limitBytes?: unknown } | undefined;
	const value = details?.limitBytes;
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}

/** Input for `controller.ask()` built from a server 413 error. */
export function tooBigAskFromError(
	err: ApiError,
	label: string,
	sizeBytes: number,
	canCompress: boolean
): TooBigAskInput {
	return {
		label,
		sizeBytes,
		limitBytes: tooLargeLimitFromError(err) ?? serverUploadLimit() ?? 0,
		canCompress,
		error: err.message || null
	};
}

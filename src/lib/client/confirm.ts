// Promise-based confirm dialog state. Deliberately free of runes/DOM so it is unit-testable; the
// visual host is `components/ConfirmHost.svelte` (mounted once in the root layout). Call sites
// await `confirmAction({...})` instead of the browser's native, blocking `window.confirm`.
//
// Back-compat: `answerConfirm` ignores stale ids, and a newer request cancels any older one
// (resolving it false) so a dialog can never be orphaned.

export type ConfirmTone = 'default' | 'danger';

export interface ConfirmOptions {
	/** Sheet heading (defaults to "Are you sure?"). */
	title?: string;
	/** Body copy explaining what will happen. */
	message: string;
	/** Label of the confirming button (defaults to "Confirm"). */
	confirmLabel?: string;
	/** Label of the cancelling button (defaults to "Cancel"). */
	cancelLabel?: string;
	/** `danger` styles the confirm button as destructive. */
	tone?: ConfirmTone;
}

export interface ConfirmRequest extends ConfirmOptions {
	id: number;
	resolve: (confirmed: boolean) => void;
}

type ConfirmListener = (request: ConfirmRequest | null) => void;

let pending: ConfirmRequest | null = null;
let nextId = 1;
const listeners = new Set<ConfirmListener>();

function emit(): void {
	for (const listener of listeners) listener(pending);
}

/** Subscribe to the current request (called immediately with the pending request or null). */
export function subscribeConfirm(listener: ConfirmListener): () => void {
	listeners.add(listener);
	listener(pending);
	return () => {
		listeners.delete(listener);
	};
}

/** Ask the person to confirm an action; resolves true only when the confirm button is pressed. */
export function confirmAction(options: ConfirmOptions): Promise<boolean> {
	if (pending) {
		const previous = pending;
		pending = null;
		previous.resolve(false);
	}
	return new Promise<boolean>((resolve) => {
		pending = { ...options, id: nextId++, resolve };
		emit();
	});
}

/** Answer the open request (no-op when it was already answered or replaced). */
export function answerConfirm(id: number, confirmed: boolean): void {
	if (!pending || pending.id !== id) return;
	const current = pending;
	pending = null;
	emit();
	current.resolve(confirmed);
}

/** Current pending request (diagnostics / tests). */
export function currentConfirm(): ConfirmRequest | null {
	return pending;
}

/** Testing/lifecycle helper: drop any pending request, resolving it as cancelled. */
export function resetConfirm(): void {
	if (!pending) return;
	const current = pending;
	pending = null;
	emit();
	current.resolve(false);
}

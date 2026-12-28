// History-entry bookkeeping for popup sheets: while a sheet is open it owns one same-URL history
// entry, so the browser/phone Back button closes the popup instead of navigating the page away.

/** Key stored in `history.state` on the entry a sheet pushes while it is open. */
export const SHEET_ENTRY_KEY = '__annoySheetEntry';

let pendingPops = 0;
const waiters: Array<() => void> = [];

/**
 * Call right before `history.back()` pops a sheet's own history entry. Tracks the asynchronous
 * popstate so callers can wait for the stack to settle before starting a navigation.
 */
export function trackSheetHistoryPop(): void {
	if (typeof window === 'undefined') return;
	pendingPops += 1;
	const finish = () => {
		window.removeEventListener('popstate', finish);
		window.clearTimeout(timer);
		pendingPops = Math.max(0, pendingPops - 1);
		if (pendingPops === 0) {
			for (const resolve of waiters.splice(0)) resolve();
		}
	};
	const timer = window.setTimeout(finish, 200);
	window.addEventListener('popstate', finish, { once: true });
}

/**
 * Resolves once any sheet history entries being popped have finished popping. Use it after closing
 * a sheet and before navigating away, so SvelteKit's history index stays in sync.
 */
export function waitForSheetHistory(): Promise<void> {
	if (typeof window === 'undefined') return Promise.resolve();
	return new Promise((resolve) => {
		// A task runs after Svelte's microtask flush, so the closing sheet's effect has already
		// called history.back() (and bumped pendingPops) by the time this fires.
		window.setTimeout(() => {
			if (pendingPops === 0) resolve();
			else waiters.push(resolve);
		}, 0);
	});
}

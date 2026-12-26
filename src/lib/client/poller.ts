export interface VisiblePoller {
	start(): void;
	stop(): void;
	trigger(): void;
}

/**
 * Runs `fn` on start, when the tab becomes visible, when the browser comes back online,
 * and every `intervalMs` while the tab is visible. Never overlaps runs.
 */
export function createVisiblePoller(fn: () => void | Promise<void>, intervalMs: number): VisiblePoller {
	let timer: ReturnType<typeof setTimeout> | null = null;
	let stopped = true;
	let running = false;

	const schedule = () => {
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => void tick(), intervalMs);
	};

	const tick = async () => {
		if (stopped) return;
		if (document.visibilityState === 'visible' && !running) {
			running = true;
			try {
				await fn();
			} catch {
				// callers handle their own errors
			} finally {
				running = false;
			}
		}
		schedule();
	};

	const onVisible = () => {
		if (document.visibilityState === 'visible') void tick();
	};
	const onOnline = () => void tick();

	return {
		start() {
			if (!stopped) return;
			stopped = false;
			document.addEventListener('visibilitychange', onVisible);
			window.addEventListener('online', onOnline);
			void tick();
		},
		stop() {
			stopped = true;
			if (timer) clearTimeout(timer);
			document.removeEventListener('visibilitychange', onVisible);
			window.removeEventListener('online', onOnline);
		},
		trigger() {
			void tick();
		}
	};
}

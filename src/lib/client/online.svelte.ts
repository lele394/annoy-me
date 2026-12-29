// Live connectivity state shared by every page. `navigator.onLine` alone misses the common case
// where the phone is on Wi-Fi but the server (or internet behind it) is unreachable, so the API
// client also reports transport failures/successes here.
//
// Events:
//  - `am:offline`    → the app just became offline (browser offline OR an API request failed at the
//                      transport layer);
//  - `am:reconnected`→ connectivity is believed to be back (browser online OR any API response);
//  - `am:resumed`    → dispatched by the app shell AFTER the session has re-booted on reconnect;
//                      pages listen to this one to reload/resubscribe.

/** How often an offline-but-browser-online tab probes the server to notice it coming back. */
const PROBE_INTERVAL_MS = 10_000;
const PROBE_TIMEOUT_MS = 5_000;
/** Wait this long before flipping any offline UI, so startup/transient blips don't flash it. */
export const OFFLINE_UI_GRACE_MS = 1_000;

class OnlineState {
	browserOnline = $state(typeof navigator !== 'undefined' ? navigator.onLine !== false : true);
	serverReachable = $state(true);
	/**
	 * UI-safe offline flag: true only after `offline` has persisted for OFFLINE_UI_GRACE_MS.
	 * Functional guards/queues still use the immediate `offline` getter.
	 */
	uiOffline = $state(false);
	private initialized = false;
	private probing = false;
	private offlineTimer: ReturnType<typeof setTimeout> | null = null;
	/** Set by the first API response: startup must not look offline once the server has answered. */
	private connectionConfirmed = false;

	/** True when the browser reports offline or the server could not be reached. */
	get offline(): boolean {
		return !this.browserOnline || !this.serverReachable;
	}

	init(): void {
		if (this.initialized || typeof window === 'undefined') return;
		this.initialized = true;
		window.addEventListener('online', () => {
			const wasOffline = this.offline;
			this.browserOnline = true;
			this.serverReachable = true;
			this.syncOfflineUi();
			if (wasOffline) this.emit('am:reconnected');
		});
		window.addEventListener('offline', () => {
			this.browserOnline = false;
			this.syncOfflineUi();
			this.emit('am:offline');
		});
		this.syncOfflineUi();
		// Startup grace: if the first server answer has not arrived after ~1 s, show offline UI
		// (cached data is already on screen); the first response clears it again immediately.
		window.setTimeout(() => {
			if (!this.connectionConfirmed) this.uiOffline = true;
		}, OFFLINE_UI_GRACE_MS);
		// Wi-Fi without internet / server restarted: navigator.onLine stays true, so probe the
		// lightweight health endpoint while unreachable. A success flips the store back and fires
		// `am:reconnected`, which re-boots the session and resumes every page + the outbox.
		window.setInterval(() => {
			if (this.offline) void this.probe();
		}, PROBE_INTERVAL_MS);
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'visible' && this.offline) void this.probe();
		});
	}

	/** Probe reachability without going through apiFetch (so it never recurses into events). */
	private async probe(): Promise<void> {
		if (this.probing || typeof fetch === 'undefined') return;
		if (!this.browserOnline) return;
		this.probing = true;
		try {
			const response = await fetch('/api/v1/health', {
				credentials: 'same-origin',
				cache: 'no-store',
				signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
			});
			if (response.ok) this.reportNetworkSuccess();
		} catch {
			// still unreachable — the next tick retries
		} finally {
			this.probing = false;
		}
	}

	/** An API request failed before reaching the server (network unreachable, DNS, etc.). */
	reportNetworkError(): void {
		if (!this.serverReachable) return;
		this.serverReachable = false;
		this.syncOfflineUi();
		this.emit('am:offline');
	}

	/** Any API response arrived (even an HTTP error) → the server is reachable again. */
	reportNetworkSuccess(): void {
		this.connectionConfirmed = true;
		const wasUnreachable = !this.serverReachable;
		this.serverReachable = true;
		// Clears both the transport-failure timer and the startup grace flag (if it fired).
		this.syncOfflineUi();
		if (this.browserOnline && wasUnreachable) this.emit('am:reconnected');
	}

	/** Debounce offline UI: flip on after ~1 s of continuous offline, off immediately on reconnect. */
	private syncOfflineUi(): void {
		if (!this.offline) {
			if (this.offlineTimer !== null) {
				clearTimeout(this.offlineTimer);
				this.offlineTimer = null;
			}
			this.uiOffline = false;
			return;
		}
		if (this.uiOffline || this.offlineTimer !== null) return;
		this.offlineTimer = setTimeout(() => {
			this.offlineTimer = null;
			if (this.offline) this.uiOffline = true;
		}, OFFLINE_UI_GRACE_MS);
	}

	private emit(type: 'am:offline' | 'am:reconnected'): void {
		if (typeof window === 'undefined') return;
		window.dispatchEvent(new CustomEvent(type));
	}
}

export const online = new OnlineState();

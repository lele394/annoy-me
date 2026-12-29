import { api, ApiError } from './api.ts';
import { clearLocalData, kvGet, kvSet } from './idb.ts';
import { OFFLINE_UI_GRACE_MS } from './online.svelte.ts';
import { telemetry } from './telemetry.svelte.ts';
import type { Me, SharingSettings } from '#lib/shared/types.ts';

class SessionState {
	me = $state<Me | null>(null);
	loading = $state(true);
	/** Immediate functional offline flag (guards, read-only data paths). */
	offline = $state(false);
	/** UI-safe offline flag, flipped only after `offline` persisted for ~1 s. */
	uiOffline = $state(false);
	/** True when we are showing cached data while offline. */
	readOnly = $state(false);
	sharing = $state<SharingSettings | null>(null);

	private loaded = false;
	private verifying: Promise<void> | null = null;
	private offlineTimer: ReturnType<typeof setTimeout> | null = null;

	get role() {
		return this.me?.user.role ?? null;
	}

	get isOwner() {
		return this.me?.user.role === 'owner';
	}

	get isPartner() {
		return this.me?.user.role === 'partner';
	}

	/**
	 * Fast offline-first boot:
	 *  - a cached `me` renders the app immediately (no network wait) and `/api/v1/me` is checked in
	 *    the background to refresh the profile or notice a revoked session;
	 *  - a browser that already reports offline boots straight into read-only cached mode;
	 *  - only a device with no saved session has to wait for the network to know who it is.
	 * Offline-looking UI is delayed by OFFLINE_UI_GRACE_MS in both this store and `online`.
	 */
	async boot(force = false): Promise<void> {
		if (this.loaded && !force) return;
		if (!this.loaded) this.loading = true;
		const cached = await kvGet<Me>('me');
		if (cached) {
			this.me = cached;
			this.loading = false;
			this.loaded = true;
			if (typeof navigator !== 'undefined' && navigator.onLine === false) {
				this.applyOffline(true, true);
				return;
			}
			// Show the cached session optimistically; pages load cache first and sync concurrently.
			this.applyOffline(false, false);
			void this.verify();
			return;
		}
		if (typeof navigator !== 'undefined' && navigator.onLine === false) {
			await this.useOffline();
			return;
		}
		try {
			const me = await api.get<Me>('/api/v1/me');
			this.me = me;
			this.loading = false;
			this.loaded = true;
			this.applyOffline(false, false);
			await kvSet('me', me);
		} catch (err) {
			if (err instanceof ApiError && err.status === 401) {
				await this.expire();
				return;
			}
			await this.useOffline();
		}
	}

	/** Background revalidation of a cached session; never blocks rendering. */
	private async verify(): Promise<void> {
		if (this.verifying) return this.verifying;
		const run = (async () => {
			try {
				const me = await api.get<Me>('/api/v1/me');
				this.me = me;
				this.applyOffline(false, false);
				await kvSet('me', me);
			} catch (err) {
				if (err instanceof ApiError && err.status === 401) {
					await this.expire();
					return;
				}
				// Keep using the cached session; offline UI appears after the grace delay.
				if (this.me) this.applyOffline(true, true);
				else await this.useOffline();
			}
		})();
		this.verifying = run;
		try {
			await run;
		} finally {
			if (this.verifying === run) this.verifying = null;
		}
	}

	private async useOffline(): Promise<void> {
		const cached = await kvGet<Me>('me');
		this.me = cached ?? null;
		this.applyOffline(true, Boolean(cached));
		this.loading = false;
		this.loaded = true;
	}

	private applyOffline(offline: boolean, readOnly: boolean): void {
		this.offline = offline;
		this.readOnly = readOnly;
		this.syncOfflineUi();
	}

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

	/** Called on 401: clear local state and send the user to the invite screen. */
	async expire(): Promise<void> {
		telemetry.stop();
		this.me = null;
		this.sharing = null;
		this.loaded = false;
		this.loading = false;
		this.applyOffline(false, false);
		await clearLocalData();
		if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/join')) {
			window.location.replace('/join');
		}
	}

	/** Forget the current session locally (after logout or device removal). */
	clear(): void {
		this.me = null;
		this.sharing = null;
		this.loaded = false;
		this.loading = false;
		this.applyOffline(false, false);
	}

	setMe(me: Me): void {
		this.me = me;
		void kvSet('me', me);
	}

	setSharing(sharing: SharingSettings | null): void {
		this.sharing = sharing;
		if (sharing) void kvSet('sharing', sharing);
	}

	async restoreSharing(): Promise<void> {
		if (this.sharing) return;
		const cached = await kvGet<SharingSettings>('sharing');
		if (cached) this.sharing = cached;
	}
}

export const session = new SessionState();

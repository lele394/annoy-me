import { api, ApiError } from './api.ts';
import { clearLocalData, kvGet, kvSet } from './idb.ts';
import { telemetry } from './telemetry.svelte.ts';
import type { Me, SharingSettings } from '#lib/shared/types.ts';

class SessionState {
	me = $state<Me | null>(null);
	loading = $state(true);
	offline = $state(false);
	/** True when we are showing cached data while offline. */
	readOnly = $state(false);
	sharing = $state<SharingSettings | null>(null);

	private loaded = false;

	get role() {
		return this.me?.user.role ?? null;
	}

	get isOwner() {
		return this.me?.user.role === 'owner';
	}

	get isPartner() {
		return this.me?.user.role === 'partner';
	}

	async boot(force = false): Promise<void> {
		if (this.loaded && !force) return;
		if (!this.loaded) this.loading = true;
		if (typeof navigator !== 'undefined' && navigator.onLine === false) {
			await this.useOffline();
			return;
		}
		try {
			const me = await api.get<Me>('/api/v1/me');
			this.me = me;
			this.offline = false;
			this.readOnly = false;
			this.loading = false;
			this.loaded = true;
			await kvSet('me', me);
		} catch (err) {
			if (err instanceof ApiError && err.status === 401) {
				await this.expire();
				return;
			}
			await this.useOffline();
		}
	}

	private async useOffline(): Promise<void> {
		const cached = await kvGet<Me>('me');
		this.me = cached ?? null;
		this.offline = true;
		this.readOnly = Boolean(cached);
		this.loading = false;
		this.loaded = true;
	}

	/** Called on 401: clear local state and send the user to the invite screen. */
	async expire(): Promise<void> {
		telemetry.stop();
		this.me = null;
		this.sharing = null;
		this.loaded = false;
		this.loading = false;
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
		this.offline = false;
		this.readOnly = false;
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

import { api } from './api.ts';
import {
	stickerCacheAll,
	stickerCacheDelete,
	stickerCacheKey,
	stickerCachePut
} from './idb.ts';
import { sortStickers } from '#lib/shared/stickers.ts';
import type { Role, Sticker, StickerAction, StickerListResponse, StickerResponse } from '#lib/shared/types.ts';

async function fetchStickerBlob(url: string): Promise<Blob> {
	const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
	if (res.status === 401) window.dispatchEvent(new CustomEvent('am:unauthorized'));
	if (!res.ok) throw new Error(`Sticker download failed (${res.status}).`);
	const blob = await res.blob();
	if (blob.size === 0) throw new Error('Sticker download was empty.');
	return blob;
}

/**
 * Per-person sticker library cache.
 *
 * The server is the source of truth (metadata + WebP image per sticker, scoped to one user). Each
 * device keeps a copy in IndexedDB (`stickers_cache`) plus in-memory object URLs, shows the cached
 * copy instantly (works offline), and reconciles with `GET /api/v1/stickers` on Chat mount, when
 * the sticker box opens, and after any add/use/pin action. A new or replaced device starts with an
 * empty cache and downloads the same collection + order for that person; the other person's
 * stickers are never fetched or shown.
 */
class StickerStore {
	stickers = $state<Sticker[]>([]);
	urls = $state<Record<string, string>>({});
	loaded = $state(false);
	syncing = $state(false);
	error = $state<string | null>(null);
	role = $state<Role | null>(null);

	/** Object URLs + blobs by sticker id (blobs are not reactive; URLs are mirrored in `urls`). */
	private blobs = new Map<string, Blob>();
	private refreshing: Promise<void> | null = null;
	private initToken = 0;

	urlFor(id: string): string | undefined {
		return this.urls[id];
	}

	blobFor(id: string): Blob | null {
		return this.blobs.get(id) ?? null;
	}

	private revokeUrl(id: string): void {
		const url = this.urls[id];
		if (url) {
			try {
				URL.revokeObjectURL(url);
			} catch {
				// ignore
			}
		}
	}

	private removeObject(id: string): void {
		this.revokeUrl(id);
		this.blobs.delete(id);
		if (this.urls[id]) {
			const next = { ...this.urls };
			delete next[id];
			this.urls = next;
		}
	}

	private resetMemory(): void {
		for (const id of [...this.blobs.keys()]) this.revokeUrl(id);
		for (const id of Object.keys(this.urls)) this.revokeUrl(id);
		this.blobs.clear();
		this.urls = {};
		this.stickers = [];
		this.loaded = false;
		this.error = null;
	}

	private setObject(id: string, blob: Blob): void {
		this.revokeUrl(id);
		const url = URL.createObjectURL(blob);
		this.blobs.set(id, blob);
		this.urls = { ...this.urls, [id]: url };
	}

	private async cacheSticker(role: Role, sticker: Sticker): Promise<void> {
		const blob = this.blobs.get(sticker.id);
		if (!blob) return;
		await stickerCachePut({
			key: stickerCacheKey(role, sticker.id),
			role,
			sticker,
			blob,
			cachedAt: Date.now()
		});
	}

	private applySticker(sticker: Sticker): void {
		this.stickers = sortStickers([...this.stickers.filter((s) => s.id !== sticker.id), sticker]);
		if (this.role) void this.cacheSticker(this.role, sticker);
	}

	/**
	 * Load this device's cache for the signed-in role, then reconcile with the server. Safe to call
	 * whenever Chat mounts; a changed role clears the previous person's in-memory stickers first.
	 */
	async init(role: Role): Promise<void> {
		const token = ++this.initToken;
		if (this.role !== role) {
			this.resetMemory();
			this.role = role;
		}
		const records = await stickerCacheAll();
		if (token !== this.initToken || this.role !== role) return;
		// Never mix the other person's cached stickers; drop their stale records best-effort.
		for (const record of records) {
			if (record.role !== role) void stickerCacheDelete(record.key);
		}
		const mine = records.filter((record) => record.role === role && record.blob instanceof Blob);
		const cachedIds = new Set(mine.map((record) => record.sticker.id));
		// If this device's cache no longer has a sticker (e.g. local data cleared on sign-out), drop
		// the stale in-memory copy as well.
		for (const id of [...this.blobs.keys()]) {
			if (!cachedIds.has(id)) this.removeObject(id);
		}
		for (const record of mine) {
			if (!this.blobs.has(record.sticker.id)) {
				const url = URL.createObjectURL(record.blob);
				this.blobs.set(record.sticker.id, record.blob);
				this.urls = { ...this.urls, [record.sticker.id]: url };
			}
		}
		// An empty cache for a fresh role starts from scratch.
		this.stickers = sortStickers(mine.map((record) => record.sticker).filter((s) => this.blobs.has(s.id)));
		this.loaded = true;
		await this.refresh();
	}

	/** Fetch the server list, download missing images into the cache, drop removed ones, re-sort. */
	async refresh(): Promise<void> {
		const role = this.role;
		if (!role) return;
		if (this.refreshing) return this.refreshing;
		this.syncing = true;
		const run = (async () => {
			let failed = 0;
			try {
				const res = await api.get<StickerListResponse>('/api/v1/stickers');
				if (this.role !== role) return;
				const cached = (await stickerCacheAll()).filter((record) => record.role === role);
				if (this.role !== role) return;
				const serverIds = new Set(res.stickers.map((sticker) => sticker.id));
				for (const id of [...this.blobs.keys()]) {
					if (!serverIds.has(id)) this.removeObject(id);
				}
				for (const record of cached) {
					if (!serverIds.has(record.sticker.id)) await stickerCacheDelete(record.key);
				}
				for (const sticker of res.stickers) {
					let blob = this.blobs.get(sticker.id) ?? null;
					if (!blob) {
						try {
							blob = await fetchStickerBlob(sticker.url || `/api/v1/stickers/${sticker.id}`);
						} catch {
							failed += 1;
							continue;
						}
						if (this.role !== role) return;
						this.setObject(sticker.id, blob);
					}
					await stickerCachePut({
						key: stickerCacheKey(role, sticker.id),
						role,
						sticker,
						blob,
						cachedAt: Date.now()
					});
				}
				if (this.role !== role) return;
				this.stickers = sortStickers(res.stickers.filter((sticker) => this.blobs.has(sticker.id)));
				this.error = failed > 0 ? "Some stickers couldn't be downloaded yet." : null;
			} catch (err) {
				if (this.role === role) {
					this.error = err instanceof Error && err.message ? err.message : "Couldn't refresh stickers.";
				}
			} finally {
				this.syncing = false;
				this.refreshing = null;
			}
		})();
		this.refreshing = run;
		return run;
	}

	/** Upload a cropped/compressed sticker; cache the server's normalised WebP copy and re-sort. */
	async addSticker(blob: Blob, onProgress?: (percent: number) => void): Promise<Sticker> {
		const role = this.role;
		if (!role) throw new Error('Stickers are not ready yet.');
		const form = new FormData();
		const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/jpeg' ? 'jpg' : 'webp';
		form.append('file', blob, `sticker.${ext}`);
		const res = await api.upload<StickerResponse>('/api/v1/stickers', form, {
			onProgress: onProgress ? ({ percent }) => onProgress(percent) : undefined
		});
		const sticker = res.sticker;
		if (this.role !== role) return sticker;
		let serverBlob: Blob;
		try {
			serverBlob = await fetchStickerBlob(sticker.url || `/api/v1/stickers/${sticker.id}`);
		} catch {
			serverBlob = blob;
		}
		if (this.role !== role) return sticker;
		this.setObject(sticker.id, serverBlob);
		await stickerCachePut({
			key: stickerCacheKey(role, sticker.id),
			role,
			sticker,
			blob: serverBlob,
			cachedAt: Date.now()
		});
		this.stickers = sortStickers([...this.stickers.filter((s) => s.id !== sticker.id), sticker]);
		this.error = null;
		return sticker;
	}

	/**
	 * Latest-use bump. Sorts optimistically on this device, then records the server timestamp so
	 * every other device of this person gets the same order on its next sync. A failed action call
	 * keeps the local order and is not fatal for the sticker send itself.
	 */
	async markUsed(id: string): Promise<void> {
		const role = this.role;
		const current = this.stickers.find((sticker) => sticker.id === id);
		if (!role || !current) return;
		const optimistic: Sticker = { ...current, lastUsedAt: new Date().toISOString() };
		this.applySticker(optimistic);
		try {
			const res = await api.patch<StickerResponse>(`/api/v1/stickers/${encodeURIComponent(id)}`, {
				action: 'use' satisfies StickerAction
			});
			if (this.role !== role) return;
			this.applySticker(res.sticker);
		} catch {
			// Keep the local latest-use order; the next successful sync/use reconciles it.
		}
	}

	/** Toggle the favorite pin for one sticker (server-confirmed; throws on failure for the caller). */
	async togglePin(id: string): Promise<Sticker> {
		const current = this.stickers.find((sticker) => sticker.id === id);
		if (!current) throw new Error('Sticker not found.');
		const action: StickerAction = current.pinnedAt ? 'unpin' : 'pin';
		const res = await api.patch<StickerResponse>(`/api/v1/stickers/${encodeURIComponent(id)}`, { action });
		this.applySticker(res.sticker);
		this.error = null;
		return res.sticker;
	}
}

export const stickerStore = new StickerStore();

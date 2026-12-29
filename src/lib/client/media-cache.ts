// Local Cache Storage manager for sent media (photos/drawings). Holds at most the URLs selected by
// `imageCacheUrls` (the newest N sent images, N = the configured timeline window) plus optional
// small extras such as the latest video's poster for Home. The service worker serves these exact
// URLs cache-first when the network is unavailable; everything else under /api stays network-only.
//
// `retain(urls)` is the single write path: missing URLs are downloaded + stored, and any cached URL
// outside the new set is deleted. Calls are serialized so a slow sync can never delete URLs from a
// newer set.

import { MEDIA_CACHE_NAME } from '#lib/shared/offline.ts';

function normalizeMediaUrl(raw: string, origin: string): string | null {
	try {
		const url = new URL(raw, origin);
		if (url.origin !== origin) return null;
		if (!url.pathname.startsWith('/api/v1/media/')) return null;
		url.hash = '';
		return url.href;
	} catch {
		return null;
	}
}

class MediaCache {
	private chain: Promise<void> = Promise.resolve();

	/** Keep exactly these media URLs cached (download missing ones, evict the rest). */
	retain(urls: readonly string[]): Promise<void> {
		if (typeof window === 'undefined' || typeof caches === 'undefined') return Promise.resolve();
		const origin = window.location.origin;
		const keep: string[] = [];
		const seen = new Set<string>();
		for (const raw of urls) {
			const normalized = normalizeMediaUrl(raw, origin);
			if (!normalized || seen.has(normalized)) continue;
			seen.add(normalized);
			keep.push(normalized);
		}
		const run = this.chain.catch(() => {}).then(() => this.apply(keep));
		this.chain = run;
		return run;
	}

	private async apply(keep: string[]): Promise<void> {
		let cache: Cache;
		try {
			cache = await caches.open(MEDIA_CACHE_NAME);
		} catch {
			return;
		}
		const keepSet = new Set(keep);
		const existing = new Set<string>();
		try {
			for (const request of await cache.keys()) existing.add(request.url);
		} catch {
			// keys() unsupported: still try storing the requested URLs
		}
		// Download missing files with a small worker pool (bounded parallel requests, stable order
		// not needed for Cache Storage keys).
		const missing = keep.filter((url) => !existing.has(url));
		let cursor = 0;
		const download = async () => {
			while (cursor < missing.length) {
				const url = missing[cursor];
				cursor += 1;
				try {
					const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
					if (!response.ok) continue;
					await cache.put(url, response);
				} catch {
					// Offline / failed download: the next sync retries; existing unrelated copies are
					// still evicted below only when they are outside the retained set.
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(4, missing.length) }, () => download()));
		try {
			for (const request of await cache.keys()) {
				if (!keepSet.has(request.url)) await cache.delete(request);
			}
		} catch {
			// best effort eviction
		}
	}

	async count(): Promise<number> {
		if (typeof caches === 'undefined') return 0;
		try {
			const cache = await caches.open(MEDIA_CACHE_NAME);
			return (await cache.keys()).length;
		} catch {
			return 0;
		}
	}

	async clear(): Promise<void> {
		if (typeof caches === 'undefined') return;
		try {
			await caches.delete(MEDIA_CACHE_NAME);
		} catch {
			// ignore
		}
	}
}

export const mediaCache = new MediaCache();

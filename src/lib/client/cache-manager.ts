// Feature cache manager: versioned, namespaced, stale-while-revalidate snapshots stored in
// IndexedDB (`cache_entries`). Features declare a resource with `defineCache` (name, version,
// optional TTL + entry cap) and call `cache.get/set` — adding a new cached feature needs no
// changes here. Binary media lives separately in Cache Storage (see client/media-cache.ts).
//
// Policy:
//  - entries carry a schema version; a mismatched version is ignored and pruned;
//  - TTL only marks an entry stale (still returned offline, refreshed by the next successful fetch);
//  - resources with `maxEntries` evict their oldest-updated entries after each write;
//  - `readThrough` is the standard online path: fetch → store → return, falling back to the last
//    saved entry (flagged stale) when the network fails.

import {
	cacheEntriesAll,
	cacheEntriesByResource,
	cacheEntryDelete,
	cacheEntryGet,
	cacheEntryPut,
	type CacheEntryRecord
} from './idb.ts';
import {
	cacheEntryKey,
	isEntryStale,
	pickEvictionKeys,
	type CacheResource
} from '#lib/shared/cache.ts';

export interface CacheHit<T> {
	value: T;
	updatedAt: number;
	expiresAt: number | null;
	stale: boolean;
}

export interface ReadThroughResult<T> extends CacheHit<T> {
	/** True when the value came from the saved entry because the fetcher failed. */
	fromCache: boolean;
}

export class CacheManager {
	async get<T>(resource: CacheResource<T>, key = 'default'): Promise<CacheHit<T> | null> {
		const id = cacheEntryKey(resource, key);
		const record = await cacheEntryGet(id);
		if (!record || record.resource !== resource.name) return null;
		if (record.version !== resource.version) {
			await cacheEntryDelete(id);
			return null;
		}
		return {
			value: record.value as T,
			updatedAt: record.updatedAt,
			expiresAt: record.expiresAt,
			stale: isEntryStale(record.expiresAt)
		};
	}

	async set<T>(resource: CacheResource<T>, value: T, key = 'default', now = Date.now()): Promise<void> {
		const id = cacheEntryKey(resource, key);
		const entry: CacheEntryRecord = {
			key: id,
			resource: resource.name,
			version: resource.version,
			value,
			updatedAt: now,
			expiresAt: resource.ttlMs === null ? null : now + resource.ttlMs
		};
		await cacheEntryPut(entry);
		if (resource.maxEntries !== null) await this.evict(resource, id);
	}

	async remove(resource: CacheResource, key = 'default'): Promise<void> {
		await cacheEntryDelete(cacheEntryKey(resource, key));
	}

	/** Drop every entry of one resource (any key). */
	async clearResource(resource: CacheResource): Promise<void> {
		const entries = await cacheEntriesByResource(resource.name);
		await Promise.all(entries.map((entry) => cacheEntryDelete(entry.key)));
	}

	/** Drop every feature-cache entry (logout / session expiry). */
	async clearAll(): Promise<void> {
		const entries = await cacheEntriesAll();
		await Promise.all(entries.map((entry) => cacheEntryDelete(entry.key)));
	}

	/**
	 * Fetch-through helper: run `fetcher`, persist a successful value, and fall back to the last
	 * saved entry if the fetcher throws. Throws when there is neither a fresh result nor a saved one.
	 */
	async readThrough<T>(
		resource: CacheResource<T>,
		key: string,
		fetcher: () => Promise<T>
	): Promise<ReadThroughResult<T>> {
		try {
			const value = await fetcher();
			const now = Date.now();
			await this.set(resource, value, key, now);
			return {
				value,
				updatedAt: now,
				expiresAt: resource.ttlMs === null ? null : now + resource.ttlMs,
				stale: false,
				fromCache: false
			};
		} catch (err) {
			const cached = await this.get(resource, key);
			if (cached) return { ...cached, fromCache: true };
			throw err;
		}
	}

	private async evict(resource: CacheResource, keepKey: string): Promise<void> {
		if (resource.maxEntries === null) return;
		const entries = await cacheEntriesByResource(resource.name);
		const stale = entries.filter((entry) => entry.version !== resource.version || entry.key !== keepKey);
		// Version-mismatched entries are dead weight: remove them first.
		const mismatched = stale.filter((entry) => entry.version !== resource.version);
		if (mismatched.length > 0) {
			await Promise.all(mismatched.map((entry) => cacheEntryDelete(entry.key)));
		}
		const current = entries.filter((entry) => entry.version === resource.version);
		const evict = pickEvictionKeys(current, resource.maxEntries, keepKey);
		if (evict.length > 0) await Promise.all(evict.map((entryKey) => cacheEntryDelete(entryKey)));
	}
}

export const cache = new CacheManager();

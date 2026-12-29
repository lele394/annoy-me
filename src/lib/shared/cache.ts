// Cache resource descriptors + pure freshness/eviction helpers shared by the client cache manager
// and unit tests. Each cacheable feature declares a resource (name, schema version, optional TTL
// and entry cap); the manager stores entries per resource/key in IndexedDB.

export interface CacheResource<T = unknown> {
	/** Stable namespace, e.g. "home.status". Used as the IndexedDB resource index. */
	readonly name: string;
	/** Bump when the cached value shape changes: older entries are ignored and pruned. */
	readonly version: number;
	/** Freshness window in ms. Past it an entry is "stale" but still readable offline. */
	readonly ttlMs: number | null;
	/** Maximum entries kept for this resource (oldest-updated evicted). Null = unbounded. */
	readonly maxEntries: number | null;
	/** Phantom type only: never set at runtime. */
	readonly _type?: T;
}

export interface CacheResourceOptions {
	version?: number;
	/** Freshness window; stale entries stay readable offline and are refreshed on reconnect. */
	ttlMs?: number;
	/** Optional entry cap for this resource. */
	maxEntries?: number;
}

/** Declare a typed cache resource. Purely descriptive — no storage access happens here. */
export function defineCache<T>(name: string, options: CacheResourceOptions = {}): CacheResource<T> {
	const trimmed = name.trim();
	if (!trimmed) throw new Error('Cache resource needs a name.');
	const version = Math.floor(options.version ?? 1);
	const ttlMs = options.ttlMs === undefined ? null : Math.max(0, Math.floor(options.ttlMs));
	const maxEntries =
		options.maxEntries === undefined ? null : Math.max(1, Math.floor(options.maxEntries));
	return { name: trimmed, version: Math.max(1, version), ttlMs, maxEntries };
}

/** Entry key inside the shared cache_entries store. */
export function cacheEntryKey(resource: Pick<CacheResource, 'name'>, key = 'default'): string {
	return `${resource.name}:${key}`;
}

/** True when a stored entry has an expiry and it is at or past `now`. */
export function isEntryStale(expiresAt: number | null, now = Date.now()): boolean {
	return expiresAt !== null && expiresAt <= now;
}

/**
 * Pick entries to evict so at most `maxEntries` remain, keeping the newest `updatedAt` values and
 * never evicting `keepKey` (the entry that was just written). Ties are broken by key for stable
 * results.
 */
export function pickEvictionKeys<T extends { key: string; updatedAt: number }>(
	entries: readonly T[],
	maxEntries: number,
	keepKey: string
): string[] {
	const cap = Math.max(1, Math.floor(maxEntries));
	if (entries.length <= cap) return [];
	const sorted = [...entries].sort((a, b) => {
		if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
		return a.key.localeCompare(b.key);
	});
	const kept = new Set<string>([keepKey]);
	for (const entry of sorted) {
		if (kept.size >= cap) break;
		kept.add(entry.key);
	}
	return sorted.filter((entry) => !kept.has(entry.key)).map((entry) => entry.key);
}

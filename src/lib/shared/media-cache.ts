// Server-side derivative cache policy (pure, testable):
//
// Pictures are stored as good-quality JPEG. When the app asks for a picture, the server builds a
// smaller WebP on the fly (long edge ≤ `MEDIA_DERIVATIVE_MAX_EDGE`, default 1200 px). An image
// that is requested MORE THAN `hitsPerDay` times on the same UTC day (default 2 → on the 3rd hit)
// is written to the on-disk derivative cache and kept for `ttlDays` days (default 5). Every cache
// hit resets that timer, so images that stay popular never expire; idle ones do. When an expired
// image is requested again the same rule starts over (3 hits that day re-cache it).

export interface MediaCachePolicy {
	/** Cache after more than this many hits on the same UTC day (default 2). */
	hitsPerDay: number;
	/** Days a cached derivative stays alive after its last hit (default 5; 0 disables caching). */
	ttlDays: number;
}

export interface MediaCacheState {
	/** UTC day ("YYYY-MM-DD") the hit counter belongs to. */
	day: string;
	hitsToday: number;
	/** Epoch ms until which the cached derivative is valid; 0 / past = not cached. */
	cachedUntil: number;
	/** Which derivative is cached (e.g. "w1200"), or null. */
	cacheKey: string | null;
}

export interface MediaCacheDecision {
	state: MediaCacheState;
	/** True when a valid cached file exists → serve it from disk and reset its timer. */
	hitCached: boolean;
	/** True when the derivative should be generated, written to the cache and kept for the TTL. */
	shouldCacheNow: boolean;
}

export const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** UTC calendar day key for a timestamp, e.g. "2026-12-27". */
export function utcDayKey(ms: number): string {
	const date = new Date(ms);
	const y = date.getUTCFullYear();
	const m = String(date.getUTCMonth() + 1).padStart(2, '0');
	const d = String(date.getUTCDate()).padStart(2, '0');
	return `${y}-${m}-${d}`;
}

/** Cache key for a derivative limited to `maxEdge` pixels. */
export function derivativeCacheKey(maxEdge: number): string {
	return `w${Math.round(maxEdge)}`;
}

function sanitizePolicy(policy: MediaCachePolicy): MediaCachePolicy {
	return {
		hitsPerDay: Math.max(0, Math.floor(policy.hitsPerDay)),
		ttlDays: Math.max(0, Math.min(3650, policy.ttlDays))
	};
}

/**
 * Apply one request hit to the cache state.
 *  - `cacheFileExists`: true when the derivative file for `cacheKey` is present on disk.
 *  - A valid cached entry (same key, file present, `cachedUntil > now`) is served from disk and
 *    its expiry is pushed to `now + ttlDays`.
 *  - Otherwise the hit is counted for today's UTC day; once the count is greater than
 *    `hitsPerDay` the caller should build the derivative and cache it for `ttlDays`.
 */
export function decideMediaCacheHit(
	prev: MediaCacheState | null,
	now: number,
	cacheKey: string,
	policyInput: MediaCachePolicy,
	cacheFileExists: boolean
): MediaCacheDecision {
	const policy = sanitizePolicy(policyInput);
	const today = utcDayKey(now);
	const day = prev?.day ?? today;
	const hitsToday = (day === today && prev ? prev.hitsToday : 0) + 1;
	const ttlMs = policy.ttlDays * MS_PER_DAY;

	if (ttlMs > 0 && prev && prev.cacheKey === cacheKey && prev.cachedUntil > now && cacheFileExists) {
		return {
			state: { day: today, hitsToday, cachedUntil: now + ttlMs, cacheKey },
			hitCached: true,
			shouldCacheNow: false
		};
	}

	const shouldCacheNow = ttlMs > 0 && hitsToday > policy.hitsPerDay;
	return {
		state: {
			day: today,
			hitsToday,
			cachedUntil: shouldCacheNow ? now + ttlMs : 0,
			cacheKey: shouldCacheNow ? cacheKey : null
		},
		hitCached: false,
		shouldCacheNow
	};
}

/** True when a cached entry is past its expiry at `now`. */
export function isCacheExpired(state: Pick<MediaCacheState, 'cachedUntil'>, now: number): boolean {
	return state.cachedUntil > 0 && state.cachedUntil <= now;
}

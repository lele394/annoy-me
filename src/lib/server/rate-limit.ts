import { ApiError } from './http';

interface Bucket {
	count: number;
	resetAt: number;
}

const buckets = new Map<string, Bucket>();
let lastSweep = 0;

function sweep(now: number): void {
	if (now - lastSweep < 60_000) return;
	lastSweep = now;
	for (const [key, bucket] of buckets) {
		if (bucket.resetAt <= now) buckets.delete(key);
	}
}

/** Fixed-window in-memory limiter. Single-process deployment, so this is sufficient. */
export function checkRateLimit(key: string, limit: number, windowMs: number): void {
	const now = Date.now();
	sweep(now);
	const bucket = buckets.get(key);
	if (!bucket || bucket.resetAt <= now) {
		buckets.set(key, { count: 1, resetAt: now + windowMs });
		return;
	}
	if (bucket.count >= limit) {
		const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
		throw new ApiError(429, 'rate_limited', 'Slow down a little — try again shortly.', undefined, {
			'retry-after': String(retryAfter)
		});
	}
	bucket.count += 1;
}

export function resetRateLimits(): void {
	buckets.clear();
}

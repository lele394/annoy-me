import { beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../src/lib/server/http.ts';
import { checkRateLimit, resetRateLimits } from '../src/lib/server/rate-limit.ts';

describe('checkRateLimit', () => {
	beforeEach(() => resetRateLimits());

	it('allows requests up to the limit and then throws 429 with Retry-After', () => {
		for (let i = 0; i < 3; i += 1) checkRateLimit('unit-key', 3, 60_000);
		let error: unknown;
		try {
			checkRateLimit('unit-key', 3, 60_000);
		} catch (err) {
			error = err;
		}
		expect(error).toBeInstanceOf(ApiError);
		const apiError = error as ApiError;
		expect(apiError.status).toBe(429);
		expect(apiError.code).toBe('rate_limited');
		expect(Number(apiError.headers?.['retry-after'])).toBeGreaterThan(0);
	});

	it('tracks buckets independently', () => {
		checkRateLimit('a', 1, 60_000);
		expect(() => checkRateLimit('b', 1, 60_000)).not.toThrow();
		expect(() => checkRateLimit('a', 1, 60_000)).toThrow(ApiError);
	});

	it('resets after the window', async () => {
		checkRateLimit('window-key', 1, 15);
		expect(() => checkRateLimit('window-key', 1, 15)).toThrow(ApiError);
		await new Promise((resolve) => setTimeout(resolve, 25));
		expect(() => checkRateLimit('window-key', 1, 15)).not.toThrow();
	});
});

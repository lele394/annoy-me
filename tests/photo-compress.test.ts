import { describe, expect, it } from 'vitest';
import { fitCompactPhoto } from '../src/lib/shared/photo-compress.ts';
import { LIMITS } from '../src/lib/shared/constants.ts';

describe('compact Send photo box (1080p class, ≤ 512 KB)', () => {
	it('uses a 1080p short edge and a 1920 px long edge cap with a 512 KB budget', () => {
		expect(LIMITS.sendPhotoMaxShortEdge).toBe(1080);
		expect(LIMITS.sendPhotoMaxLongEdge).toBe(1920);
		expect(LIMITS.sendPhotoMaxBytes).toBe(512 * 1024);
	});

	it('fits 16:9, 4:3 and portrait photos into 1080p', () => {
		expect(fitCompactPhoto(3840, 2160)).toEqual({ width: 1920, height: 1080 });
		expect(fitCompactPhoto(4032, 3024)).toEqual({ width: 1440, height: 1080 });
		expect(fitCompactPhoto(3024, 4032)).toEqual({ width: 1080, height: 1440 });
		expect(fitCompactPhoto(4000, 3000)).toEqual({ width: 1440, height: 1080 });
		expect(fitCompactPhoto(3000, 4000)).toEqual({ width: 1080, height: 1440 });
	});

	it('never enlarges photos that already fit', () => {
		expect(fitCompactPhoto(1920, 1080)).toEqual({ width: 1920, height: 1080 });
		expect(fitCompactPhoto(1080, 1920)).toEqual({ width: 1080, height: 1920 });
		expect(fitCompactPhoto(800, 600)).toEqual({ width: 800, height: 600 });
		expect(fitCompactPhoto(320, 240)).toEqual({ width: 320, height: 240 });
	});

	it('caps very tall screenshots and panoramas by the 1920 px long edge', () => {
		expect(fitCompactPhoto(1080, 4000)).toEqual({ width: 518, height: 1920 });
		expect(fitCompactPhoto(8000, 1000)).toEqual({ width: 1920, height: 240 });
		expect(fitCompactPhoto(6000, 6000)).toEqual({ width: 1080, height: 1080 });
	});

	it('keeps every dimension inside the box and at least 1 px for arbitrary inputs', () => {
		const cases: Array<[number, number]> = [
			[1, 1],
			[12, 4000],
			[4000, 12],
			[2560, 1440],
			[1440, 2560],
			[5000, 3750],
			[1000, 3000],
			[1, 9999],
			[0, 100],
			[Number.NaN, 100]
		];
		for (const [w, h] of cases) {
			const out = fitCompactPhoto(w, h);
			expect(out.width).toBeGreaterThanOrEqual(1);
			expect(out.height).toBeGreaterThanOrEqual(1);
			expect(Math.min(out.width, out.height)).toBeLessThanOrEqual(LIMITS.sendPhotoMaxShortEdge);
			expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(LIMITS.sendPhotoMaxLongEdge);
			// Aspect ratio preserved (within rounding of a pixel) for non-degenerate sizes.
			const sourceW = Number.isFinite(w) && w > 0 ? w : 1;
			const sourceH = Number.isFinite(h) && h > 0 ? h : 1;
			if (Math.min(sourceW, sourceH) >= 100) {
				expect(Math.abs(out.width / out.height - sourceW / sourceH)).toBeLessThan(0.02);
			}
		}
	});
});

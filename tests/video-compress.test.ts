import { describe, expect, it } from 'vitest';
import { LIMITS } from '../src/lib/shared/constants.ts';
import { fitVideoBox, planVideoCompression } from '../src/lib/shared/video-compress.ts';

const MB = 1024 * 1024;

describe('1080p/FHD video box', () => {
	it('caps resolution at a 1080 short edge and 1920 long edge', () => {
		expect(LIMITS.videoMaxShortEdge).toBe(1080);
		expect(LIMITS.videoMaxLongEdge).toBe(1920);
		expect(fitVideoBox(3840, 2160)).toEqual({ width: 1920, height: 1080 });
		expect(fitVideoBox(2560, 1440)).toEqual({ width: 1920, height: 1080 });
		expect(fitVideoBox(4096, 2160)).toEqual({ width: 1920, height: 1013 });
		expect(fitVideoBox(4032, 3024)).toEqual({ width: 1440, height: 1080 });
		expect(fitVideoBox(3024, 4032)).toEqual({ width: 1080, height: 1440 });
		expect(fitVideoBox(2160, 3840)).toEqual({ width: 1080, height: 1920 });
		expect(fitVideoBox(6000, 6000)).toEqual({ width: 1080, height: 1080 });
	});

	it('never enlarges videos that already fit the box', () => {
		expect(fitVideoBox(1920, 1080)).toEqual({ width: 1920, height: 1080 });
		expect(fitVideoBox(1080, 1920)).toEqual({ width: 1080, height: 1920 });
		expect(fitVideoBox(1280, 720)).toEqual({ width: 1280, height: 720 });
		expect(fitVideoBox(640, 480)).toEqual({ width: 640, height: 480 });
	});

	it('keeps arbitrary / invalid dimensions at least 1 px inside the box', () => {
		for (const [w, h] of [
			[1, 1],
			[12, 4000],
			[4000, 12],
			[0, 100],
			[Number.NaN, 100],
			[1921, 1081]
		]) {
			const out = fitVideoBox(w, h);
			expect(out.width).toBeGreaterThanOrEqual(1);
			expect(out.height).toBeGreaterThanOrEqual(1);
			expect(Math.min(out.width, out.height)).toBeLessThanOrEqual(LIMITS.videoMaxShortEdge);
			expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(LIMITS.videoMaxLongEdge);
		}
	});
});

describe('video compression plan (bitrate + byte budget)', () => {
	it('re-encodes 4K clips at 1080p with the full target bitrate and 96 kbps audio', () => {
		const plan = planVideoCompression({
			width: 3840,
			height: 2160,
			durationSec: 60,
			originalBytes: 120 * MB,
			maxBytes: 90 * MB
		});
		expect(plan.width).toBe(1920);
		expect(plan.height).toBe(1080);
		expect(plan.downscaled).toBe(true);
		expect(plan.videoBitsPerSecond).toBe(LIMITS.videoTargetBitrateBps);
		expect(plan.audioBitsPerSecond).toBe(96_000);
	});

	it('scales the target bitrate with the pixel count and never below the floor', () => {
		const hd = planVideoCompression({ width: 1280, height: 720, durationSec: 30, originalBytes: 60 * MB });
		expect(hd.downscaled).toBe(false);
		expect(hd.videoBitsPerSecond).toBe(Math.round(LIMITS.videoTargetBitrateBps * (1280 * 720) / (1920 * 1080)));
		const tiny = planVideoCompression({ width: 320, height: 240, durationSec: 5, originalBytes: 5 * MB });
		expect(tiny.videoBitsPerSecond).toBe(LIMITS.videoMinBitrateBps);
	});

	it('never targets more than 85% of the source effective bitrate (small clips do not grow)', () => {
		const plan = planVideoCompression({
			width: 1280,
			height: 720,
			durationSec: 10,
			originalBytes: 1 * MB
		});
		expect(plan.videoBitsPerSecond).toBe(Math.round(((1 * MB * 8) / 10) * 0.85));
		const already1080p = planVideoCompression({ width: 1920, height: 1080, durationSec: 120, originalBytes: 2000 * MB });
		expect(already1080p.downscaled).toBe(false);
		expect(already1080p.videoBitsPerSecond).toBe(LIMITS.videoTargetBitrateBps);
	});

	it('caps video bitrate so 85% of maxBytes covers video + audio for the whole duration', () => {
		const maxBytes = 60 * MB;
		const durationSec = 600;
		const plan = planVideoCompression({
			width: 3840,
			height: 2160,
			durationSec,
			originalBytes: 900 * MB,
			maxBytes
		});
		const budgetBytes =
			((plan.videoBitsPerSecond + plan.audioBitsPerSecond) * durationSec) / 8;
		expect(budgetBytes).toBeLessThanOrEqual(maxBytes * 0.86);
		expect(plan.videoBitsPerSecond).toBeLessThan(LIMITS.videoTargetBitrateBps);
	});

	it('skips duration/size caps when duration is unknown', () => {
		const plan = planVideoCompression({
			width: 3840,
			height: 2160,
			durationSec: null,
			originalBytes: 20 * MB,
			maxBytes: 60 * MB
		});
		expect(plan.width).toBe(1920);
		expect(plan.height).toBe(1080);
		expect(plan.videoBitsPerSecond).toBe(LIMITS.videoTargetBitrateBps);
	});

	it('always returns sane positive bitrates', () => {
		for (const input of [
			{ width: 0, height: 0, durationSec: 0, originalBytes: 0, maxBytes: 1 },
			{ width: 8000, height: 8000, durationSec: 1, originalBytes: 1, maxBytes: 1 },
			{ width: 1920, height: 1080, durationSec: -5, originalBytes: -1, maxBytes: -1 }
		]) {
			const plan = planVideoCompression(input);
			expect(plan.videoBitsPerSecond).toBeGreaterThanOrEqual(100_000);
			expect(plan.videoBitsPerSecond).toBeLessThanOrEqual(12_000_000);
			expect(plan.audioBitsPerSecond).toBe(96_000);
		}
	});
});

// Shared plan for on-device video compression (1080p/FHD box). Pure so the browser encoder and the
// tests agree on output dimensions, bitrate target and the destination byte budget.
import { LIMITS } from './constants.ts';
import type { PhotoDimensions } from './photo-compress.ts';

/**
 * Fit a video frame into the 1080p/FHD box without ever enlarging it: shortest side ≤ 1080 px and
 * longest side ≤ 1920 px (16:9 → 1920×1080, 4:3 → 1440×1080, portrait 9:16 → 1080×1920; smaller
 * clips keep their dimensions and are still re-encoded).
 */
export function fitVideoBox(width: number, height: number): PhotoDimensions {
	const w = Math.max(1, Math.round(Number.isFinite(width) ? width : 1));
	const h = Math.max(1, Math.round(Number.isFinite(height) ? height : 1));
	const scale = Math.min(
		1,
		LIMITS.videoMaxShortEdge / Math.min(w, h),
		LIMITS.videoMaxLongEdge / Math.max(w, h)
	);
	if (scale >= 1) return { width: w, height: h };
	return {
		width: Math.max(1, Math.round(w * scale)),
		height: Math.max(1, Math.round(h * scale))
	};
}

export interface VideoCompressionPlanInput {
	width: number;
	height: number;
	durationSec?: number | null;
	originalBytes?: number | null;
	/** Output byte budget (the compressed video is kept within this when duration is known). */
	maxBytes?: number | null;
}

export interface VideoCompressionPlan {
	/** Output frame dimensions (inside the 1080p box, never enlarged). */
	width: number;
	height: number;
	videoBitsPerSecond: number;
	audioBitsPerSecond: number;
	/** True when the frame was scaled down to fit the 1080p box. */
	downscaled: boolean;
}

/**
 * Pick output dimensions and bitrates for one clip:
 *  - bitrate scales with the output pixel count from `videoTargetBitrateBps` at 1920×1080;
 *  - never exceeds ~85% of the source's effective bitrate (so already-small clips don't grow);
 *  - capped so ~85% of `maxBytes` covers video + audio for the clip's duration.
 */
export function planVideoCompression(input: VideoCompressionPlanInput): VideoCompressionPlan {
	const sourceW = Math.max(1, Math.round(Number.isFinite(input.width) ? input.width : 1));
	const sourceH = Math.max(1, Math.round(Number.isFinite(input.height) ? input.height : 1));
	const fitted = fitVideoBox(sourceW, sourceH);
	const fullArea = LIMITS.videoMaxLongEdge * LIMITS.videoMaxShortEdge;
	const areaScaled = Math.round(
		LIMITS.videoTargetBitrateBps * Math.min(1, (fitted.width * fitted.height) / fullArea)
	);
	const audioBitsPerSecond = LIMITS.videoAudioBitrateBps;
	const duration =
		typeof input.durationSec === 'number' && Number.isFinite(input.durationSec) && input.durationSec > 0
			? input.durationSec
			: null;
	const originalBytes =
		typeof input.originalBytes === 'number' &&
		Number.isFinite(input.originalBytes) &&
		input.originalBytes > 0
			? input.originalBytes
			: null;
	const maxBytes =
		typeof input.maxBytes === 'number' && Number.isFinite(input.maxBytes) && input.maxBytes > 0
			? input.maxBytes
			: null;

	let videoBitsPerSecond = Math.max(LIMITS.videoMinBitrateBps, areaScaled);
	if (duration !== null && originalBytes !== null) {
		const sourceBps = (originalBytes * 8) / duration;
		videoBitsPerSecond = Math.min(
			videoBitsPerSecond,
			Math.max(LIMITS.videoMinBitrateBps, Math.round(sourceBps * 0.85))
		);
	}
	if (duration !== null && maxBytes !== null) {
		const budgetForVideo = Math.floor((maxBytes * 8 * 0.85) / duration) - audioBitsPerSecond;
		videoBitsPerSecond = Math.min(
			videoBitsPerSecond,
			Math.max(LIMITS.videoMinBitrateBps, budgetForVideo)
		);
	}
	videoBitsPerSecond = Math.max(100_000, Math.min(12_000_000, Math.round(videoBitsPerSecond)));
	return {
		width: fitted.width,
		height: fitted.height,
		videoBitsPerSecond,
		audioBitsPerSecond,
		downscaled: fitted.width !== sourceW || fitted.height !== sourceH
	};
}

// Shared geometry for Send → Picture "compact" photos (1080p class, ≤ 512 KB). Used on-device
// (client/images.ts) and by the server's `compact` upload preset so both agree on the box.
import { LIMITS } from './constants.ts';

export interface PhotoDimensions {
	width: number;
	height: number;
}

/**
 * Fit a photo into the compact Send box without ever enlarging it: shortest side ≤ 1080 px and
 * longest side ≤ 1920 px. 16:9 → 1920×1080, 4:3 → 1440×1080, portrait 3:4 → 1080×1440, tall
 * screenshots → ≤ 1920 px long edge, small pictures stay as they are.
 */
export function fitCompactPhoto(width: number, height: number): PhotoDimensions {
	const w = Math.max(1, Math.round(Number.isFinite(width) ? width : 1));
	const h = Math.max(1, Math.round(Number.isFinite(height) ? height : 1));
	const shortEdge = Math.min(w, h);
	const longEdge = Math.max(w, h);
	const scale = Math.min(
		1,
		LIMITS.sendPhotoMaxShortEdge / shortEdge,
		LIMITS.sendPhotoMaxLongEdge / longEdge
	);
	if (scale >= 1) return { width: w, height: h };
	return {
		width: Math.max(1, Math.round(w * scale)),
		height: Math.max(1, Math.round(h * scale))
	};
}

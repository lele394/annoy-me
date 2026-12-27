// Sticker colour for a Spicy spiciness grade (0–5): blue at 0 → violet → magenta → rose → red at 5.
//
// The hue sweeps the long way round from the app's sky blue (#6b9bff, 220.5°) through violet and
// magenta to the coral red (#ff6b5c, 5.5° + 360°), while saturation stays at 100 % and lightness
// eases from 71 % to 68 %. The two ends are exactly the sky/coral accent tokens, so the rating
// circle and pills sit in the same palette as the rest of the app. Shared by the Spicy Timeline
// tile circle, the detail-sheet rating block and tests.

import { LIMITS } from './constants.ts';

function clampRating(rating: number): number {
	if (!Number.isFinite(rating)) return LIMITS.spicyRatingMin;
	return Math.min(LIMITS.spicyRatingMax, Math.max(LIMITS.spicyRatingMin, rating));
}

/** HSL (h in degrees, s/l in 0–100) → lowercase "#rrggbb". */
function hslToHex(hue: number, sat: number, light: number): string {
	const h = ((hue % 360) + 360) % 360;
	const s = sat / 100;
	const l = light / 100;
	const c = (1 - Math.abs(2 * l - 1)) * s;
	const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
	const m = l - c / 2;
	let r = 0;
	let g = 0;
	let b = 0;
	if (h < 60) [r, g, b] = [c, x, 0];
	else if (h < 120) [r, g, b] = [x, c, 0];
	else if (h < 180) [r, g, b] = [0, c, x];
	else if (h < 240) [r, g, b] = [0, x, c];
	else if (h < 300) [r, g, b] = [x, 0, c];
	else [r, g, b] = [c, 0, x];
	const byte = (value: number) =>
		Math.round((value + m) * 255)
			.toString(16)
			.padStart(2, '0');
	return `#${byte(r)}${byte(g)}${byte(b)}`;
}

/** Background colour for a spiciness grade: 0 = blue, 5 = red (blue → violet → magenta → red). */
export function ratingColor(rating: number): string {
	const clamped = clampRating(rating);
	const t = (clamped - LIMITS.spicyRatingMin) / (LIMITS.spicyRatingMax - LIMITS.spicyRatingMin);
	const hue = 220.5 + (365.5 - 220.5) * t;
	const light = 71 - (71 - 68) * t;
	return hslToHex(hue, 100, light);
}

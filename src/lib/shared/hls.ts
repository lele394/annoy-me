// HLS (hue, lightness, saturation) colour helpers for the custom colour picker. Pure functions so
// the wheel / slider conversions can be unit-tested without a DOM.
//
// H is degrees 0..360 (0 = red, 120 = green, 240 = blue); S and L are percentages 0..100.
// The UI calls the lightness axis "luminance" — that is the slider under the HLS circle.

import { normalizeHexColor } from './flood-fill.ts';

export interface Rgb {
	r: number;
	g: number;
	b: number;
}

export interface Hls {
	/** Hue in degrees [0, 360). */
	h: number;
	/** Saturation percentage [0, 100]. */
	s: number;
	/** Lightness (luminance) percentage [0, 100]. */
	l: number;
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

/** Wrap any hue (degrees) into [0, 360). */
export function normalizeHue(h: number): number {
	if (!Number.isFinite(h)) return 0;
	return ((h % 360) + 360) % 360;
}

/** HLS → RGB (channels rounded to 0..255). */
export function hlsToRgb(h: number, s: number, l: number): Rgb {
	const hue = normalizeHue(h);
	const sat = clamp(s, 0, 100) / 100;
	const light = clamp(l, 0, 100) / 100;
	const chroma = (1 - Math.abs(2 * light - 1)) * sat;
	const hp = hue / 60;
	const x = chroma * (1 - Math.abs((hp % 2) - 1));
	let r = 0;
	let g = 0;
	let b = 0;
	if (hp < 1) {
		r = chroma;
		g = x;
	} else if (hp < 2) {
		r = x;
		g = chroma;
	} else if (hp < 3) {
		g = chroma;
		b = x;
	} else if (hp < 4) {
		g = x;
		b = chroma;
	} else if (hp < 5) {
		r = x;
		b = chroma;
	} else {
		r = chroma;
		b = x;
	}
	const m = light - chroma / 2;
	return {
		r: Math.round(clamp(r + m, 0, 1) * 255),
		g: Math.round(clamp(g + m, 0, 1) * 255),
		b: Math.round(clamp(b + m, 0, 1) * 255)
	};
}

/** RGB (0..255) → HLS; greys keep h = 0. */
export function rgbToHls(r: number, g: number, b: number): Hls {
	const rn = clamp(r, 0, 255) / 255;
	const gn = clamp(g, 0, 255) / 255;
	const bn = clamp(b, 0, 255) / 255;
	const max = Math.max(rn, gn, bn);
	const min = Math.min(rn, gn, bn);
	const delta = max - min;
	const l = (max + min) / 2;
	let h = 0;
	let s = 0;
	if (delta > 0) {
		const denominator = 2 - max - min;
		s = (max + min > 1 ? (denominator > 0 ? delta / denominator : 0) : delta / (max + min)) * 100;
		if (max === rn) h = (gn - bn) / delta + (gn < bn ? 6 : 0);
		else if (max === gn) h = (bn - rn) / delta + 2;
		else h = (rn - gn) / delta + 4;
		h *= 60;
	}
	return { h: normalizeHue(h), s: clamp(s, 0, 100), l: clamp(l * 100, 0, 100) };
}

function hexByte(value: number): string {
	return clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0');
}

/** RGB → lowercase "#rrggbb". */
export function rgbToHex(rgb: Rgb): string {
	return `#${hexByte(rgb.r)}${hexByte(rgb.g)}${hexByte(rgb.b)}`;
}

/** HLS → lowercase "#rrggbb". */
export function hlsToHex(h: number, s: number, l: number): string {
	return rgbToHex(hlsToRgb(h, s, l));
}

/** "#rgb" / "#rrggbb" → HLS (null when invalid). */
export function hexToHls(hex: string): Hls | null {
	const normalized = normalizeHexColor(hex);
	if (!normalized) return null;
	return rgbToHls(
		Number.parseInt(normalized.slice(1, 3), 16),
		Number.parseInt(normalized.slice(3, 5), 16),
		Number.parseInt(normalized.slice(5, 7), 16)
	);
}

/** CSS `hsl()` string for gradients (rounded channels). */
export function hlsCss(h: number, s: number, l: number): string {
	return `hsl(${Math.round(normalizeHue(h))} ${Math.round(clamp(s, 0, 100))}% ${Math.round(clamp(l, 0, 100))}%)`;
}

/** Ink or white content over an arbitrary colour fill (keeps icons/checks readable). */
export function contrastInk(hex: string): '#1f1b2d' | '#ffffff' {
	const normalized = normalizeHexColor(hex);
	if (!normalized) return '#1f1b2d';
	const r = Number.parseInt(normalized.slice(1, 3), 16);
	const g = Number.parseInt(normalized.slice(3, 5), 16);
	const b = Number.parseInt(normalized.slice(5, 7), 16);
	const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
	return luminance > 0.62 ? '#1f1b2d' : '#ffffff';
}

/** Rotate the hue of a hex colour by `degrees` (saturation and lightness unchanged). */
export function shiftHue(hex: string, degrees: number): string {
	const hls = hexToHls(hex);
	if (!hls) return hex;
	return hlsToHex(hls.h + degrees, hls.s, hls.l);
}

function wcagLuminance(hex: string): number | null {
	const normalized = normalizeHexColor(hex);
	if (!normalized) return null;
	const linear = [1, 3, 5].map((offset) => {
		const channel = Number.parseInt(normalized.slice(offset, offset + 2), 16) / 255;
		return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

/** WCAG contrast ratio between two hex colours (1 when either is invalid). */
export function contrastRatio(a: string, b: string): number {
	const la = wcagLuminance(a);
	const lb = wcagLuminance(b);
	if (la === null || lb === null) return 1;
	const lighter = Math.max(la, lb);
	const darker = Math.min(la, lb);
	return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Icon colour for a drop sitting on a filled custom-colour swatch: the fill's complementary hue
 * (180° around the HLS circle, same saturation/lightness) so it stays visible on any hue. Greys
 * and low-contrast pairs fall back to ink/white contrast so the drop never disappears.
 */
export function complementaryInk(hex: string): string {
	const fallback = contrastInk(hex);
	const shifted = shiftHue(hex, 180);
	// 1.7 keeps the hue-flipped drop readable for most chromatic fills (e.g. Sky ↔ #ffcf6b is 1.85)
	// while near-greys, very dark/light fills and washed-out pairs still get clean ink/white.
	return contrastRatio(hex, shifted) >= 1.7 ? shifted : fallback;
}

// Paint-bucket flood fill on an RGBA pixel buffer + small colour helpers for the drawing canvas.
// Pure functions so the fill logic can be unit-tested without a DOM canvas.

export interface Rgba {
	r: number;
	g: number;
	b: number;
	a: number;
}

/**
 * Per-channel tolerance used by the drawing canvas' paint bucket. It smooths anti-aliased stroke
 * edges without eating outlines: the closest outline/background pair is Ink (#1f1b2d) on Night
 * (#17141f), whose largest channel difference is 14 — so the tolerance must stay below 14 or a
 * fill on the Night background would leak through ink outlines (see tests/drawing.test.ts).
 */
export const FILL_TOLERANCE = 12;

/** Parse "#rgb" / "#rrggbb" (or without "#") into a lowercase "#rrggbb"; null when invalid. */
export function normalizeHexColor(value: string): string | null {
	const raw = value.trim().replace(/^#/, '');
	if (/^[0-9a-fA-F]{3}$/.test(raw)) {
		const expanded = raw
			.split('')
			.map((ch) => ch + ch)
			.join('');
		return `#${expanded.toLowerCase()}`;
	}
	if (/^[0-9a-fA-F]{6}$/.test(raw)) return `#${raw.toLowerCase()}`;
	return null;
}

/** "#rrggbb" → { r, g, b, a } (alpha defaults to 255); null when the hex is invalid. */
export function hexToRgba(hex: string, alpha = 255): Rgba | null {
	const normalized = normalizeHexColor(hex);
	if (!normalized) return null;
	return {
		r: Number.parseInt(normalized.slice(1, 3), 16),
		g: Number.parseInt(normalized.slice(3, 5), 16),
		b: Number.parseInt(normalized.slice(5, 7), 16),
		a: Math.max(0, Math.min(255, Math.round(alpha)))
	};
}

/** { r, g, b, a } → lowercase "#rrggbb" (alpha ignored). */
export function rgbaToHex(color: Rgba): string {
	const part = (value: number) =>
		Math.max(0, Math.min(255, Math.round(value)))
			.toString(16)
			.padStart(2, '0');
	return `#${part(color.r)}${part(color.g)}${part(color.b)}`;
}

function channelClose(a: number, b: number, tolerance: number): boolean {
	return Math.abs(a - b) <= tolerance;
}

/**
 * 4-connected scanline flood fill on an RGBA buffer (`width * height * 4` bytes, e.g.
 * `CanvasRenderingContext2D.getImageData().data`). Every pixel connected to (startX, startY) whose
 * RGBA is within `tolerance` (0–255, per channel) of the seed colour is replaced with `fill`.
 * Returns the number of pixels changed (0 when out of bounds or the region already has that colour).
 */
export function floodFill(
	data: Uint8ClampedArray,
	width: number,
	height: number,
	startX: number,
	startY: number,
	fill: Rgba,
	tolerance = 0
): number {
	const w = Math.floor(width);
	const h = Math.floor(height);
	const sx = Math.floor(startX);
	const sy = Math.floor(startY);
	if (w <= 0 || h <= 0 || data.length < w * h * 4) return 0;
	if (sx < 0 || sy < 0 || sx >= w || sy >= h) return 0;
	const tol = Math.max(0, Math.min(255, tolerance));
	const fr = Math.max(0, Math.min(255, Math.round(fill.r)));
	const fg = Math.max(0, Math.min(255, Math.round(fill.g)));
	const fb = Math.max(0, Math.min(255, Math.round(fill.b)));
	const fa = Math.max(0, Math.min(255, Math.round(fill.a)));

	const seedIndex = (sy * w + sx) * 4;
	const sr = data[seedIndex];
	const sg = data[seedIndex + 1];
	const sb = data[seedIndex + 2];
	const sa = data[seedIndex + 3];
	// Fill colour equals the seed colour → nothing to paint.
	if (
		channelClose(sr, fr, 0) &&
		channelClose(sg, fg, 0) &&
		channelClose(sb, fb, 0) &&
		channelClose(sa, fa, 0)
	) {
		return 0;
	}

	const matches = (index: number): boolean =>
		channelClose(data[index], sr, tol) &&
		channelClose(data[index + 1], sg, tol) &&
		channelClose(data[index + 2], sb, tol) &&
		channelClose(data[index + 3], sa, tol);

	const paint = (index: number): void => {
		data[index] = fr;
		data[index + 1] = fg;
		data[index + 2] = fb;
		data[index + 3] = fa;
	};

	let changed = 0;
	// Stack of seed pixels: [x, y, x, y, …].
	const stack: number[] = [sx, sy];
	const push = (x: number, y: number) => {
		stack.push(x, y);
	};
	while (stack.length > 0) {
		const y = stack.pop() as number;
		const x = stack.pop() as number;
		const row = y * w;
		if (!matches((row + x) * 4)) continue;

		// Expand left and right over the matching span in this row.
		let left = x;
		while (left > 0 && matches((row + left - 1) * 4)) left -= 1;
		let right = x;
		while (right < w - 1 && matches((row + right + 1) * 4)) right += 1;

		for (let px = left; px <= right; px += 1) {
			const index = (row + px) * 4;
			if (!matches(index)) continue;
			paint(index);
			changed += 1;
		}

		// Seed matching runs on the rows above and below (one seed per contiguous run).
		for (const ny of [y - 1, y + 1]) {
			if (ny < 0 || ny >= h) continue;
			const nrow = ny * w;
			let px = left;
			while (px <= right) {
				if (!matches((nrow + px) * 4)) {
					px += 1;
					continue;
				}
				push(px, ny);
				px += 1;
				while (px <= right && matches((nrow + px) * 4)) px += 1;
			}
		}
	}
	return changed;
}

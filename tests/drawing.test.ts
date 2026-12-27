import { describe, expect, it } from 'vitest';
import {
	FILL_TOLERANCE,
	floodFill,
	hexToRgba,
	normalizeHexColor,
	rgbaToHex,
	type Rgba
} from '../src/lib/shared/flood-fill.ts';

const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 255 };
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 255 };
const RED: Rgba = { r: 255, g: 0, b: 0, a: 255 };
const CORAL: Rgba = { r: 255, g: 107, b: 92, a: 255 };

function makeBuffer(width: number, height: number, color: Rgba): Uint8ClampedArray {
	const data = new Uint8ClampedArray(width * height * 4);
	for (let i = 0; i < width * height; i += 1) setPixel(data, i, color);
	return data;
}

function setPixel(data: Uint8ClampedArray, index: number, color: Rgba): void {
	data[index * 4] = color.r;
	data[index * 4 + 1] = color.g;
	data[index * 4 + 2] = color.b;
	data[index * 4 + 3] = color.a;
}

function pixelAt(data: Uint8ClampedArray, width: number, x: number, y: number): Rgba {
	const i = (y * width + x) * 4;
	return { r: data[i], g: data[i + 1], b: data[i + 2], a: data[i + 3] };
}

/** Simple reference BFS flood fill for cross-checking the scanline implementation. */
function referenceFill(
	data: Uint8ClampedArray,
	width: number,
	height: number,
	sx: number,
	sy: number,
	fill: Rgba,
	tolerance: number
): number {
	const seed = pixelAt(data, width, sx, sy);
	const match = (p: Rgba) =>
		Math.abs(p.r - seed.r) <= tolerance &&
		Math.abs(p.g - seed.g) <= tolerance &&
		Math.abs(p.b - seed.b) <= tolerance &&
		Math.abs(p.a - seed.a) <= tolerance;
	if (match(fill) && seed.r === fill.r && seed.g === fill.g && seed.b === fill.b && seed.a === fill.a) {
		return 0;
	}
	const seen = new Set<number>();
	const queue: Array<[number, number]> = [[sx, sy]];
	let changed = 0;
	while (queue.length > 0) {
		const [x, y] = queue.pop() as [number, number];
		if (x < 0 || y < 0 || x >= width || y >= height) continue;
		const key = y * width + x;
		if (seen.has(key)) continue;
		if (!match(pixelAt(data, width, x, y))) continue;
		seen.add(key);
		setPixel(data, key, fill);
		changed += 1;
		queue.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
	}
	return changed;
}

describe('drawing colour helpers', () => {
	it('normalises hex colours from presets, short forms and typed input', () => {
		expect(normalizeHexColor('#6B9BFF')).toBe('#6b9bff');
		expect(normalizeHexColor('6b9bff')).toBe('#6b9bff');
		expect(normalizeHexColor('  #AbC  ')).toBe('#aabbcc');
		expect(normalizeHexColor('#123')).toBe('#112233');
		expect(normalizeHexColor('red')).toBeNull();
		expect(normalizeHexColor('#12345')).toBeNull();
		expect(normalizeHexColor('#gggggg')).toBeNull();
		expect(normalizeHexColor('')).toBeNull();
	});

	it('converts between hex and RGBA', () => {
		expect(hexToRgba('#ff6b5c')).toEqual({ r: 255, g: 107, b: 92, a: 255 });
		expect(hexToRgba('#000', 128)).toEqual({ r: 0, g: 0, b: 0, a: 128 });
		expect(hexToRgba('nope')).toBeNull();
		expect(rgbaToHex({ r: 255, g: 107, b: 92, a: 255 })).toBe('#ff6b5c');
		expect(rgbaToHex({ r: 300, g: -4, b: 15.6, a: 0 })).toBe('#ff0010');
	});
});

describe('paint bucket flood fill', () => {
	it('fills a whole uniform canvas and reports the changed pixel count', () => {
		const data = makeBuffer(4, 3, WHITE);
		expect(floodFill(data, 4, 3, 0, 0, RED)).toBe(12);
		for (let i = 0; i < 12; i += 1) expect(pixelAt(data, 4, i % 4, Math.floor(i / 4))).toEqual(RED);
	});

	it('stops at drawn outlines (4-connected, ignores diagonal gaps)', () => {
		// 5×5 white with a black wall in column 2 → filling the left side touches only the left 2 columns.
		const data = makeBuffer(5, 5, WHITE);
		for (let y = 0; y < 5; y += 1) setPixel(data, y * 5 + 2, BLACK);
		expect(floodFill(data, 5, 5, 0, 0, CORAL)).toBe(10);
		expect(pixelAt(data, 5, 1, 4)).toEqual(CORAL);
		expect(pixelAt(data, 5, 2, 2)).toEqual(BLACK);
		expect(pixelAt(data, 5, 3, 0)).toEqual(WHITE);
		expect(pixelAt(data, 5, 4, 4)).toEqual(WHITE);

		// Diagonal wall: (1,0) and (0,1) black isolate (0,0) from (1,1).
		const diag = makeBuffer(2, 2, WHITE);
		setPixel(diag, 1, BLACK);
		setPixel(diag, 2, BLACK);
		expect(floodFill(diag, 2, 2, 0, 0, RED)).toBe(1);
		expect(pixelAt(diag, 2, 0, 0)).toEqual(RED);
		expect(pixelAt(diag, 2, 1, 1)).toEqual(WHITE);
	});

	it('is a no-op when the region already has the fill colour or the seed is out of bounds', () => {
		const data = makeBuffer(3, 3, WHITE);
		expect(floodFill(data, 3, 3, 1, 1, { ...WHITE })).toBe(0);
		expect(floodFill(data, 3, 3, -1, 0, RED)).toBe(0);
		expect(floodFill(data, 3, 3, 3, 0, RED)).toBe(0);
		expect(floodFill(data, 3, 3, 0, 3, RED)).toBe(0);
		expect(floodFill(data, 0, 0, 0, 0, RED)).toBe(0);
		expect(floodFill(data, 3, 3, 0, 0, CORAL)).toBe(9);
		// Filling the same region again with the same colour changes nothing.
		expect(floodFill(data, 3, 3, 0, 0, CORAL)).toBe(0);
	});

	it('uses a per-channel tolerance around the seed colour (not a drifting chain)', () => {
		// Three horizontal bands: 100, 110, 120. With tolerance 15 the 110 band joins the seed (100)
		// but the 120 band is 20 away from the seed, so it must stay untouched.
		const data = makeBuffer(1, 3, { r: 100, g: 100, b: 100, a: 255 });
		setPixel(data, 1, { r: 110, g: 100, b: 100, a: 255 });
		setPixel(data, 2, { r: 120, g: 100, b: 100, a: 255 });
		expect(floodFill(data, 1, 3, 0, 0, RED, 15)).toBe(2);
		expect(pixelAt(data, 1, 0, 0)).toEqual(RED);
		expect(pixelAt(data, 1, 0, 1)).toEqual(RED);
		expect(pixelAt(data, 1, 0, 2)).toEqual({ r: 120, g: 100, b: 100, a: 255 });

		// A tight tolerance leaves near-colour pixels alone.
		const near = makeBuffer(2, 1, { r: 100, g: 100, b: 100, a: 255 });
		setPixel(near, 1, { r: 110, g: 100, b: 100, a: 255 });
		expect(floodFill(near, 2, 1, 0, 0, RED, 8)).toBe(1);
		expect(pixelAt(near, 2, 1, 0)).toEqual({ r: 110, g: 100, b: 100, a: 255 });
	});

	it('keeps anti-aliased outline pixels and respects alpha', () => {
		// Seed is transparent; an opaque pixel blocks, another transparent pixel across it stays clear.
		const data = makeBuffer(3, 1, { r: 0, g: 0, b: 0, a: 0 });
		setPixel(data, 1, { r: 0, g: 0, b: 0, a: 255 });
		expect(floodFill(data, 3, 1, 0, 0, { r: 255, g: 0, b: 0, a: 255 })).toBe(1);
		expect(pixelAt(data, 3, 0, 0)).toEqual({ r: 255, g: 0, b: 0, a: 255 });
		expect(pixelAt(data, 3, 1, 0)).toEqual({ r: 0, g: 0, b: 0, a: 255 });
		expect(pixelAt(data, 3, 2, 0)).toEqual({ r: 0, g: 0, b: 0, a: 0 });
	});

	it('never leaks through an Ink outline on the Night background', () => {
		// Regression: Ink (#1f1b2d) and the Night background (#17141f) differ by at most 14 per
		// channel, so a bucket fill on Night must keep an ink outline intact when the tolerance is
		// below that. The drawing canvas uses FILL_TOLERANCE.
		const NIGHT = hexToRgba('#17141f')!;
		const INK = hexToRgba('#1f1b2d')!;
		expect(FILL_TOLERANCE).toBeLessThan(14);
		const size = 21;
		const data = makeBuffer(size, size, NIGHT);
		// 7×7 ink box centred in the night canvas.
		for (let i = 7; i <= 13; i += 1) {
			setPixel(data, 7 * size + i, INK);
			setPixel(data, 13 * size + i, INK);
			setPixel(data, i * size + 7, INK);
			setPixel(data, i * size + 13, INK);
		}
		const changed = floodFill(data, size, size, 10, 10, CORAL, FILL_TOLERANCE);
		// Interior is 5×5 = 25 pixels; the ink border and everything outside stay untouched.
		expect(changed).toBe(25);
		expect(pixelAt(data, size, 10, 10)).toEqual(CORAL);
		expect(pixelAt(data, size, 7, 10)).toEqual(INK);
		expect(pixelAt(data, size, 13, 10)).toEqual(INK);
		expect(pixelAt(data, size, 0, 0)).toEqual(NIGHT);
		expect(pixelAt(data, size, 16, 16)).toEqual(NIGHT);

		// Filling the area outside the box touches everything except the box + its border.
		const outside = floodFill(data, size, size, 0, 0, RED, FILL_TOLERANCE);
		expect(outside).toBe(size * size - 7 * 7);
		expect(pixelAt(data, size, 10, 10)).toEqual(CORAL);
		expect(pixelAt(data, size, 7, 7)).toEqual(INK);
	});

	it('agrees with a reference BFS fill on random two-colour mazes', () => {
		let seed = 0x1234abcd;
		const random = () => {
			// xorshift32 → deterministic pseudo-random mazes
			seed ^= seed << 13;
			seed ^= seed >>> 17;
			seed ^= seed << 5;
			return (seed >>> 0) / 0x1_0000_0000;
		};
		for (let round = 0; round < 40; round += 1) {
			const width = 6 + Math.floor(random() * 9);
			const height = 6 + Math.floor(random() * 9);
			const original = makeBuffer(width, height, WHITE);
			for (let i = 0; i < width * height; i += 1) {
				if (random() < 0.38) setPixel(original, i, BLACK);
			}
			const expected = new Uint8ClampedArray(original);
			const actual = new Uint8ClampedArray(original);
			const sx = Math.floor(random() * width);
			const sy = Math.floor(random() * height);
			const tolerance = Math.floor(random() * 3) * 20;
			const expectedCount = referenceFill(expected, width, height, sx, sy, CORAL, tolerance);
			const actualCount = floodFill(actual, width, height, sx, sy, CORAL, tolerance);
			expect(actualCount, `round ${round} count`).toBe(expectedCount);
			expect(Array.from(actual), `round ${round} pixels`).toEqual(Array.from(expected));
		}
	});
});

import { describe, expect, it } from 'vitest';
import { ratingColor } from '../src/lib/shared/rating-color.ts';

describe('ratingColor (spiciness 0–5 → blue to red)', () => {
	it('maps 0 to the sky-blue accent and 5 to the coral-red accent', () => {
		expect(ratingColor(0)).toBe('#6b9bff');
		expect(ratingColor(5)).toBe('#ff6b5c');
	});

	it('gives every grade its own colour shifting steadily from blue to red', () => {
		const colours = [0, 1, 2, 3, 4, 5].map((grade) => ratingColor(grade));
		expect(new Set(colours).size).toBe(6);
		expect(colours.every((hex) => /^#[0-9a-f]{6}$/.test(hex))).toBe(true);
		// Red minus blue rises at every step: blue-dominant at 0 → violet/magenta → red-dominant at 5.
		const warmth = colours.map((hex) => {
			const r = parseInt(hex.slice(1, 3), 16);
			const b = parseInt(hex.slice(5, 7), 16);
			return r - b;
		});
		expect(warmth[0]).toBeLessThan(0);
		expect(warmth[5]).toBeGreaterThan(0);
		for (let i = 1; i < warmth.length; i += 1) {
			expect(warmth[i]).toBeGreaterThan(warmth[i - 1]);
		}
	});

	it('clamps out-of-range or invalid grades to the 0–5 ends', () => {
		expect(ratingColor(-3)).toBe(ratingColor(0));
		expect(ratingColor(9)).toBe(ratingColor(5));
		expect(ratingColor(Number.NaN)).toBe(ratingColor(0));
	});
});

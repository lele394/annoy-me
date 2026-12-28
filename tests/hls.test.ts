import { describe, expect, it } from 'vitest';
import {
	complementaryInk,
	contrastInk,
	contrastRatio,
	hexToHls,
	hlsCss,
	hlsToHex,
	hlsToRgb,
	normalizeHue,
	rgbToHex,
	rgbToHls,
	shiftHue
} from '../src/lib/shared/hls.ts';

describe('HLS colour helpers (colour picker wheel + luminance slider)', () => {
	it('maps the HLS primaries and greys to RGB/hex', () => {
		expect(hlsToHex(0, 100, 50)).toBe('#ff0000');
		expect(hlsToHex(120, 100, 50)).toBe('#00ff00');
		expect(hlsToHex(240, 100, 50)).toBe('#0000ff');
		expect(hlsToHex(60, 100, 50)).toBe('#ffff00');
		expect(hlsToHex(180, 100, 50)).toBe('#00ffff');
		expect(hlsToHex(300, 100, 50)).toBe('#ff00ff');
		expect(hlsToHex(0, 0, 50)).toBe('#808080');
		expect(hlsToHex(210, 80, 0)).toBe('#000000');
		expect(hlsToHex(210, 80, 100)).toBe('#ffffff');
		expect(hlsToRgb(0, 100, 50)).toEqual({ r: 255, g: 0, b: 0 });
		expect(rgbToHex({ r: 255, g: 107, b: 92 })).toBe('#ff6b5c');
	});

	it('normalises hue and clamps saturation/lightness', () => {
		expect(normalizeHue(-30)).toBe(330);
		expect(normalizeHue(390)).toBe(30);
		expect(normalizeHue(720)).toBe(0);
		expect(normalizeHue(Number.NaN)).toBe(0);
		expect(hlsToHex(360, 100, 50)).toBe('#ff0000');
		expect(hlsToHex(-120, 100, 50)).toBe('#0000ff');
		expect(hlsToHex(0, 150, 50)).toBe('#ff0000');
		expect(hlsToHex(0, 100, 150)).toBe('#ffffff');
	});

	it('converts hex → HLS → hex for app preset colours and greys', () => {
		for (const hex of ['#ff6b5c', '#ffd447', '#5bd69b', '#6b9bff', '#a77bff', '#1f1b2d', '#12ab34', '#ffffff', '#000000', '#808080']) {
			expect(hlsToHex2(hex)).toBe(hex);
		}
		const blue = hexToHls('#6b9bff');
		expect(blue).not.toBeNull();
		expect(blue!.h).toBeCloseTo(220.54, 1);
		expect(blue!.s).toBeCloseTo(100, 5);
		expect(blue!.l).toBeCloseTo(70.98, 1);
		const grey = hexToHls('#808080');
		expect(grey).not.toBeNull();
		expect(grey!.h).toBe(0);
		expect(grey!.s).toBe(0);
		expect(grey!.l).toBeCloseTo(50.196, 2);
		expect(hexToHls('#fff')).toEqual({ h: 0, s: 0, l: 100 });
		expect(hexToHls('nope')).toBeNull();
		expect(rgbToHls(255, 255, 255).l).toBe(100);
		expect(rgbToHls(0, 0, 0).l).toBe(0);
	});

	it('builds CSS hsl strings and contrast ink for swatches', () => {
		expect(hlsCss(219.4, 99.6, 70.6)).toBe('hsl(219 100% 71%)');
		expect(hlsCss(-30, 50, 50)).toBe('hsl(330 50% 50%)');
		expect(contrastInk('#ffd447')).toBe('#1f1b2d');
		expect(contrastInk('#ffffff')).toBe('#1f1b2d');
		expect(contrastInk('#1f1b2d')).toBe('#ffffff');
		expect(contrastInk('#12ab34')).toBe('#ffffff');
		expect(contrastInk('bad')).toBe('#1f1b2d');
	});

	it('shifts hue 180° for the drop icon on a filled custom swatch, staying visible', () => {
		expect(shiftHue('#ff0000', 180)).toBe('#00ffff');
		expect(shiftHue('#0000ff', 180)).toBe('#ffff00');
		expect(shiftHue('#ff0000', 90)).toBe('#80ff00');
		expect(shiftHue('#808080', 180)).toBe('#808080');
		expect(shiftHue('nope', 180)).toBe('nope');

		expect(complementaryInk('#ff0000')).toBe('#00ffff');
		expect(complementaryInk('#0000ff')).toBe('#ffff00');
		// The default Sky accent uses the 180° hue flip (orange-yellow) for its drop.
		expect(complementaryInk('#6b9bff')).toBe('#ffcf6b');
		// Washed-out / near-grey fills fall back to ink/white so the drop never disappears.
		expect(complementaryInk('#ffa24c')).toBe('#1f1b2d');
		expect(complementaryInk('#808080')).toBe('#ffffff');
		expect(complementaryInk('#ffffff')).toBe('#1f1b2d');
		expect(complementaryInk('#000000')).toBe('#ffffff');
		expect(complementaryInk('bad')).toBe('#1f1b2d');

		// Whatever the fill, the complementary drop keeps a readable contrast against it.
		const fills = ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff', '#ff00ff', '#ff6b5c', '#ffd447', '#5bd69b', '#6b9bff', '#a77bff', '#12ab34', '#e040fb', '#123456', '#abcdef', '#808080', '#ffffff', '#000000'];
		for (const fill of fills) {
			expect(contrastRatio(fill, complementaryInk(fill)), fill).toBeGreaterThanOrEqual(1.7);
		}
		expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
		expect(contrastRatio('nope', '#ffffff')).toBe(1);
	});
});

function hlsToHex2(hex: string): string {
	const hls = hexToHls(hex);
	if (!hls) throw new Error(`bad hex ${hex}`);
	return hlsToHex(hls.h, hls.s, hls.l);
}

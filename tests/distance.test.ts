import { describe, expect, it } from 'vitest';
import { formatDistance, haversineMeters } from '../src/lib/shared/distance.ts';

describe('distance between two spots', () => {
	it('computes great-circle distances with the haversine formula', () => {
		// Paris ↔ London ≈ 343.5 km.
		const paris = { lat: 48.8566, lon: 2.3522 };
		const london = { lat: 51.5074, lon: -0.1278 };
		const km = haversineMeters(paris, london) / 1000;
		expect(km).toBeGreaterThan(340);
		expect(km).toBeLessThan(346);

		// Same point → 0; antipodes → half the Earth's circumference (~20,015 km).
		expect(haversineMeters(paris, paris)).toBe(0);
		const antipode = haversineMeters({ lat: 0, lon: 0 }, { lat: 0, lon: 180 });
		expect(Math.round(antipode / 1000)).toBe(20015);

		// Short hops: 1 degree of latitude ≈ 111.2 km.
		const oneDegree = haversineMeters({ lat: 10, lon: 20 }, { lat: 11, lon: 20 });
		expect(oneDegree).toBeGreaterThan(111_000);
		expect(oneDegree).toBeLessThan(111_400);

		// A few metres apart.
		const near = haversineMeters({ lat: 48.8566, lon: 2.3522 }, { lat: 48.85664, lon: 2.3522 });
		expect(near).toBeGreaterThan(4);
		expect(near).toBeLessThan(5);

		// Invalid coordinates → NaN.
		expect(Number.isNaN(haversineMeters({ lat: Number.NaN, lon: 0 }, paris))).toBe(true);
	});

	it('adapts the metric unit to the distance (m → km)', () => {
		expect(formatDistance(0)).toBe('0 m');
		expect(formatDistance(4)).toBe('4 m');
		expect(formatDistance(12.4)).toBe('12 m');
		expect(formatDistance(120)).toBe('120 m');
		expect(formatDistance(846)).toBe('850 m');
		expect(formatDistance(994)).toBe('990 m');
		// Rounds over 1000 m → switches to km instead of showing "1000 m".
		expect(formatDistance(997)).toBe('1 km');
		expect(formatDistance(999.6)).toBe('1 km');
		expect(formatDistance(1000)).toBe('1 km');
		expect(formatDistance(1240)).toBe('1.2 km');
		expect(formatDistance(9940)).toBe('9.9 km');
		expect(formatDistance(12_400)).toBe('12.4 km');
		expect(formatDistance(99_400)).toBe('99.4 km');
		expect(formatDistance(123_400)).toBe('123 km');
		expect(formatDistance(343_500)).toBe('344 km');
		expect(formatDistance(1_234_567)).toBe('1,235 km');
		expect(formatDistance(Number.NaN)).toBe('');
		expect(formatDistance(-50)).toBe('0 m');
	});
});

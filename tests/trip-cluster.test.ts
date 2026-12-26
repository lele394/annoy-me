import { describe, expect, it } from 'vitest';
import {
	clusterTripImages,
	distanceMeters,
	TRIP_CLUSTER_RADIUS_M
} from '../src/lib/shared/trip-cluster.ts';

const point = (id: string, lat: number, lon: number) => ({ id, lat, lon });

describe('trip map clustering', () => {
	it('groups photos taken at the same coordinates into one pin', () => {
		const clusters = clusterTripImages([
			point('a', 48.8584, 2.2945),
			point('b', 48.8584, 2.2945),
			point('c', 48.8584, 2.2945)
		]);
		expect(clusters).toHaveLength(1);
		expect(clusters[0].items.map((i) => i.id)).toEqual(['a', 'b', 'c']);
		expect(clusters[0].lat).toBeCloseTo(48.8584, 6);
		expect(clusters[0].lon).toBeCloseTo(2.2945, 6);
	});

	it('keeps photos taken in different places on separate pins, in first-seen order', () => {
		const clusters = clusterTripImages([
			point('eiffel', 48.8584, 2.2945),
			point('louvre', 48.8606, 2.3376),
			point('eiffel-2', 48.8584, 2.2945),
			point('london', 51.5007, -0.1246)
		]);
		expect(clusters).toHaveLength(3);
		expect(clusters[0].items.map((i) => i.id)).toEqual(['eiffel', 'eiffel-2']);
		expect(clusters[1].items.map((i) => i.id)).toEqual(['louvre']);
		expect(clusters[2].items.map((i) => i.id)).toEqual(['london']);
	});

	it('groups photos within the default 40 m radius and splits those further apart', () => {
		// ~22 m north of the base point joins; ~78 m north starts a new pin (even after the
		// centroid of the first group has shifted ~11 m north).
		const base = point('base', 48.0, 2.0);
		const near = point('near', 48.0 + 0.0002, 2.0);
		const far = point('far', 48.0 + 0.0007, 2.0);
		expect(distanceMeters(base.lat, base.lon, near.lat, near.lon)).toBeLessThan(TRIP_CLUSTER_RADIUS_M);
		expect(distanceMeters(base.lat, base.lon, far.lat, far.lon)).toBeGreaterThan(TRIP_CLUSTER_RADIUS_M);
		const clusters = clusterTripImages([base, near, far]);
		expect(clusters).toHaveLength(2);
		expect(clusters[0].items.map((i) => i.id)).toEqual(['base', 'near']);
		expect(clusters[1].items.map((i) => i.id)).toEqual(['far']);
		// The group's pin sits at the mean of its members.
		expect(clusters[0].lat).toBeCloseTo(48.0 + 0.0001, 6);
		expect(clusters[0].lon).toBeCloseTo(2.0, 6);
	});

	it('honours a custom radius and handles empty input', () => {
		const a = point('a', 10, 10);
		const b = point('b', 10, 10.0004); // ~44 m east at the equator
		expect(clusterTripImages([a, b], 100)).toHaveLength(1);
		expect(clusterTripImages([a, b], 10)).toHaveLength(2);
		expect(clusterTripImages([], 40)).toEqual([]);
	});

	it('joins the nearest group when several are within reach', () => {
		const clusters = clusterTripImages([
			point('g1', 0, 0),
			point('g2', 0, 0.0006), // ~67 m east
			point('x', 0, 0.0005) // ~56 m east → within 40 m of g2 only
		]);
		expect(clusters).toHaveLength(2);
		expect(clusters[1].items.map((i) => i.id)).toEqual(['g2', 'x']);
	});

	it('computes sensible great-circle distances', () => {
		// Paris → London is roughly 343 km.
		const d = distanceMeters(48.8566, 2.3522, 51.5074, -0.1278);
		expect(d).toBeGreaterThan(330_000);
		expect(d).toBeLessThan(355_000);
		expect(distanceMeters(48.0, 2.0, 48.0, 2.0)).toBe(0);
	});
});

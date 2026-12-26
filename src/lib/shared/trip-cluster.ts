// Pure helpers for grouping geolocated trip photos that were taken at (roughly) the same place,
// so the trip map shows one pin per spot with a count instead of stacking pins on top of each other.

export interface ClusterPoint {
	lat: number;
	lon: number;
}

export interface TripCluster<T extends ClusterPoint> {
	/** Centre of the group (mean of its members' coordinates). */
	lat: number;
	lon: number;
	/** Members in the order they were passed in. */
	items: T[];
}

const EARTH_RADIUS_M = 6_371_008.8;

/** Photos taken within this distance of a group's centre share one pin. */
export const TRIP_CLUSTER_RADIUS_M = 40;

/** Great-circle (haversine) distance in metres between two coordinates. */
export function distanceMeters(aLat: number, aLon: number, bLat: number, bLon: number): number {
	const toRad = Math.PI / 180;
	const dLat = (bLat - aLat) * toRad;
	const dLon = (bLon - aLon) * toRad;
	const lat1 = aLat * toRad;
	const lat2 = bLat * toRad;
	const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
	return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Greedy, deterministic clustering: each point joins the nearest existing group whose centre is
 * within `radiusMeters` (default 40 m), otherwise it starts a new group. A group's centre is the
 * mean of its members; groups are returned in the order they were first created, members in
 * input order. Empty input → no groups. (Works on any `{ lat, lon }` items, extra fields kept.)
 */
export function clusterTripImages<T extends ClusterPoint>(
	items: T[],
	radiusMeters: number = TRIP_CLUSTER_RADIUS_M
): Array<TripCluster<T>> {
	const groups: Array<{
		items: T[];
		sumLat: number;
		sumLon: number;
		lat: number;
		lon: number;
	}> = [];
	for (const item of items) {
		let best = -1;
		let bestDistance = Infinity;
		for (let i = 0; i < groups.length; i += 1) {
			const distance = distanceMeters(item.lat, item.lon, groups[i].lat, groups[i].lon);
			if (distance <= radiusMeters && distance < bestDistance) {
				best = i;
				bestDistance = distance;
			}
		}
		if (best === -1) {
			groups.push({ items: [item], sumLat: item.lat, sumLon: item.lon, lat: item.lat, lon: item.lon });
		} else {
			const group = groups[best];
			group.items.push(item);
			group.sumLat += item.lat;
			group.sumLon += item.lon;
			group.lat = group.sumLat / group.items.length;
			group.lon = group.sumLon / group.items.length;
		}
	}
	return groups.map((group) => ({ lat: group.lat, lon: group.lon, items: group.items }));
}

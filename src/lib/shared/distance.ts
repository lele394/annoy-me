// Straight-line distance between two spots + human formatting in metric units that adapt to the
// distance: metres under 1 km, kilometres above ("850 m", "1.2 km", "123 km").

export interface LatLon {
	lat: number;
	lon: number;
}

const EARTH_RADIUS_M = 6_371_008.8;

/** Great-circle distance in metres between two WGS84 points (haversine). NaN for invalid input. */
export function haversineMeters(a: LatLon, b: LatLon): number {
	const values = [a.lat, a.lon, b.lat, b.lon];
	if (values.some((value) => !Number.isFinite(value))) return Number.NaN;
	const toRad = (deg: number) => (deg * Math.PI) / 180;
	const lat1 = toRad(a.lat);
	const lat2 = toRad(b.lat);
	const dLat = toRad(b.lat - a.lat);
	const dLon = toRad(b.lon - a.lon);
	const h =
		Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
	return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

function groupDigits(value: number): string {
	return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** One decimal place, dropping a trailing ".0" ("1.2", "3"). */
function oneDecimal(value: number): string {
	const fixed = value.toFixed(1);
	return fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed;
}

/**
 * Format a distance in metric units, adapting the unit to its size:
 * "850 m" under 1 km, "1.2 km" under 100 km, "123 km" above. '' for non-finite input.
 */
export function formatDistance(meters: number): string {
	if (!Number.isFinite(meters)) return '';
	const m = Math.max(0, meters);
	if (m < 1000) {
		const rounded = m >= 100 ? Math.round(m / 10) * 10 : Math.round(m);
		if (rounded < 1000) return `${rounded} m`;
	}
	const km = m / 1000;
	if (km < 100) return `${oneDecimal(km)} km`;
	return `${groupDigits(km)} km`;
}

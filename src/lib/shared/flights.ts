// Flight tracker shared types + pure helpers (used by the server service, API routes, client
// store, Home widget and the /flights page). Flight data comes from free, no-key public APIs:
// adsbdb.com for route/airline lookups and adsb.lol for live ADS-B positions.
import type { Role } from './types.ts';

/** At most this many flights may be tracked live (scheduled/active) at the same time. */
export const MAX_TRACKED_FLIGHTS = 4;

export type FlightStatus = 'scheduled' | 'active' | 'landed';

export interface FlightAirport {
	iata: string;
	icao: string;
	name: string;
	city: string;
	country: string;
	lat: number;
	lon: number;
}

export interface FlightAirline {
	name: string;
	iata: string | null;
	icao: string | null;
}

export interface FlightLive {
	lat: number;
	lon: number;
	altitudeFt: number | null;
	groundSpeedKt: number | null;
	headingDeg: number | null;
	verticalRateFpm: number | null;
	onGround: boolean;
	icao24: string | null;
	registration: string | null;
	aircraftType: string | null;
	seenAt: string;
}

export interface Flight {
	id: string;
	flightNumber: string;
	callsignIcao: string | null;
	callsignIata: string | null;
	airline: FlightAirline | null;
	origin: FlightAirport;
	destination: FlightAirport;
	/** Scheduled / chosen departure date-time (ISO, stored in UTC). */
	departureAt: string;
	status: FlightStatus;
	/** Person who added the flight (their accent colour paints it on the map). */
	addedBy: Role;
	createdAt: string;
	updatedAt: string;
	takeoffAt: string | null;
	landedAt: string | null;
	live: FlightLive | null;
	lastPolledAt: string | null;
}

export interface FlightTrackPoint {
	lat: number;
	lon: number;
	altFt: number | null;
	groundSpeedKt: number | null;
	headingDeg: number | null;
	onGround: boolean;
	recordedAt: string;
}

export interface FlightDetail extends Flight {
	track: FlightTrackPoint[];
}

/** Map endpoint response entry (all flights + a thinned track so the map stays light). */
export interface FlightMapEntry extends Flight {
	track: FlightTrackPoint[];
}

export interface FlightLookup {
	flightNumber: string;
	callsignIcao: string | null;
	callsignIata: string | null;
	airline: FlightAirline | null;
	origin: FlightAirport;
	destination: FlightAirport;
	/** Live ADS-B state right now, if the aircraft is currently visible in the public feed. */
	live: FlightLive | null;
}

export interface FlightsResponse {
	flights: Flight[];
}

export interface FlightDetailResponse {
	flight: FlightDetail;
}

export interface FlightMapResponse {
	flights: FlightMapEntry[];
}

export interface FlightLookupResponse {
	lookup: FlightLookup;
}

export interface FlightRefreshResponse {
	polled: boolean;
	updated: number;
	flights: Flight[];
	polledAt: string | null;
}

export interface FlightAirportSearchResponse {
	airports: FlightAirport[];
}

/** Display label for a flight: its number, or "Manual flight" when it has none. */
export function flightDisplayName(
	flight: Pick<Flight, 'flightNumber' | 'origin' | 'destination'>
): string {
	return flight.flightNumber || 'Manual flight';
}

const FLIGHT_NUMBER_RE = /^[A-Z0-9]{2,8}$/;

/** Uppercase and strip spaces/hyphens: "ba 117" → "BA117". */
export function normalizeFlightNumber(value: string): string {
	return value.replace(/[\s-]+/g, '').toUpperCase();
}

export function isValidFlightNumber(value: string): boolean {
	return FLIGHT_NUMBER_RE.test(value);
}

/** Callsigns to try in the live feed: the entered flight number, ICAO callsign and IATA code. */
export function flightCallsignCandidates(
	flightNumber: string,
	callsignIcao?: string | null,
	callsignIata?: string | null
): string[] {
	const out: string[] = [];
	for (const raw of [callsignIcao, callsignIata, flightNumber]) {
		if (!raw) continue;
		const normalized = normalizeFlightNumber(raw);
		if (!isValidFlightNumber(normalized) || out.includes(normalized)) continue;
		out.push(normalized);
	}
	return out;
}

export interface LatLonPoint {
	lat: number;
	lon: number;
}

function toRad(deg: number): number {
	return (deg * Math.PI) / 180;
}

function toDeg(rad: number): number {
	return (rad * 180) / Math.PI;
}

/**
 * Great-circle route between two airports as [lng, lat] positions (for MapLibre line layers).
 * Longitudes are unwrapped continuously so trans-Pacific / dateline routes don't jump across the
 * whole map; the first and last points are the exact origin/destination longitudes (the last may
 * be shifted by ±360 when the route crosses the dateline).
 */
export function greatCirclePath(
	from: LatLonPoint,
	to: LatLonPoint,
	steps = 64
): Array<[number, number]> {
	const n = Math.max(2, Math.min(256, Math.floor(steps)));
	const lat1 = toRad(from.lat);
	const lon1 = toRad(from.lon);
	const lat2 = toRad(to.lat);
	let dLon = toRad(to.lon - from.lon);
	while (dLon > Math.PI) dLon -= Math.PI * 2;
	while (dLon < -Math.PI) dLon += Math.PI * 2;
	const lon2 = lon1 + dLon;
	const sinDLat = Math.sin((lat2 - lat1) / 2);
	const sinDLon = Math.sin(dLon / 2);
	const a = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
	const delta = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
	if (!Number.isFinite(delta) || delta < 1e-9) {
		return [
			[from.lon, from.lat],
			[from.lon + dLon * (180 / Math.PI), to.lat]
		];
	}
	const sinDelta = Math.sin(delta);
	const points: Array<[number, number]> = [];
	let prevLon = lon1;
	for (let i = 0; i <= n; i += 1) {
		const t = i / n;
		let lon: number;
		let lat: number;
		if (i === 0) {
			lon = lon1;
			lat = lat1;
		} else if (i === n) {
			lon = lon2;
			lat = lat2;
		} else {
			const A = Math.sin((1 - t) * delta) / sinDelta;
			const B = Math.sin(t * delta) / sinDelta;
			const x = A * Math.cos(lat1) * Math.cos(lon1) + B * Math.cos(lat2) * Math.cos(lon2);
			const y = A * Math.cos(lat1) * Math.sin(lon1) + B * Math.cos(lat2) * Math.sin(lon2);
			const z = A * Math.sin(lat1) + B * Math.sin(lat2);
			lat = Math.atan2(z, Math.sqrt(x * x + y * y));
			lon = Math.atan2(y, x);
			// Keep longitude continuous relative to the previous point.
			while (lon - prevLon > Math.PI) lon -= Math.PI * 2;
			while (lon - prevLon < -Math.PI) lon += Math.PI * 2;
		}
		prevLon = lon;
		if (i === 0) points.push([from.lon, from.lat]);
		else if (i === n) points.push([toDeg(lon2), to.lat]);
		else points.push([toDeg(lon), toDeg(lat)]);
	}
	return points;
}

/** Keep at most `maxPoints` track points, evenly sampled (always keeping first + last). */
export function simplifyFlightTrack<T>(points: readonly T[], maxPoints = 160): T[] {
	if (points.length <= maxPoints) return [...points];
	const limit = Math.max(2, Math.floor(maxPoints));
	const out: T[] = [];
	const lastIndex = points.length - 1;
	for (let i = 0; i < limit; i += 1) {
		const index = Math.round((i * lastIndex) / (limit - 1));
		out.push(points[index]);
	}
	return out;
}

export function flightStatusLabel(status: FlightStatus, live?: FlightLive | null): string {
	if (status === 'scheduled') return 'Scheduled';
	if (status === 'active') return live?.onGround ? 'On the ground' : 'In the air';
	return 'Landed';
}

export function formatFlightDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return '';
	const totalMinutes = Math.round(ms / 60_000);
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	if (hours <= 0) return `${minutes} min`;
	return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
}

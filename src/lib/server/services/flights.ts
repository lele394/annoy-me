import type { DatabaseSync } from 'node:sqlite';
import { config } from '../config';
import { db, tx } from '../db';
import { ApiError } from '../http';
import { newId } from '../ids';
import { logger } from '../logger';
import { haversineMeters } from '#lib/shared/distance.ts';
import {
	MAX_TRACKED_FLIGHTS,
	flightCallsignCandidates,
	isValidFlightNumber,
	normalizeFlightNumber,
	simplifyFlightTrack,
	type Flight,
	type FlightAirport,
	type FlightDetail,
	type FlightLive,
	type FlightLookup,
	type FlightMapEntry,
	type FlightStatus,
	type FlightTrackPoint
} from '#lib/shared/flights.ts';
import type { Role } from '#lib/shared/types.ts';
import type { AuthContext } from './auth.ts';
import { resolveAirport } from './flight-airports.ts';
import { publishLiveEvent } from './live-events.ts';
import {
	FlightUpstreamError,
	defaultFlightProvider,
	type FlightProvider,
	type FlightRouteResult,
	type LiveAircraft
} from './flight-provider.ts';

interface FlightRow {
	id: string;
	flight_number: string;
	callsign_icao: string | null;
	callsign_iata: string | null;
	airline_name: string | null;
	airline_iata: string | null;
	airline_icao: string | null;
	origin_iata: string;
	origin_icao: string;
	origin_name: string;
	origin_city: string;
	origin_country: string;
	origin_lat: number;
	origin_lon: number;
	destination_iata: string;
	destination_icao: string;
	destination_name: string;
	destination_city: string;
	destination_country: string;
	destination_lat: number;
	destination_lon: number;
	departure_at: number;
	status: FlightStatus;
	added_by: Role;
	created_at: number;
	updated_at: number;
	takeoff_at: number | null;
	landed_at: number | null;
	last_seen_at: number | null;
	live_lat: number | null;
	live_lon: number | null;
	altitude_ft: number | null;
	ground_speed_kt: number | null;
	heading_deg: number | null;
	vertical_rate_fpm: number | null;
	on_ground: number;
	icao24: string | null;
	registration: string | null;
	aircraft_type: string | null;
	last_polled_at: number | null;
}

interface PositionRow {
	id: number;
	flight_id: string;
	recorded_at: number;
	lat: number;
	lon: number;
	alt_ft: number | null;
	ground_speed_kt: number | null;
	heading_deg: number | null;
	on_ground: number;
}

const POLL_BEFORE_DEPARTURE_MS = 30 * 60 * 1000;
const POLL_AFTER_DEPARTURE_MS = 24 * 60 * 60 * 1000;
const MAX_TRACK_POINTS = 1000;
const LANDING_RADIUS_M = 25_000;
const TRACK_MIN_DISTANCE_M = 1500;
const TRACK_MIN_INTERVAL_MS = 5 * 60 * 1000;

const MIN_DEPARTURE_MS = Date.UTC(2000, 0, 1);
const MAX_DEPARTURE_MS = Date.UTC(2100, 0, 1);

let lastPollAt = 0;
let pollBlockedUntil = 0;
let lastPollLoaded = false;
let pollInFlight: Promise<PollFlightsResult> | null = null;

export interface PollFlightsResult {
	polled: boolean;
	updated: number;
	rateLimited: boolean;
	retryAfterSeconds: number | null;
	flights: Flight[];
	lastPolledAt: string | null;
}

export interface CreateFlightInput {
	/** Optional: leave empty for a manual history-only entry with origin/destination. */
	flightNumber?: string;
	departureAt?: string;
	alreadyLanded?: boolean;
	origin?: string;
	destination?: string;
}

export interface UpdateFlightInput {
	departureAt?: string;
	status?: FlightStatus;
	origin?: string;
	destination?: string;
}

function iso(ms: number): string {
	return new Date(ms).toISOString();
}

function isoOrNull(ms: number | null): string | null {
	return ms === null ? null : iso(ms);
}

function requireFlightNumber(raw: string): string {
	const normalized = normalizeFlightNumber(raw ?? '');
	if (!isValidFlightNumber(normalized)) {
		throw new ApiError(400, 'validation_error', 'Enter a flight number like BA117 or BAW117.');
	}
	return normalized;
}

function optionalFlightNumber(raw: string | undefined): string | null {
	const trimmed = (raw ?? '').trim();
	if (!trimmed) return null;
	const normalized = normalizeFlightNumber(trimmed);
	if (!isValidFlightNumber(normalized)) {
		throw new ApiError(
			400,
			'validation_error',
			'Enter a flight number like BA117 or BAW117, or leave it empty for a manual flight.'
		);
	}
	return normalized;
}

function resolveAirportOverride(
	raw: string | undefined,
	label: 'origin' | 'destination'
): FlightAirport | null {
	if (raw === undefined || raw.trim() === '') return null;
	const airport = resolveAirport(raw);
	if (!airport) {
		throw new ApiError(
			400,
			'validation_error',
			`Unknown ${label} airport — pick one from the suggestions.`
		);
	}
	return airport;
}

function parseDepartureAt(value: string | undefined, now: number): number {
	if (value === undefined) return now;
	const ms = Date.parse(value);
	if (!Number.isFinite(ms) || ms < MIN_DEPARTURE_MS || ms > MAX_DEPARTURE_MS) {
		throw new ApiError(400, 'validation_error', 'Pick a valid departure date and time.');
	}
	return ms;
}

function upstreamApiError(err: unknown): ApiError {
	if (err instanceof FlightUpstreamError) {
		if (err.status === 404) {
			return new ApiError(404, 'flight_not_found', 'No flight route found for that flight number.');
		}
		if (err.status === 429) {
			return new ApiError(429, 'flight_upstream_rate_limited', err.message);
		}
		return new ApiError(502, 'flight_upstream_unavailable', err.message);
	}
	return new ApiError(502, 'flight_upstream_unavailable', 'Flight data is unreachable right now.');
}

/**
 * Use one canonical coordinate/snapshot source (the bundled OurAirports dataset) whenever an
 * airport code is known, so a flight endpoint and its map marker always share the exact same point
 * even when the route originally came from adsbdb (which has slightly different coordinates).
 */
function canonicalAirport(airport: FlightAirport): FlightAirport {
	return resolveAirport(airport.iata) ?? resolveAirport(airport.icao) ?? airport;
}

function airlineOfRow(row: FlightRow): Flight['airline'] {
	if (!row.airline_name) return null;
	return { name: row.airline_name, iata: row.airline_iata, icao: row.airline_icao };
}

function airportOfRow(row: FlightRow, prefix: 'origin' | 'destination'): FlightAirport {
	if (prefix === 'origin') {
		return canonicalAirport({
			iata: row.origin_iata,
			icao: row.origin_icao,
			name: row.origin_name,
			city: row.origin_city,
			country: row.origin_country,
			lat: row.origin_lat,
			lon: row.origin_lon
		});
	}
	return canonicalAirport({
		iata: row.destination_iata,
		icao: row.destination_icao,
		name: row.destination_name,
		city: row.destination_city,
		country: row.destination_country,
		lat: row.destination_lat,
		lon: row.destination_lon
	});
}

function liveOfRow(row: FlightRow): FlightLive | null {
	if (row.live_lat === null || row.live_lon === null || row.last_seen_at === null) return null;
	return {
		lat: row.live_lat,
		lon: row.live_lon,
		altitudeFt: row.altitude_ft,
		groundSpeedKt: row.ground_speed_kt,
		headingDeg: row.heading_deg,
		verticalRateFpm: row.vertical_rate_fpm,
		onGround: row.on_ground === 1,
		icao24: row.icao24,
		registration: row.registration,
		aircraftType: row.aircraft_type,
		seenAt: iso(row.last_seen_at)
	};
}

function rowToFlight(row: FlightRow): Flight {
	return {
		id: row.id,
		flightNumber: row.flight_number,
		callsignIcao: row.callsign_icao,
		callsignIata: row.callsign_iata,
		airline: airlineOfRow(row),
		origin: airportOfRow(row, 'origin'),
		destination: airportOfRow(row, 'destination'),
		departureAt: iso(row.departure_at),
		status: row.status,
		addedBy: row.added_by,
		createdAt: iso(row.created_at),
		updatedAt: iso(row.updated_at),
		takeoffAt: isoOrNull(row.takeoff_at),
		landedAt: isoOrNull(row.landed_at),
		live: liveOfRow(row),
		lastPolledAt: isoOrNull(row.last_polled_at)
	};
}

function trackFromRows(rows: PositionRow[]): FlightTrackPoint[] {
	return rows.map((row) => ({
		lat: row.lat,
		lon: row.lon,
		altFt: row.alt_ft,
		groundSpeedKt: row.ground_speed_kt,
		headingDeg: row.heading_deg,
		onGround: row.on_ground === 1,
		recordedAt: iso(row.recorded_at)
	}));
}

function getRow(database: DatabaseSync, id: string): FlightRow | undefined {
	return database.prepare('SELECT * FROM flights WHERE id = ?').get(id) as FlightRow | undefined;
}

function getTrackRows(database: DatabaseSync, flightId: string): PositionRow[] {
	return database
		.prepare(
			'SELECT * FROM flight_positions WHERE flight_id = ? ORDER BY recorded_at ASC, id ASC'
		)
		.all(flightId) as unknown as PositionRow[];
}

function detailFromRow(row: FlightRow, database = db()): FlightDetail {
	return { ...rowToFlight(row), track: trackFromRows(getTrackRows(database, row.id)) };
}

function publishFlightChanged(auth: AuthContext): void {
	publishLiveEvent({ v: 1, type: 'flight' }, { sourceDeviceId: auth.device.id });
}

/** All flights, tracked ones first (active → scheduled), then history newest first. */
export function listFlights(): Flight[] {
	const rows = db()
		.prepare(
			`SELECT * FROM flights
			 ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END,
			          CASE WHEN status = 'scheduled' THEN departure_at ELSE -departure_at END ASC,
			          created_at DESC`
		)
		.all() as unknown as FlightRow[];
	return rows.map(rowToFlight);
}

export function getFlightDetail(id: string): FlightDetail {
	const row = getRow(db(), id);
	if (!row) throw new ApiError(404, 'not_found', 'That flight could not be found.');
	return detailFromRow(row);
}

/** All flights with thinned track lines for the /flights map. */
export function listFlightsForMap(): FlightMapEntry[] {
	const database = db();
	return listFlights().map((flight) => ({
		...flight,
		track: simplifyFlightTrack(trackFromRows(getTrackRows(database, flight.id)), 160)
	}));
}

function pickAircraft(aircraft: LiveAircraft[], candidates: string[]): LiveAircraft | null {
	const matches = aircraft.filter((item) => candidates.includes(normalizeFlightNumber(item.flight)));
	if (matches.length === 0) return null;
	return matches.sort((a, b) => {
		const aHasPos = a.lat !== null && a.lon !== null ? 1 : 0;
		const bHasPos = b.lat !== null && b.lon !== null ? 1 : 0;
		if (aHasPos !== bHasPos) return bHasPos - aHasPos;
		return (a.seenSeconds ?? 99999) - (b.seenSeconds ?? 99999);
	})[0];
}

function liveFromAircraft(aircraft: LiveAircraft, now: number): FlightLive | null {
	if (aircraft.lat === null || aircraft.lon === null) return null;
	return {
		lat: aircraft.lat,
		lon: aircraft.lon,
		altitudeFt: aircraft.altitudeFt,
		groundSpeedKt: aircraft.groundSpeedKt,
		headingDeg: aircraft.headingDeg,
		verticalRateFpm: aircraft.verticalRateFpm,
		onGround: aircraft.onGround,
		icao24: aircraft.hex,
		registration: aircraft.registration,
		aircraftType: aircraft.aircraftType,
		seenAt: iso(now)
	};
}

/**
 * Preview a flight number: free adsbdb route lookup + optional current adsb.lol live state.
 * Throws 404 when no route is known and 429/502 for upstream problems.
 */
export async function lookupFlight(
	rawNumber: string,
	provider: FlightProvider = defaultFlightProvider,
	now = Date.now()
): Promise<FlightLookup> {
	const number = requireFlightNumber(rawNumber);
	let route: FlightRouteResult | null;
	try {
		route = await provider.lookupRoute(number);
	} catch (err) {
		throw upstreamApiError(err);
	}
	if (!route) {
		throw new ApiError(
			404,
			'flight_not_found',
			'No route found for that flight number. Try the airline code too (e.g. BA117 or BAW117).'
		);
	}
	const candidates = flightCallsignCandidates(number, route.callsignIcao, route.callsignIata);
	let live: FlightLive | null = null;
	try {
		const aircraft = await provider.lookupLive(candidates);
		const match = pickAircraft(aircraft, candidates);
		if (match) live = liveFromAircraft(match, now);
	} catch {
		// Live feed being unavailable shouldn't block a route preview.
	}
	return {
		flightNumber: number,
		callsignIcao: route.callsignIcao,
		callsignIata: route.callsignIata,
		airline: route.airline,
		origin: canonicalAirport(route.origin),
		destination: canonicalAirport(route.destination),
		live
	};
}

export interface AircraftUpdateValues {
	status: FlightStatus;
	takeoff_at: number | null;
	landed_at: number | null;
	last_seen_at: number | null;
	live_lat: number | null;
	live_lon: number | null;
	altitude_ft: number | null;
	ground_speed_kt: number | null;
	heading_deg: number | null;
	vertical_rate_fpm: number | null;
	on_ground: number;
	icao24: string | null;
	registration: string | null;
	aircraft_type: string | null;
}

function computeAircraftUpdate(
	row: FlightRow,
	aircraft: LiveAircraft,
	now: number
): { changed: boolean; next: AircraftUpdateValues; track: boolean } {
	const next: AircraftUpdateValues = {
		status: row.status,
		takeoff_at: row.takeoff_at,
		landed_at: row.landed_at,
		last_seen_at: row.last_seen_at,
		live_lat: row.live_lat,
		live_lon: row.live_lon,
		altitude_ft: row.altitude_ft,
		ground_speed_kt: row.ground_speed_kt,
		heading_deg: row.heading_deg,
		vertical_rate_fpm: row.vertical_rate_fpm,
		on_ground: row.on_ground,
		icao24: row.icao24,
		registration: row.registration,
		aircraft_type: row.aircraft_type
	};
	if (aircraft.hex) next.icao24 = aircraft.hex;
	if (aircraft.registration) next.registration = aircraft.registration;
	if (aircraft.aircraftType) next.aircraft_type = aircraft.aircraftType;

	let track = false;
	const hasPos = aircraft.lat !== null && aircraft.lon !== null;
	if (hasPos) {
		const lat = aircraft.lat as number;
		const lon = aircraft.lon as number;
		const speed = aircraft.groundSpeedKt;
		const alt = aircraft.altitudeFt;
		const grounded =
			aircraft.onGround ||
			(alt !== null && alt <= 500 && (speed === null || speed <= 80));
		const airborne =
			!aircraft.onGround &&
			!grounded &&
			((alt !== null && alt > 500) || (speed !== null && speed > 100));
		const nearDest =
			haversineMeters({ lat, lon }, { lat: row.destination_lat, lon: row.destination_lon }) <=
			LANDING_RADIUS_M;

		next.live_lat = lat;
		next.live_lon = lon;
		next.altitude_ft = alt;
		next.ground_speed_kt = speed;
		next.heading_deg = aircraft.headingDeg;
		next.vertical_rate_fpm = aircraft.verticalRateFpm;
		next.on_ground = grounded ? 1 : 0;
		next.last_seen_at = now;

		if (row.status === 'scheduled') {
			if (airborne) {
				next.status = 'active';
				next.takeoff_at = row.takeoff_at ?? now;
				track = true;
			} else if (grounded && nearDest && row.departure_at <= now - 30 * 60 * 1000) {
				next.status = 'landed';
				next.landed_at = row.landed_at ?? now;
				track = true;
			}
		} else if (row.status === 'active') {
			if (grounded && nearDest) {
				next.status = 'landed';
				next.landed_at = row.landed_at ?? now;
				track = true;
			} else {
				track = true;
			}
		}
	}

	const base = {
		status: row.status,
		takeoff_at: row.takeoff_at,
		landed_at: row.landed_at,
		last_seen_at: row.last_seen_at,
		live_lat: row.live_lat,
		live_lon: row.live_lon,
		altitude_ft: row.altitude_ft,
		ground_speed_kt: row.ground_speed_kt,
		heading_deg: row.heading_deg,
		vertical_rate_fpm: row.vertical_rate_fpm,
		on_ground: row.on_ground,
		icao24: row.icao24,
		registration: row.registration,
		aircraft_type: row.aircraft_type
	};
	const changed = JSON.stringify(base) !== JSON.stringify(next);
	return { changed, next, track };
}

function appendTrackPoint(
	database: DatabaseSync,
	flightId: string,
	next: AircraftUpdateValues,
	now: number
): boolean {
	if (next.live_lat === null || next.live_lon === null) return false;
	const last = database
		.prepare(
			'SELECT * FROM flight_positions WHERE flight_id = ? ORDER BY recorded_at DESC, id DESC LIMIT 1'
		)
		.get(flightId) as PositionRow | undefined;
	let shouldAppend = !last;
	if (last) {
		const moved =
			haversineMeters(
				{ lat: last.lat, lon: last.lon },
				{ lat: next.live_lat, lon: next.live_lon }
			) >= TRACK_MIN_DISTANCE_M;
		const groundChanged = (last.on_ground === 1) !== (next.on_ground === 1);
		const stale = now - last.recorded_at >= TRACK_MIN_INTERVAL_MS;
		shouldAppend = moved || groundChanged || stale;
	}
	if (!shouldAppend) return false;
	database
		.prepare(
			`INSERT INTO flight_positions
			   (flight_id, recorded_at, lat, lon, alt_ft, ground_speed_kt, heading_deg, on_ground)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.run(
			flightId,
			now,
			next.live_lat,
			next.live_lon,
			next.altitude_ft,
			next.ground_speed_kt,
			next.heading_deg,
			next.on_ground
		);
	database
		.prepare(
			`DELETE FROM flight_positions
			 WHERE flight_id = ?
			   AND id NOT IN (
			     SELECT id FROM flight_positions WHERE flight_id = ?
			     ORDER BY recorded_at DESC, id DESC LIMIT ?
			   )`
		)
		.run(flightId, flightId, MAX_TRACK_POINTS);
	return true;
}

function applyAircraftUpdate(
	database: DatabaseSync,
	row: FlightRow,
	aircraft: LiveAircraft,
	now: number
): boolean {
	const { changed, next, track } = computeAircraftUpdate(row, aircraft, now);
	const trackInserted = track ? appendTrackPoint(database, row.id, next, now) : false;
	const touched = changed || trackInserted;
	database
		.prepare(
			`UPDATE flights
			 SET status = ?, takeoff_at = ?, landed_at = ?, last_seen_at = ?,
			     live_lat = ?, live_lon = ?, altitude_ft = ?, ground_speed_kt = ?,
			     heading_deg = ?, vertical_rate_fpm = ?, on_ground = ?,
			     icao24 = ?, registration = ?, aircraft_type = ?,
			     last_polled_at = ?, updated_at = ?
			 WHERE id = ?`
		)
		.run(
			next.status,
			next.takeoff_at,
			next.landed_at,
			next.last_seen_at,
			next.live_lat,
			next.live_lon,
			next.altitude_ft,
			next.ground_speed_kt,
			next.heading_deg,
			next.vertical_rate_fpm,
			next.on_ground,
			next.icao24,
			next.registration,
			next.aircraft_type,
			now,
			touched ? now : row.updated_at,
			row.id
		);
	return touched;
}

/**
 * Add a flight: route lookup (adsbdb) + optional current live state (adsb.lol), then insert into
 * the flight database. The flight number is optional — manual entries can supply origin and
 * destination airports directly (no external lookup, history-only); manual origin/destination
 * overrides also win over a queried route when the flight number is present. Enforces at most 4
 * live-tracked (scheduled/active) flights; history-only flights (`alreadyLanded`, or no flight
 * number) do not count.
 */
export async function createFlight(
	auth: AuthContext,
	input: CreateFlightInput,
	provider: FlightProvider = defaultFlightProvider,
	now = Date.now()
): Promise<FlightDetail> {
	const number = optionalFlightNumber(input.flightNumber);
	const departureAt = parseDepartureAt(input.departureAt, now);
	const originOverride = resolveAirportOverride(input.origin, 'origin');
	const destOverride = resolveAirportOverride(input.destination, 'destination');
	if (!number && (!originOverride || !destOverride)) {
		throw new ApiError(
			400,
			'validation_error',
			'Enter a flight number, or set both the origin and destination airports for a manual flight.'
		);
	}
	// Manual entries without a flight number can't be live-tracked, so they always go to history.
	const alreadyLanded = input.alreadyLanded === true || !number;

	let route: FlightRouteResult | null = null;
	let routeError: unknown = null;
	if (number) {
		try {
			route = await provider.lookupRoute(number);
		} catch (err) {
			// With both airports entered manually an upstream route failure is not fatal.
			routeError = err;
		}
	}
	const originRaw = originOverride ?? route?.origin ?? null;
	const destinationRaw = destOverride ?? route?.destination ?? null;
	if (!originRaw || !destinationRaw) {
		if (routeError) throw upstreamApiError(routeError);
		throw new ApiError(
			404,
			'flight_not_found',
			'No route found for that flight number. Set the origin and destination airports manually to add it.'
		);
	}
	const origin = canonicalAirport(originRaw);
	const destination = canonicalAirport(destinationRaw);
	const airline = route?.airline ?? null;
	const callsignIcao = route?.callsignIcao ?? null;
	const callsignIata = route?.callsignIata ?? null;
	const candidates = number ? flightCallsignCandidates(number, callsignIcao, callsignIata) : [];
	let aircraft: LiveAircraft | null = null;
	if (!alreadyLanded && candidates.length > 0) {
		try {
			aircraft = pickAircraft(await provider.lookupLive(candidates), candidates);
		} catch {
			// Live feed hiccups shouldn't stop adding the flight.
		}
	}

	const id = newId('flt', 16);
	tx((database) => {
		if (!alreadyLanded) {
			const count = database
				.prepare("SELECT COUNT(*) AS c FROM flights WHERE status != 'landed'")
				.get() as { c: number };
			if (Number(count.c) >= MAX_TRACKED_FLIGHTS) {
				throw new ApiError(
					409,
					'flight_limit',
					`You can track up to ${MAX_TRACKED_FLIGHTS} flights at once. Mark one as landed or add it as history.`
				);
			}
		}
		const initialStatus: FlightStatus = alreadyLanded ? 'landed' : 'scheduled';
		database
			.prepare(
				`INSERT INTO flights
				   (id, flight_number, callsign_icao, callsign_iata,
				    airline_name, airline_iata, airline_icao,
				    origin_iata, origin_icao, origin_name, origin_city, origin_country, origin_lat, origin_lon,
				    destination_iata, destination_icao, destination_name, destination_city, destination_country,
				    destination_lat, destination_lon,
				    departure_at, status, added_by, created_at, updated_at,
				    takeoff_at, landed_at, last_seen_at,
				    live_lat, live_lon, altitude_ft, ground_speed_kt, heading_deg, vertical_rate_fpm, on_ground,
				    icao24, registration, aircraft_type, last_polled_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL,
				         NULL, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL)`
			)
			.run(
				id,
				number ?? '',
				callsignIcao,
				callsignIata,
				airline?.name ?? null,
				airline?.iata ?? null,
				airline?.icao ?? null,
				origin.iata,
				origin.icao,
				origin.name,
				origin.city,
				origin.country,
				origin.lat,
				origin.lon,
				destination.iata,
				destination.icao,
				destination.name,
				destination.city,
				destination.country,
				destination.lat,
				destination.lon,
				departureAt,
				initialStatus,
				auth.user.role,
				now,
				now
			);
		if (!alreadyLanded && aircraft) {
			const inserted = getRow(database, id);
			if (inserted) applyAircraftUpdate(database, inserted, aircraft, now);
		}
	});
	publishFlightChanged(auth);
	return getFlightDetail(id);
}

/**
 * Edit departure date/time, origin/destination overrides (manual correction when a queried route
 * was wrong) or manually move a flight between scheduled/active/landed.
 */
export function updateFlight(auth: AuthContext, id: string, input: UpdateFlightInput): FlightDetail {
	const database = db();
	const row = getRow(database, id);
	if (!row) throw new ApiError(404, 'not_found', 'That flight could not be found.');
	const now = Date.now();
	let departureAt = row.departure_at;
	let status = row.status;
	let takeoffAt = row.takeoff_at;
	let landedAt = row.landed_at;
	let origin = airportOfRow(row, 'origin');
	let destination = airportOfRow(row, 'destination');
	if (input.departureAt !== undefined) departureAt = parseDepartureAt(input.departureAt, now);
	if (input.origin !== undefined) {
		const resolved = resolveAirport(input.origin);
		if (!resolved) {
			throw new ApiError(400, 'validation_error', 'Unknown origin airport — pick one from the suggestions.');
		}
		origin = resolved;
	}
	if (input.destination !== undefined) {
		const resolved = resolveAirport(input.destination);
		if (!resolved) {
			throw new ApiError(
				400,
				'validation_error',
				'Unknown destination airport — pick one from the suggestions.'
			);
		}
		destination = resolved;
	}
	if (input.status !== undefined) {
		if (input.status !== 'scheduled' && input.status !== 'active' && input.status !== 'landed') {
			throw new ApiError(400, 'validation_error', 'Choose a valid flight status.');
		}
		status = input.status;
		if (status === 'landed') {
			landedAt = landedAt ?? now;
		} else if (status === 'active') {
			takeoffAt = takeoffAt ?? now;
			landedAt = null;
		} else {
			takeoffAt = null;
			landedAt = null;
		}
	}
	database
		.prepare(
			`UPDATE flights
			 SET origin_iata = ?, origin_icao = ?, origin_name = ?, origin_city = ?, origin_country = ?,
			     origin_lat = ?, origin_lon = ?,
			     destination_iata = ?, destination_icao = ?, destination_name = ?, destination_city = ?,
			     destination_country = ?, destination_lat = ?, destination_lon = ?,
			     departure_at = ?, status = ?, takeoff_at = ?, landed_at = ?, updated_at = ?
			 WHERE id = ?`
		)
		.run(
			origin.iata,
			origin.icao,
			origin.name,
			origin.city,
			origin.country,
			origin.lat,
			origin.lon,
			destination.iata,
			destination.icao,
			destination.name,
			destination.city,
			destination.country,
			destination.lat,
			destination.lon,
			departureAt,
			status,
			takeoffAt,
			landedAt,
			now,
			id
		);
	publishFlightChanged(auth);
	return getFlightDetail(id);
}

export function deleteFlight(auth: AuthContext, id: string): void {
	const database = db();
	const row = getRow(database, id);
	if (!row) throw new ApiError(404, 'not_found', 'That flight could not be found.');
	database.prepare('DELETE FROM flights WHERE id = ?').run(id);
	publishFlightChanged(auth);
}

function eligibleRows(database: DatabaseSync, now: number): FlightRow[] {
	return database
		.prepare(
			`SELECT * FROM flights
			 WHERE flight_number != ''
			   AND (status = 'active'
			        OR (status = 'scheduled' AND departure_at <= ? AND departure_at >= ?))
			 ORDER BY id`
		)
		.all(
			now + POLL_BEFORE_DEPARTURE_MS,
			now - POLL_AFTER_DEPARTURE_MS
		) as unknown as FlightRow[];
}

function lastPolledAtIso(): string | null {
	const dbMax = db().prepare('SELECT MAX(last_polled_at) AS max FROM flights').get() as {
		max: number | null;
	};
	const value = Math.max(lastPollAt, dbMax.max ?? 0);
	return value > 0 ? iso(value) : null;
}

function ensureLastPollLoaded(): void {
	if (lastPollLoaded) return;
	lastPollLoaded = true;
	const row = db().prepare('SELECT MAX(last_polled_at) AS max FROM flights').get() as {
		max: number | null;
	};
	if (typeof row.max === 'number' && row.max > 0 && row.max <= Date.now()) lastPollAt = row.max;
}

async function runPoll(options: {
	now?: number;
	minIntervalMs?: number;
	provider?: FlightProvider;
}): Promise<PollFlightsResult> {
	const now = options.now ?? Date.now();
	const provider = options.provider ?? defaultFlightProvider;
	const minIntervalMs = options.minIntervalMs ?? config.flightPollIntervalMs;
	ensureLastPollLoaded();
	if (pollBlockedUntil > now) {
		return {
			polled: false,
			updated: 0,
			rateLimited: true,
			retryAfterSeconds: Math.ceil((pollBlockedUntil - now) / 1000),
			flights: listFlights(),
			lastPolledAt: lastPolledAtIso()
		};
	}
	if (lastPollAt > 0 && now - lastPollAt < minIntervalMs) {
		return {
			polled: false,
			updated: 0,
			rateLimited: false,
			retryAfterSeconds: null,
			flights: listFlights(),
			lastPolledAt: lastPolledAtIso()
		};
	}
	const database = db();
	const rows = eligibleRows(database, now);
	if (rows.length === 0) {
		return {
			polled: false,
			updated: 0,
			rateLimited: false,
			retryAfterSeconds: null,
			flights: listFlights(),
			lastPolledAt: lastPolledAtIso()
		};
	}

	const callsigns: string[] = [];
	const candidatesByRow = new Map<string, string[]>();
	for (const row of rows) {
		const candidates = flightCallsignCandidates(row.flight_number, row.callsign_icao, row.callsign_iata);
		candidatesByRow.set(row.id, candidates);
		for (const callsign of candidates) {
			if (!callsigns.includes(callsign)) callsigns.push(callsign);
		}
	}

	let aircraft: LiveAircraft[];
	try {
		aircraft = await provider.lookupLive(callsigns);
	} catch (err) {
		lastPollAt = now;
		if (err instanceof FlightUpstreamError && err.status === 429) {
			const wait = err.retryAfterSeconds ?? 600;
			pollBlockedUntil = now + wait * 1000;
			return {
				polled: false,
				updated: 0,
				rateLimited: true,
				retryAfterSeconds: wait,
				flights: listFlights(),
				lastPolledAt: lastPolledAtIso()
			};
		}
		logger.warn('flight_poll_failed', { error: (err as Error).message });
		throw upstreamApiError(err);
	}

	lastPollAt = now;
	pollBlockedUntil = 0;
	let updated = 0;
	tx((txDb) => {
		for (const row of rows) {
			const candidates = candidatesByRow.get(row.id) ?? [];
			const match = pickAircraft(aircraft, candidates);
			if (match) {
				if (applyAircraftUpdate(txDb, row, match, now)) updated += 1;
			} else {
				txDb.prepare('UPDATE flights SET last_polled_at = ? WHERE id = ?').run(now, row.id);
			}
		}
	});
	if (updated > 0) publishLiveEvent({ v: 1, type: 'flight' });
	return {
		polled: true,
		updated,
		rateLimited: false,
		retryAfterSeconds: null,
		flights: listFlights(),
		lastPolledAt: lastPolledAtIso()
	};
}

/**
 * Poll live ADS-B data for every eligible tracked flight (one batched request for all callsigns,
 * cached server-side for `minIntervalMs`). Server-side only: never throws raw upstream errors for
 * rate limits (returns `rateLimited: true` instead, so background jobs stay quiet).
 */
export function pollTrackedFlights(options: {
	now?: number;
	minIntervalMs?: number;
	provider?: FlightProvider;
} = {}): Promise<PollFlightsResult> {
	if (pollInFlight) return pollInFlight;
	const promise = runPoll(options).finally(() => {
		if (pollInFlight === promise) pollInFlight = null;
	});
	pollInFlight = promise;
	return promise;
}

/** Reset the in-memory poll cache between tests (does not touch the database). */
export function resetFlightPollStateForTests(): void {
	lastPollAt = 0;
	pollBlockedUntil = 0;
	lastPollLoaded = false;
	pollInFlight = null;
}

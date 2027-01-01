// Free, no-API-key flight data providers:
//  - adsbdb.com  GET /v0/callsign/{callsign}  → airline + origin/destination airports (route)
//  - adsb.lol    GET /v2/callsign/{callsigns} → live ADS-B positions/altitude/speed/heading
// Both endpoints are public and keyless; adsb.lol accepts an optional x-api-key for a higher quota.
import { config } from '../config';
import type { FlightAirline, FlightAirport } from '#lib/shared/flights.ts';

export class FlightUpstreamError extends Error {
	constructor(
		message: string,
		readonly status: number | null = null,
		readonly retryAfterSeconds: number | null = null
	) {
		super(message);
		this.name = 'FlightUpstreamError';
	}
}

export interface FlightRouteResult {
	flightNumber: string;
	callsignIcao: string | null;
	callsignIata: string | null;
	airline: FlightAirline | null;
	origin: FlightAirport;
	destination: FlightAirport;
}

export interface LiveAircraft {
	hex: string | null;
	flight: string;
	lat: number | null;
	lon: number | null;
	altitudeFt: number | null;
	groundSpeedKt: number | null;
	headingDeg: number | null;
	verticalRateFpm: number | null;
	onGround: boolean;
	registration: string | null;
	aircraftType: string | null;
	seenSeconds: number | null;
}

export interface FlightProvider {
	lookupRoute(flightNumber: string): Promise<FlightRouteResult | null>;
	lookupLive(callsigns: string[]): Promise<LiveAircraft[]>;
}

const TIMEOUT_MS = 12_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, max = 160): string {
	if (typeof value !== 'string') return '';
	return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

function number(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function upperCode(value: unknown, max = 8): string | null {
	const s = text(value, max)
		.replace(/[\s-]+/g, '')
		.toUpperCase();
	return s.length > 0 ? s : null;
}

function parseAirport(raw: unknown): FlightAirport | null {
	if (!isRecord(raw)) return null;
	const iata = upperCode(raw.iata_code, 4) ?? '';
	const icao = upperCode(raw.icao_code, 5) ?? '';
	const lat = number(raw.latitude);
	const lon = number(raw.longitude);
	if ((!iata && !icao) || lat === null || lon === null) return null;
	if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
	const city = text(raw.municipality, 100);
	const name = text(raw.name, 140) || city || [iata || icao, 'Airport'].join(' ');
	return {
		iata: iata || icao,
		icao: icao || iata,
		name,
		city,
		country: text(raw.country_name, 80),
		lat,
		lon
	};
}

function parseAirline(raw: unknown): FlightAirline | null {
	if (!isRecord(raw)) return null;
	const name = text(raw.name, 100);
	if (!name) return null;
	return {
		name,
		iata: upperCode(raw.iata, 4),
		icao: upperCode(raw.icao, 5)
	};
}

function retryAfter(res: Response): number | null {
	const raw =
		res.headers.get('retry-after') ?? res.headers.get('x-rate-limit-retry-after-seconds') ?? '';
	const seconds = Number.parseInt(raw, 10);
	return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

async function readJson(res: Response): Promise<unknown> {
	try {
		return await res.json();
	} catch {
		throw new FlightUpstreamError('Flight data provider returned unreadable data.', res.status);
	}
}

async function requestJson(url: string, headers: Record<string, string>, label: string): Promise<Response> {
	let res: Response;
	try {
		res = await fetch(url, {
			headers,
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
	} catch (err) {
		throw new FlightUpstreamError(
			`${label} is unreachable right now (${err instanceof Error ? err.message : 'network error'}).`
		);
	}
	return res;
}

export const defaultFlightProvider: FlightProvider = {
	async lookupRoute(flightNumber: string): Promise<FlightRouteResult | null> {
		const url = `${config.flightRouteApiBase}/callsign/${encodeURIComponent(flightNumber)}`;
		const res = await requestJson(
			url,
			{ accept: 'application/json', 'user-agent': 'annoy-me-flight-tracker/1.0' },
			'adsbdb'
		);
		if (res.status === 404) return null;
		if (!res.ok) {
			throw new FlightUpstreamError(
				`adsbdb returned ${res.status}.`,
				res.status,
				retryAfter(res)
			);
		}
		const body = await readJson(res);
		if (!isRecord(body) || !isRecord(body.response)) return null;
		const route = body.response.flightroute;
		if (!isRecord(route)) return null;
		const origin = parseAirport(route.origin);
		const destination = parseAirport(route.destination);
		if (!origin || !destination) return null;
		return {
			flightNumber,
			callsignIcao: upperCode(route.callsign_icao),
			callsignIata: upperCode(route.callsign_iata),
			airline: parseAirline(route.airline),
			origin,
			destination
		};
	},

	async lookupLive(callsigns: string[]): Promise<LiveAircraft[]> {
		const clean = [...new Set(callsigns.map((c) => c.trim().toUpperCase()).filter(Boolean))];
		if (clean.length === 0) return [];
		const url = `${config.flightLiveApiBase}/callsign/${clean.map(encodeURIComponent).join(',')}`;
		const headers: Record<string, string> = {
			accept: 'application/json',
			'user-agent': 'annoy-me-flight-tracker/1.0'
		};
		if (config.adsbLolApiKey) headers['x-api-key'] = config.adsbLolApiKey;
		const res = await requestJson(url, headers, 'adsb.lol');
		if (!res.ok) {
			throw new FlightUpstreamError(
				res.status === 429
					? 'adsb.lol rate limit reached — try again later.'
					: `adsb.lol returned ${res.status}.`,
				res.status,
				retryAfter(res)
			);
		}
		const body = await readJson(res);
		if (!isRecord(body) || !Array.isArray(body.ac)) return [];
		const aircraft: LiveAircraft[] = [];
		for (const raw of body.ac) {
			if (!isRecord(raw)) continue;
			const flight = text(raw.flight, 16)
				.replace(/[@\s]+/g, '')
				.toUpperCase();
			if (!flight) continue;
			const rawAlt = raw.alt_baro;
			const groundFlag = rawAlt === 'ground';
			const alt = typeof rawAlt === 'number' && Number.isFinite(rawAlt) ? Math.round(rawAlt) : null;
			const lat = number(raw.lat);
			const lon = number(raw.lon);
			const validPos = lat !== null && lon !== null && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
			const speed = number(raw.gs);
			const heading = number(raw.track);
			const rate = number(raw.baro_rate);
			aircraft.push({
				hex: text(raw.hex, 12).toLowerCase() || null,
				flight,
				lat: validPos ? lat : null,
				lon: validPos ? lon : null,
				altitudeFt: alt,
				groundSpeedKt: speed,
				headingDeg:
					heading !== null
						? Math.round(((((heading % 360) + 360) % 360) + Number.EPSILON) * 100) / 100
						: null,
				verticalRateFpm: rate !== null ? Math.round(rate) : null,
				onGround: groundFlag,
				registration: text(raw.r, 24) || null,
				aircraftType: text(raw.t, 16) || null,
				seenSeconds: number(raw.seen)
			});
		}
		return aircraft;
	}
};

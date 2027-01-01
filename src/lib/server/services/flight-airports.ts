// Bundled airport lookup for manual flight overrides. Dataset: OurAirports public-domain
// airports.csv, filtered to airports with an IATA code, scheduled service, or large/medium type
// (9,941 rows, compact tuples: [iata, icao, name, city, country, lat, lon]).
import airportsData from '../data/airports.json';
import type { FlightAirport } from '#lib/shared/flights.ts';

type AirportRow = [string, string, string, string, string, number, number];

interface IndexedAirport {
	airport: FlightAirport;
	iata: string;
	icao: string;
	nameLower: string;
	cityLower: string;
}

const indexed: IndexedAirport[] = (airportsData as AirportRow[]).map((row) => {
	const [iata, icao, name, city, country, lat, lon] = row;
	return {
		airport: {
			iata: iata || icao,
			icao: icao || iata,
			name,
			city,
			country,
			lat,
			lon
		},
		iata,
		icao,
		nameLower: name.toLowerCase(),
		cityLower: city.toLowerCase()
	};
});

const byCode = new Map<string, FlightAirport>();
for (const entry of indexed) {
	if (entry.iata && !byCode.has(entry.iata)) byCode.set(entry.iata, entry.airport);
	if (entry.icao && !byCode.has(entry.icao)) byCode.set(entry.icao, entry.airport);
}

/** Resolve an exact IATA/ICAO code (also accepts a picker label like "LHR · London Heathrow…"). */
export function resolveAirport(input: string | null | undefined): FlightAirport | null {
	const raw = (input ?? '').trim().toUpperCase();
	if (!raw) return null;
	const direct = byCode.get(raw);
	if (direct) return direct;
	const token = raw.split(/[\s·|,/–—-]+/)[0] ?? '';
	return token ? (byCode.get(token) ?? null) : null;
}

/** Search by code, airport name or city; exact/prefix code matches rank first. */
export function searchAirports(query: string, limit = 8): FlightAirport[] {
	const q = query.trim().toLowerCase();
	if (!q) return [];
	const upper = q.toUpperCase();
	const max = Math.max(1, Math.min(20, Math.floor(limit)));
	const scored: Array<{ score: number; entry: IndexedAirport }> = [];
	for (const entry of indexed) {
		let score = -1;
		if (entry.iata === upper || entry.icao === upper) score = 0;
		else if (entry.iata.startsWith(upper) || entry.icao.startsWith(upper)) score = 1;
		else if (entry.cityLower.startsWith(q)) score = 2;
		else if (entry.nameLower.startsWith(q)) score = 3;
		else if (entry.cityLower.includes(q) || entry.nameLower.includes(q)) score = 4;
		if (score >= 0) scored.push({ score, entry });
	}
	scored.sort((a, b) => {
		if (a.score !== b.score) return a.score - b.score;
		const aIata = a.entry.iata ? 0 : 1;
		const bIata = b.entry.iata ? 0 : 1;
		if (aIata !== bIata) return aIata - bIata;
		return a.entry.nameLower.localeCompare(b.entry.nameLower);
	});
	return scored.slice(0, max).map((item) => item.entry.airport);
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/lib/server/db/index.ts';
import { ApiError } from '../src/lib/server/http.ts';
import * as flights from '../src/lib/server/services/flights.ts';
import * as live from '../src/lib/server/services/live-events.ts';
import {
	FlightUpstreamError,
	defaultFlightProvider,
	type FlightProvider,
	type FlightRouteResult,
	type LiveAircraft
} from '../src/lib/server/services/flight-provider.ts';
import {
	MAX_TRACKED_FLIGHTS,
	flightCallsignCandidates,
	flightDisplayName,
	flightStatusLabel,
	formatFlightDuration,
	greatCirclePath,
	isValidFlightNumber,
	normalizeFlightNumber,
	simplifyFlightTrack
} from '../src/lib/shared/flights.ts';
import { resolveAirport, searchAirports } from '../src/lib/server/services/flight-airports.ts';
import { USER_IDS } from '../src/lib/shared/constants.ts';
import { authFor, seedPair } from './helpers.ts';

function expectApi(fn: () => unknown, status: number, code: string): void {
	try {
		fn();
	} catch (err) {
		expect(err).toBeInstanceOf(ApiError);
		expect((err as ApiError).status).toBe(status);
		expect((err as ApiError).code).toBe(code);
		return;
	}
	throw new Error('Expected an ApiError');
}

async function expectApiAsync(fn: () => Promise<unknown>, status: number, code: string): Promise<void> {
	try {
		await fn();
	} catch (err) {
		expect(err).toBeInstanceOf(ApiError);
		expect((err as ApiError).status).toBe(status);
		expect((err as ApiError).code).toBe(code);
		return;
	}
	throw new Error('Expected an ApiError');
}

function route(overrides: Partial<FlightRouteResult> = {}): FlightRouteResult {
	return {
		flightNumber: 'BA117',
		callsignIcao: 'BAW117',
		callsignIata: 'BA117',
		airline: { name: 'British Airways', iata: 'BA', icao: 'BAW' },
		origin: {
			iata: 'LHR',
			icao: 'EGLL',
			name: 'London Heathrow Airport',
			city: 'London',
			country: 'United Kingdom',
			lat: 51.4706,
			lon: -0.46194
		},
		destination: {
			iata: 'JFK',
			icao: 'KJFK',
			name: 'John F. Kennedy International Airport',
			city: 'New York',
			country: 'United States',
			lat: 40.6413,
			lon: -73.7781
		},
		...overrides
	};
}

function aircraft(overrides: Partial<LiveAircraft> = {}): LiveAircraft {
	return {
		hex: '4007ef',
		flight: 'BAW117',
		lat: 51.2,
		lon: -1.5,
		altitudeFt: 32_000,
		groundSpeedKt: 450,
		headingDeg: 270,
		verticalRateFpm: 0,
		onGround: false,
		registration: 'G-YMMD',
		aircraftType: 'B772',
		seenSeconds: 1,
		...overrides
	};
}

interface MockState {
	routeResult?: FlightRouteResult | null;
	routeError?: Error;
	routeFor?: (flightNumber: string) => FlightRouteResult;
	liveAircraft?: LiveAircraft[];
	liveError?: Error;
	routeCalls?: string[];
	liveCalls?: string[][];
}

function mockProvider(state: MockState): FlightProvider {
	state.routeCalls ??= [];
	state.liveCalls ??= [];
	return {
		async lookupRoute(flightNumber) {
			state.routeCalls!.push(flightNumber);
			if (state.routeError) throw state.routeError;
			if (state.routeFor) return state.routeFor(flightNumber);
			return state.routeResult === undefined ? route() : state.routeResult;
		},
		async lookupLive(callsigns) {
			state.liveCalls!.push(callsigns);
			if (state.liveError) throw state.liveError;
			return state.liveAircraft ?? [];
		}
	};
}

const T0 = Date.UTC(2027, 0, 10, 8, 0, 0);

describe('flight shared helpers', () => {
	it('normalizes flight numbers and builds unique callsign candidates', () => {
		expect(normalizeFlightNumber(' ba-117 ')).toBe('BA117');
		expect(normalizeFlightNumber('BAW117')).toBe('BAW117');
		expect(isValidFlightNumber('BA117')).toBe(true);
		expect(isValidFlightNumber('BA')).toBe(true);
		expect(isValidFlightNumber('A')).toBe(false);
		expect(isValidFlightNumber('BA117!')).toBe(false);
		expect(isValidFlightNumber('TOO-LONG-123')).toBe(false);
		expect(flightCallsignCandidates('BA117', 'BAW117', 'BA117')).toEqual(['BAW117', 'BA117']);
		expect(flightCallsignCandidates('BA117', null, null)).toEqual(['BA117']);
		expect(flightCallsignCandidates('BAD!', 'BAW117', null)).toEqual(['BAW117']);
	});

	it('draws a great-circle path from origin to destination and handles the dateline', () => {
		const path = greatCirclePath({ lat: 51.4706, lon: -0.46194 }, { lat: 40.6413, lon: -73.7781 }, 32);
		expect(path).toHaveLength(33);
		expect(path[0]).toEqual([-0.46194, 51.4706]);
		expect(path[32][0]).toBeCloseTo(-73.7781, 4);
		expect(path[32][1]).toBeCloseTo(40.6413, 4);
		// Great-circle LHR→JFK bows north of the straight line (midpoint latitude > 45°).
		expect(path[16][1]).toBeGreaterThan(50);
		const tokyoSf = greatCirclePath({ lat: 35.55, lon: 139.78 }, { lat: 37.62, lon: -122.38 }, 16);
		expect(tokyoSf).toHaveLength(17);
		expect(tokyoSf[0]).toEqual([139.78, 35.55]);
		// Unwrapped across the dateline so consecutive longitudes never jump by 360°.
		expect(Math.abs(tokyoSf[16][0] - tokyoSf[15][0])).toBeLessThan(25);
		expect(Math.abs(tokyoSf[16][0] - (139.78 + (360 - 122.38 - 139.78)))).toBeLessThan(20);
	});

	it('simplifies long tracks keeping first/last and formats status/duration', () => {
		const points = Array.from({ length: 10 }, (_, i) => i + 1);
		expect(simplifyFlightTrack(points, 4)).toEqual([1, 4, 7, 10]);
		expect(simplifyFlightTrack(points, 20)).toEqual(points);
		expect(simplifyFlightTrack(points, 2)).toEqual([1, 10]);
		expect(formatFlightDuration(7 * 3_600_000 + 12 * 60_000)).toBe('7 h 12 min');
		expect(formatFlightDuration(45 * 60_000)).toBe('45 min');
		expect(formatFlightDuration(2 * 3_600_000)).toBe('2 h');
		expect(flightStatusLabel('scheduled')).toBe('Scheduled');
		expect(flightStatusLabel('active', aircraft() as never)).toBe('In the air');
		expect(flightStatusLabel('active', aircraft({ onGround: true }) as never)).toBe('On the ground');
		expect(flightStatusLabel('landed')).toBe('Landed');
	});
});

describe('flight provider parsing (adsbdb + adsb.lol)', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('parses adsbdb callsign routes and returns null for unknown callsigns', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => {
				return new Response(
					JSON.stringify({
						response: {
							flightroute: {
								callsign: 'BA117',
								callsign_icao: 'BAW117',
								callsign_iata: 'BA117',
								airline: { name: 'British Airways', icao: 'BAW', iata: 'BA' },
								origin: {
									iata_code: 'LHR',
									icao_code: 'EGLL',
									name: 'London Heathrow Airport',
									municipality: 'London',
									country_name: 'United Kingdom',
									latitude: 51.4706,
									longitude: -0.46194
								},
								destination: {
									iata_code: 'JFK',
									icao_code: 'KJFK',
									name: 'John F. Kennedy International Airport',
									municipality: 'New York',
									country_name: 'United States',
									latitude: 40.6413,
									longitude: -73.7781
								}
							}
						}
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			})
		);
		const parsed = await defaultFlightProvider.lookupRoute('BA117');
		expect(parsed).toMatchObject({
			flightNumber: 'BA117',
			callsignIcao: 'BAW117',
			callsignIata: 'BA117',
			airline: { name: 'British Airways', iata: 'BA', icao: 'BAW' },
			origin: { iata: 'LHR', icao: 'EGLL', city: 'London', lat: 51.4706, lon: -0.46194 },
			destination: { iata: 'JFK', icao: 'KJFK', city: 'New York', lat: 40.6413, lon: -73.7781 }
		});

		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify({ response: 'unknown callsign' }), { status: 404 }))
		);
		expect(await defaultFlightProvider.lookupRoute('ZZ999')).toBeNull();
	});

	it('parses adsb.lol live states (including alt_baro "ground") and surfaces 429 retry-after', async () => {
		const fetchMock = vi.fn(async (url: string) => {
			expect(url).toContain('/callsign/BAW117,BA117');
			return new Response(
				JSON.stringify({
					ac: [
						{
							hex: '4007EF',
							flight: 'BAW117  ',
							lat: 51.2,
							lon: -1.5,
							alt_baro: 32000,
							gs: 450.4,
							track: 270.2,
							baro_rate: -640,
							r: 'G-YMMD',
							t: 'B772',
							seen: 0.5
						},
						{
							hex: 'abc123',
							flight: 'BA117',
							lat: 40.64,
							lon: -73.78,
							alt_baro: 'ground',
							gs: 4,
							seen: 2
						},
						{ flight: 'BAW117', hex: 'bad', lat: 999, lon: 0, alt_baro: 1000 }
					],
					msg: 'No error',
					total: 3
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		});
		vi.stubGlobal('fetch', fetchMock);
		const ac = await defaultFlightProvider.lookupLive(['BAW117', 'BA117']);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(ac).toHaveLength(3);
		expect(ac[0]).toEqual({
			hex: '4007ef',
			flight: 'BAW117',
			lat: 51.2,
			lon: -1.5,
			altitudeFt: 32000,
			groundSpeedKt: 450.4,
			headingDeg: 270.2,
			verticalRateFpm: -640,
			onGround: false,
			registration: 'G-YMMD',
			aircraftType: 'B772',
			seenSeconds: 0.5
		});
		expect(ac[1]).toMatchObject({ flight: 'BA117', altitudeFt: null, onGround: true });
		expect(ac[2]).toMatchObject({ lat: null, lon: null });

		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('rate limited', { status: 429, headers: { 'retry-after': '42' } }))
		);
		await expect(defaultFlightProvider.lookupLive(['BAW117'])).rejects.toMatchObject({
			name: 'FlightUpstreamError',
			status: 429,
			retryAfterSeconds: 42
		});
	});
});

describe('flight tracker service', () => {
	beforeEach(() => {
		seedPair('Alex', 'Sam');
		db().exec('DELETE FROM flight_positions');
		db().exec('DELETE FROM flights');
		live.clearLiveEvents();
		flights.resetFlightPollStateForTests();
	});

	it('looks up a flight route + live state, and maps upstream failures to clear API errors', async () => {
		const state: MockState = { liveAircraft: [aircraft()] };
		const provider = mockProvider(state);
		const result = await flights.lookupFlight(' ba 117 ', provider, T0);
		expect(state.routeCalls).toEqual(['BA117']);
		expect(state.liveCalls).toEqual([['BAW117', 'BA117']]);
		expect(result).toMatchObject({
			flightNumber: 'BA117',
			callsignIcao: 'BAW117',
			callsignIata: 'BA117',
			airline: { name: 'British Airways' },
			origin: { iata: 'LHR', icao: 'EGLL' },
			destination: { iata: 'JFK', icao: 'KJFK' },
			live: {
				lat: 51.2,
				lon: -1.5,
				altitudeFt: 32000,
				groundSpeedKt: 450,
				headingDeg: 270,
				onGround: false,
				aircraftType: 'B772',
				seenAt: new Date(T0).toISOString()
			}
		});

		// live feed failure does not break route preview
		const preview = await flights.lookupFlight(
			'BA117',
			mockProvider({ liveError: new FlightUpstreamError('down') }),
			T0
		);
		expect(preview.live).toBeNull();

		await expectApiAsync(
			() => flights.lookupFlight('ZZ999', mockProvider({ routeResult: null }), T0),
			404,
			'flight_not_found'
		);
		await expectApiAsync(
			() =>
				flights.lookupFlight(
					'BA117',
					mockProvider({ routeError: new FlightUpstreamError('slow down', 429, 30) }),
					T0
				),
			429,
			'flight_upstream_rate_limited'
		);
		await expectApiAsync(
			() =>
				flights.lookupFlight(
					'BA117',
					mockProvider({ routeError: new FlightUpstreamError('boom', 500) }),
					T0
				),
			502,
			'flight_upstream_unavailable'
		);
		await expectApiAsync(() => flights.lookupFlight('BAD!', mockProvider({}), T0), 400, 'validation_error');
	});

	it('creates a scheduled flight with route/date/time preserved, or detects an airborne flight immediately', async () => {
		const owner = authFor('owner');
		const schedule = '2027-01-10T09:30:00.000Z';
		const plain = await flights.createFlight(
			owner,
			{ flightNumber: ' ba-117 ', departureAt: schedule },
			mockProvider({ liveAircraft: [] }),
			T0
		);
		expect(plain).toMatchObject({
			flightNumber: 'BA117',
			callsignIcao: 'BAW117',
			callsignIata: 'BA117',
			airline: { name: 'British Airways', iata: 'BA', icao: 'BAW' },
			// Canonical coordinates come from the bundled OurAirports dataset (not adsbdb's).
			origin: { iata: 'LHR', icao: 'EGLL', lat: 51.4707, lon: -0.4599 },
			destination: { iata: 'JFK', icao: 'KJFK', lat: 40.6394, lon: -73.7793 },
			departureAt: schedule,
			status: 'scheduled',
			addedBy: 'owner',
			takeoffAt: null,
			landedAt: null,
			live: null,
			track: []
		});

		const airborne = await flights.createFlight(
			authFor('partner'),
			{ flightNumber: 'BA117', departureAt: schedule },
			mockProvider({ liveAircraft: [aircraft()] }),
			T0
		);
		expect(airborne).toMatchObject({
			status: 'active',
			addedBy: 'partner',
			takeoffAt: new Date(T0).toISOString(),
			live: {
				lat: 51.2,
				lon: -1.5,
				altitudeFt: 32000,
				onGround: false,
				seenAt: new Date(T0).toISOString()
			}
		});
		expect(airborne.track).toHaveLength(1);
		expect(airborne.track[0]).toMatchObject({ lat: 51.2, lon: -1.5, altFt: 32000 });
	});

	it('adds history-only flights without calling the live feed, and enforces at most 4 tracked flights', async () => {
		const owner = authFor('owner');
		const historyState: MockState = { liveAircraft: [aircraft()] };
		const historyFlight = await flights.createFlight(
			owner,
			{ flightNumber: 'BA117', alreadyLanded: true },
			mockProvider(historyState),
			T0
		);
		expect(historyFlight.status).toBe('landed');
		expect(historyFlight.takeoffAt).toBeNull();
		expect(historyFlight.landedAt).toBeNull();
		expect(historyState.liveCalls).toEqual([]);

		for (let i = 0; i < MAX_TRACKED_FLIGHTS; i += 1) {
			const created = await flights.createFlight(
				owner,
				{ flightNumber: 'BA117' },
				mockProvider({ liveAircraft: [] }),
				T0 + i
			);
			expect(created.status).toBe('scheduled');
		}
		await expectApiAsync(
			() => flights.createFlight(owner, { flightNumber: 'BA117' }, mockProvider({ liveAircraft: [] }), T0 + 10),
			409,
			'flight_limit'
		);
		// History-only entries still work at the limit.
		const extraHistory = await flights.createFlight(
			owner,
			{ flightNumber: 'BA117', alreadyLanded: true },
			mockProvider({ liveAircraft: [] }),
			T0 + 11
		);
		expect(extraHistory.status).toBe('landed');

		// Landing one frees a tracking slot again.
		const tracked = flights.listFlights().filter((f) => f.status !== 'landed');
		expect(tracked).toHaveLength(MAX_TRACKED_FLIGHTS);
		flights.updateFlight(owner, tracked[0].id, { status: 'landed' });
		const replacement = await flights.createFlight(
			owner,
			{ flightNumber: 'BA117' },
			mockProvider({ liveAircraft: [] }),
			T0 + 12
		);
		expect(replacement.status).toBe('scheduled');

		await expectApiAsync(
			() => flights.createFlight(owner, { flightNumber: 'ZZ999' }, mockProvider({ routeResult: null }), T0 + 13),
			404,
			'flight_not_found'
		);
		await expectApiAsync(
			() =>
				flights.createFlight(
					owner,
					{ flightNumber: 'BA117' },
					mockProvider({ routeError: new FlightUpstreamError('down', 500) }),
					T0 + 14
				),
			502,
			'flight_upstream_unavailable'
		);
	});

	it('polls tracked flights in one batched request: takeoff, trail, landing and history promotion', async () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const state: MockState = { liveAircraft: [] };
		const provider = mockProvider(state);
		const created = await flights.createFlight(
			owner,
			{ flightNumber: 'BA117', departureAt: new Date(T0).toISOString() },
			provider,
			T0
		);
		expect(created.status).toBe('scheduled');
		// Create's own initial live check happened before we clear for the poll assertions.
		state.liveCalls = [];

		// Future flight (more than 30 min away) is not polled yet.
		const future = await flights.createFlight(
			owner,
			{ flightNumber: 'BA118', departureAt: new Date(T0 + 48 * 60 * 60 * 1000).toISOString() },
			provider,
			T0
		);
		state.liveCalls = [];

		const ownerInbox: unknown[] = [];
		const partnerInbox: unknown[] = [];
		const offOwner = live.subscribeLiveEvents(USER_IDS.owner, owner.device.id, (e) =>
			ownerInbox.push(e)
		);
		const offPartner = live.subscribeLiveEvents(USER_IDS.partner, partner.device.id, (e) =>
			partnerInbox.push(e)
		);

		// First poll: airborne → scheduled becomes active, takeoff set, first trail point stored.
		state.liveAircraft = [aircraft()];
		const p1 = await flights.pollTrackedFlights({ now: T0 + 60_000, minIntervalMs: 0, provider });
		expect(p1).toMatchObject({ polled: true, updated: 1, rateLimited: false });
		expect(state.liveCalls).toHaveLength(1);
		expect(state.liveCalls[0]).toEqual(['BAW117', 'BA117']);
		const afterTakeoff = flights.getFlightDetail(created.id);
		expect(afterTakeoff.status).toBe('active');
		expect(afterTakeoff.takeoffAt).toBe(new Date(T0 + 60_000).toISOString());
		expect(afterTakeoff.live).toMatchObject({ lat: 51.2, lon: -1.5, altitudeFt: 32000 });
		expect(afterTakeoff.track).toHaveLength(1);
		expect(ownerInbox).toContainEqual({ v: 1, type: 'flight' });
		expect(partnerInbox).toContainEqual({ v: 1, type: 'flight' });
		expect(flights.getFlightDetail(future.id).status).toBe('scheduled');
		expect(flights.getFlightDetail(future.id).lastPolledAt).toBeNull();

		// Same time again inside the poll interval: cached, no upstream call.
		const cached = await flights.pollTrackedFlights({ now: T0 + 62_000, minIntervalMs: 120_000, provider });
		expect(cached.polled).toBe(false);
		expect(state.liveCalls).toHaveLength(1);

		// Second poll 10 min later, moved far: second trail point, same takeoff time, keep active.
		state.liveAircraft = [aircraft({ lat: 50.2, lon: -20.5, altitudeFt: 35_000, groundSpeedKt: 470, headingDeg: 280 })];
		const p2 = await flights.pollTrackedFlights({ now: T0 + 11 * 60_000, minIntervalMs: 0, provider });
		expect(p2.updated).toBe(1);
		const midFlight = flights.getFlightDetail(created.id);
		expect(midFlight.takeoffAt).toBe(new Date(T0 + 60_000).toISOString());
		expect(midFlight.live).toMatchObject({ lat: 50.2, lon: -20.5, altitudeFt: 35_000, headingDeg: 280 });
		expect(midFlight.track).toHaveLength(2);

		// Third poll: on the ground at JFK → landed, landed time set, ground point appended.
		const destinationGround = aircraft({
			flight: 'BAW117',
			lat: 40.6413,
			lon: -73.7781,
			altitudeFt: null,
			groundSpeedKt: 5,
			headingDeg: 90,
			onGround: true
		});
		state.liveAircraft = [destinationGround];
		const p3 = await flights.pollTrackedFlights({ now: T0 + 8 * 3_600_000, minIntervalMs: 0, provider });
		expect(p3.updated).toBe(1);
		const landed = flights.getFlightDetail(created.id);
		expect(landed.status).toBe('landed');
		expect(landed.landedAt).toBe(new Date(T0 + 8 * 3_600_000).toISOString());
		expect(landed.live?.onGround).toBe(true);
		expect(landed.track).toHaveLength(3);
		expect(flights.listFlights().find((f) => f.id === created.id)?.status).toBe('landed');

		// Landed flight is no longer eligible; next poll does nothing.
		state.liveCalls = [];
		const afterLanding = await flights.pollTrackedFlights({ now: T0 + 9 * 3_600_000, minIntervalMs: 0, provider });
		expect(afterLanding.polled).toBe(false);
		expect(state.liveCalls).toHaveLength(0);
		offOwner();
		offPartner();
	});

	it('uses one live request for multiple tracked flights and keeps ground-at-origin scheduled', async () => {
		const owner = authFor('owner');
		const provider = mockProvider({
			liveAircraft: [],
			routeFor: (number) =>
				route({
					flightNumber: number,
					callsignIcao: number.replace('BA', 'BAW'),
					callsignIata: number
				})
		});
		const a = await flights.createFlight(
			owner,
			{ flightNumber: 'BA117', departureAt: new Date(T0).toISOString() },
			provider,
			T0
		);
		const b = await flights.createFlight(
			owner,
			{ flightNumber: 'BA118', departureAt: new Date(T0 + 5 * 60_000).toISOString() },
			provider,
			T0
		);
		const state: MockState = {
			liveAircraft: [
				aircraft({ flight: 'BAW117', lat: 51.4706, lon: -0.46194, altitudeFt: null, groundSpeedKt: 5, onGround: true }),
				aircraft({ flight: 'BAW118', lat: 51.8, lon: -1.1, altitudeFt: 20_000, groundSpeedKt: 320 })
			]
		};
		const p = await flights.pollTrackedFlights({ now: T0 + 60_000, minIntervalMs: 0, provider: mockProvider(state) });
		expect(p.polled).toBe(true);
		expect(state.liveCalls).toHaveLength(1);
		expect([...state.liveCalls![0]].sort()).toEqual(['BA117', 'BA118', 'BAW117', 'BAW118']);
		const first = flights.getFlightDetail(a.id);
		expect(first.status).toBe('scheduled');
		expect(first.live?.onGround).toBe(true);
		expect(first.track).toHaveLength(0);
		const second = flights.getFlightDetail(b.id);
		expect(second.status).toBe('active');
		expect(second.track).toHaveLength(1);
	});

	it('handles adsb.lol 429 rate limits with retry-after backoff and recovers afterwards', async () => {
		const owner = authFor('owner');
		const state: MockState = { liveAircraft: [] };
		const provider = mockProvider(state);
		const created = await flights.createFlight(
			owner,
			{ flightNumber: 'BA117', departureAt: new Date(T0).toISOString() },
			provider,
			T0
		);
		state.liveCalls = [];
		state.liveError = new FlightUpstreamError('rate limited', 429, 120);
		const limited = await flights.pollTrackedFlights({ now: T0 + 60_000, minIntervalMs: 0, provider });
		expect(limited).toMatchObject({ polled: false, updated: 0, rateLimited: true, retryAfterSeconds: 120 });
		expect(state.liveCalls).toHaveLength(1);

		// Still blocked: no upstream request.
		const blocked = await flights.pollTrackedFlights({ now: T0 + 120_000, minIntervalMs: 0, provider });
		expect(blocked).toMatchObject({ rateLimited: true, polled: false });
		expect(state.liveCalls).toHaveLength(1);

		// After retry-after: next poll runs and records live data.
		state.liveError = undefined;
		state.liveAircraft = [aircraft()];
		const recovered = await flights.pollTrackedFlights({ now: T0 + 60_000 + 121_000, minIntervalMs: 0, provider });
		expect(recovered).toMatchObject({ polled: true, updated: 1, rateLimited: false });
		expect(state.liveCalls).toHaveLength(2);
		expect(flights.getFlightDetail(created.id).status).toBe('active');
	});

	it('updates departure/status, deletes flights + positions, sorts lists and thins map tracks', async () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const created = await flights.createFlight(
			owner,
			{ flightNumber: 'BA117', departureAt: new Date(T0).toISOString() },
			mockProvider({ liveAircraft: [] }),
			T0
		);
		const newDeparture = '2027-02-01T12:00:00.000Z';
		const updated = flights.updateFlight(partner, created.id, {
			departureAt: newDeparture,
			status: 'active'
		});
		expect(updated.departureAt).toBe(newDeparture);
		expect(updated.status).toBe('active');
		expect(updated.takeoffAt).toBeTruthy();
		expect(updated.landedAt).toBeNull();

		const landed = flights.updateFlight(owner, created.id, { status: 'landed' });
		expect(landed.status).toBe('landed');
		expect(landed.landedAt).toBeTruthy();
		const rescheduled = flights.updateFlight(owner, created.id, { status: 'scheduled' });
		expect(rescheduled.status).toBe('scheduled');
		expect(rescheduled.takeoffAt).toBeNull();
		expect(rescheduled.landedAt).toBeNull();
		expectApi(() => flights.updateFlight(owner, created.id, { status: 'nope' as never }), 400, 'validation_error');
		expectApi(() => flights.updateFlight(owner, 'flt_missing', { status: 'landed' }), 404, 'not_found');

		// Insert 200 positions directly; the map endpoint thins them to 160 keeping first + last.
		const insert = db().prepare(
			`INSERT INTO flight_positions (flight_id, recorded_at, lat, lon, alt_ft, ground_speed_kt, heading_deg, on_ground)
			 VALUES (?, ?, ?, ?, 30000, 450, 270, 0)`
		);
		for (let i = 0; i < 200; i += 1) {
			insert.run(created.id, T0 + i * 60_000, 50 + i * 0.01, -20 - i * 0.1);
		}
		const detail = flights.getFlightDetail(created.id);
		expect(detail.track).toHaveLength(200);
		const mapEntry = flights.listFlightsForMap().find((f) => f.id === created.id);
		expect(mapEntry?.track).toHaveLength(160);
		expect(mapEntry?.track[0]).toEqual(detail.track[0]);
		expect(mapEntry?.track[159]).toEqual(detail.track[199]);

		const second = await flights.createFlight(
			partner,
			{ flightNumber: 'BA118', departureAt: new Date(T0 + 10_000).toISOString(), alreadyLanded: true },
			mockProvider({ liveAircraft: [] }),
			T0 + 10_000
		);
		flights.updateFlight(owner, created.id, { status: 'active' });
		const listed = flights.listFlights();
		expect(listed.map((f) => f.id)).toEqual([created.id, second.id]);
		expect(listed[0].status).toBe('active');
		expect(listed[1].status).toBe('landed');

		flights.deleteFlight(partner, created.id);
		expectApi(() => flights.getFlightDetail(created.id), 404, 'not_found');
		expectApi(() => flights.deleteFlight(owner, created.id), 404, 'not_found');
		const remaining = db().prepare('SELECT COUNT(*) AS c FROM flight_positions').get() as { c: number };
		expect(Number(remaining.c)).toBe(0);
	});

	it('publishes flight live hints only to the other devices for mutations', async () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const ownerOther: unknown[] = [];
		const ownerSelf: unknown[] = [];
		const partnerInbox: unknown[] = [];
		const offOther = live.subscribeLiveEvents(USER_IDS.owner, 'dev_owner_second', (e) => ownerOther.push(e));
		const offSelf = live.subscribeLiveEvents(USER_IDS.owner, owner.device.id, (e) => ownerSelf.push(e));
		const offPartner = live.subscribeLiveEvents(USER_IDS.partner, partner.device.id, (e) => partnerInbox.push(e));

		const created = await flights.createFlight(
			owner,
			{ flightNumber: 'BA117' },
			mockProvider({ liveAircraft: [] }),
			T0
		);
		expect(ownerOther).toEqual([{ v: 1, type: 'flight' }]);
		expect(partnerInbox).toEqual([{ v: 1, type: 'flight' }]);
		expect(ownerSelf).toEqual([]);

		flights.updateFlight(owner, created.id, { status: 'landed' });
		expect(ownerOther).toHaveLength(2);
		expect(partnerInbox).toHaveLength(2);
		expect(ownerSelf).toEqual([]);

		flights.deleteFlight(owner, created.id);
		expect(ownerOther).toHaveLength(3);
		expect(partnerInbox).toHaveLength(3);
		expect(ownerSelf).toEqual([]);
		offOther();
		offSelf();
		offPartner();
	});

	it('searches and resolves bundled airports for manual origin/destination overrides', () => {
		const lhr = resolveAirport('lhr');
		expect(lhr).toMatchObject({
			iata: 'LHR',
			icao: 'EGLL',
			name: 'London Heathrow Airport',
			city: 'London',
			country: 'GB'
		});
		expect(lhr?.lat).toBeCloseTo(51.47, 2);
		expect(lhr?.lon).toBeCloseTo(-0.46, 2);
		expect(resolveAirport('EGLL')?.iata).toBe('LHR');
		expect(resolveAirport('LHR · London Heathrow Airport, London')?.iata).toBe('LHR');
		expect(resolveAirport('JFK')?.icao).toBe('KJFK');
		expect(resolveAirport('CDG')?.city).toContain('Paris');
		expect(resolveAirport('ARN')).toMatchObject({
			iata: 'ARN',
			icao: 'ESSA',
			lat: 59.6485,
			lon: 17.9288
		});
		expect(resolveAirport('BLQ')).toMatchObject({ iata: 'BLQ', icao: 'LIPE', lat: 44.5354, lon: 11.2887 });
		expect(resolveAirport('AMS')).toMatchObject({ iata: 'AMS', icao: 'EHAM', lat: 52.3086, lon: 4.7639 });
		expect(resolveAirport('ZZZZ')).toBeNull();
		expect(resolveAirport('')).toBeNull();
		expect(resolveAirport('   ')).toBeNull();

		const byCode = searchAirports('LHR');
		expect(byCode[0]).toMatchObject({ iata: 'LHR', icao: 'EGLL' });
		expect(searchAirports('lhr', 3).length).toBeLessThanOrEqual(3);
		const london = searchAirports('London', 8);
		expect(london.length).toBeGreaterThan(0);
		expect(london.some((a) => a.iata === 'LHR')).toBe(true);
		expect(searchAirports('Heathrow').some((a) => a.iata === 'LHR')).toBe(true);
		expect(searchAirports('JFK').some((a) => a.iata === 'JFK')).toBe(true);
		expect(searchAirports('')).toEqual([]);
		expect(searchAirports('zzzzzzzz-no-such-airport')).toEqual([]);
		expect(flightDisplayName({ flightNumber: 'BA117', origin: lhr!, destination: lhr! })).toBe('BA117');
		expect(flightDisplayName({ flightNumber: '', origin: lhr!, destination: lhr! })).toBe('Manual flight');
	});

	it('adds manual history flights with no flight number and no external API calls', async () => {
		const owner = authFor('owner');
		const state: MockState = {
			routeError: new Error('should not be called'),
			liveError: new Error('should not be called')
		};
		const manual = await flights.createFlight(
			owner,
			{
				origin: 'lhr',
				destination: 'CDG',
				departureAt: '2026-11-05T09:15:00.000Z'
			},
			mockProvider(state),
			T0
		);
		expect(state.routeCalls).toEqual([]);
		expect(state.liveCalls).toEqual([]);
		expect(manual).toMatchObject({
			flightNumber: '',
			callsignIcao: null,
			callsignIata: null,
			airline: null,
			origin: { iata: 'LHR', icao: 'EGLL' },
			destination: { iata: 'CDG', icao: 'LFPG' },
			departureAt: '2026-11-05T09:15:00.000Z',
			status: 'landed',
			addedBy: 'owner',
			takeoffAt: null,
			landedAt: null,
			live: null,
			track: []
		});
		expect(flightDisplayName(manual)).toBe('Manual flight');

		// Manual entries without a flight number are always history-only, even without alreadyLanded.
		const explicit = await flights.createFlight(
			owner,
			{ flightNumber: '   ', origin: 'JFK', destination: 'LHR', alreadyLanded: false },
			mockProvider({}),
			T0
		);
		expect(explicit.status).toBe('landed');
		expect(explicit.flightNumber).toBe('');

		// Manual rows with no callsign are never polled.
		flights.updateFlight(owner, manual.id, { status: 'active' });
		const pollState: MockState = { liveAircraft: [aircraft()] };
		const poll = await flights.pollTrackedFlights({
			now: T0 + 60_000,
			minIntervalMs: 0,
			provider: mockProvider(pollState)
		});
		expect(poll.polled).toBe(false);
		expect(pollState.liveCalls).toEqual([]);

		await expectApiAsync(
			() => flights.createFlight(owner, { origin: 'LHR' }, mockProvider({}), T0),
			400,
			'validation_error'
		);
		await expectApiAsync(
			() => flights.createFlight(owner, { origin: 'LHR', destination: 'ZZZZ' }, mockProvider({}), T0),
			400,
			'validation_error'
		);
		await expectApiAsync(
			() => flights.createFlight(owner, { flightNumber: 'BAD!', origin: 'LHR', destination: 'JFK' }, mockProvider({}), T0),
			400,
			'validation_error'
		);
	});

	it('uses manual origin/destination overrides when a queried route is wrong or unavailable', async () => {
		const owner = authFor('owner');
		const wrongRouteProvider = mockProvider({
			routeFor: (number) =>
				route({
					flightNumber: number,
					callsignIcao: 'BAW117',
					callsignIata: 'BA117',
					origin: route().origin,
					destination: route().origin // wrong destination from the lookup
				}),
			liveAircraft: []
		});
		const overridden = await flights.createFlight(
			owner,
			{
				flightNumber: 'BA117',
				origin: 'CDG',
				destination: 'JFK',
				departureAt: new Date(T0).toISOString()
			},
			wrongRouteProvider,
			T0
		);
		expect(overridden.origin.iata).toBe('CDG');
		expect(overridden.destination.iata).toBe('JFK');
		expect(overridden.status).toBe('scheduled');
		expect(overridden.callsignIcao).toBe('BAW117');
		expect(overridden.airline?.name).toBe('British Airways');

		// Lookup failure (old/unknown flight number) still works when both airports are manual.
		const failingState: MockState = {
			routeError: new FlightUpstreamError('unknown', 404),
			liveAircraft: [aircraft({ flight: 'BA999' })]
		};
		const offlineLookup = await flights.createFlight(
			owner,
			{
				flightNumber: 'BA999',
				origin: 'LHR',
				destination: 'JFK',
				departureAt: new Date(T0 + 60_000).toISOString()
			},
			mockProvider(failingState),
			T0
		);
		expect(offlineLookup.origin.iata).toBe('LHR');
		expect(offlineLookup.destination.iata).toBe('JFK');
		expect(offlineLookup.flightNumber).toBe('BA999');
		expect(offlineLookup.callsignIcao).toBeNull();
		expect(offlineLookup.status).toBe('active');
		expect(offlineLookup.live?.lat).toBeCloseTo(51.2, 1);

		// Without manual airports, a failed route lookup still errors clearly.
		await expectApiAsync(
			() =>
				flights.createFlight(
					owner,
					{ flightNumber: 'BA999' },
					mockProvider({ routeError: new FlightUpstreamError('unknown', 404) }),
					T0
				),
			404,
			'flight_not_found'
		);
		await expectApiAsync(
			() => flights.createFlight(owner, { flightNumber: 'BA999' }, mockProvider({ routeResult: null }), T0),
			404,
			'flight_not_found'
		);
	});

	it('edits origin, destination and departure date/time on existing flights', async () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const created = await flights.createFlight(
			owner,
			{ origin: 'LHR', destination: 'JFK', departureAt: '2026-01-01T10:00:00.000Z' },
			mockProvider({}),
			T0
		);
		// Old rows stored slightly different adsbdb coordinates: API reads canonicalize them so the
		// map line endpoint and airport marker always meet at the exact same point.
		db()
			.prepare('UPDATE flights SET origin_lat = ?, origin_lon = ? WHERE id = ?')
			.run(51.4706, -0.46194, created.id);
		const canonical = flights.getFlightDetail(created.id);
		expect(canonical.origin.iata).toBe('LHR');
		expect(canonical.origin.lat).toBe(51.4707);
		expect(canonical.origin.lon).toBe(-0.4599);
		expect(flights.listFlightsForMap().find((f) => f.id === created.id)?.origin.lat).toBe(51.4707);

		const updated = flights.updateFlight(partner, created.id, {
			origin: 'CDG',
			destination: 'AMS',
			departureAt: '2026-01-02T12:34:00.000Z'
		});
		expect(updated.origin).toMatchObject({ iata: 'CDG', icao: 'LFPG', country: 'FR' });
		expect(updated.destination).toMatchObject({ iata: 'AMS', icao: 'EHAM', country: 'NL' });
		expect(updated.departureAt).toBe('2026-01-02T12:34:00.000Z');
		expect(updated.flightNumber).toBe('');
		expect(updated.status).toBe('landed');

		expectApi(
			() => flights.updateFlight(owner, created.id, { origin: 'ZZZZ' }),
			400,
			'validation_error'
		);
		expectApi(
			() => flights.updateFlight(owner, created.id, { destination: 'ZZZZ' }),
			400,
			'validation_error'
		);
		expectApi(
			() => flights.updateFlight(owner, created.id, { departureAt: 'not-a-date' }),
			400,
			'validation_error'
		);
	});
});

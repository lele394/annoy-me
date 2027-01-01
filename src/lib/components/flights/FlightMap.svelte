<script lang="ts">
	import { onMount } from 'svelte';
	import type { FlightLineCollection } from '#lib/client/map/mapkit.ts';
	import {
		flightDisplayName,
		greatCirclePath,
		type FlightAirport,
		type FlightMapEntry
	} from '#lib/shared/flights.ts';
	import type { Role } from '#lib/shared/types.ts';

	// Types only — MapLibre GL + vector styles are imported dynamically on mount.
	import type { MapInstance } from '#lib/client/map/mapkit.ts';
	type MapKit = typeof import('#lib/client/map/mapkit.ts');

	interface Props {
		flights: FlightMapEntry[];
		/** Each person's accent colour — paints the flights they added. */
		colors: Record<Role, string>;
		names?: Record<Role, string>;
		/** When set, frame this flight instead of the whole world. */
		fitId?: string | null;
		ariaLabel?: string;
	}

	let {
		flights,
		colors,
		names = { owner: 'Owner', partner: 'Partner' },
		fitId = null,
		ariaLabel = 'Map of your flights'
	}: Props = $props();

	let container = $state<HTMLDivElement | undefined>(undefined);
	let ready = $state(false);
	let loadError = $state(false);

	let kit: MapKit | null = null;
	let map: MapInstance | null = null;
	let markers: Array<{ remove(): void }> = [];
	let stopTheme: (() => void) | null = null;
	let resizeObserver: ResizeObserver | null = null;
	let lastFitKey = '';

	function colorOf(role: Role): string {
		return colors[role] ?? (role === 'owner' ? '#6b9bff' : '#ff6b5c');
	}

	interface AirportPoint {
		code: string;
		color: string;
		lat: number;
		lon: number;
	}

	/**
	 * One shared coordinate per airport code — used by BOTH the airport markers and the route line
	 * endpoints so points and lines always meet exactly, even if two stored flights came from
	 * different data sources.
	 */
	function buildAirportMap(): Map<string, AirportPoint> {
		const airports = new Map<string, AirportPoint>();
		for (const flight of flights) {
			const color = colorOf(flight.addedBy);
			for (const airport of [flight.origin, flight.destination]) {
				const key = `${airport.iata}|${airport.icao}`;
				if (!airports.has(key)) {
					airports.set(key, {
						code: airport.iata || airport.icao,
						color,
						lat: airport.lat,
						lon: airport.lon
					});
				}
			}
		}
		return airports;
	}

	function airportPosition(
		airport: FlightAirport,
		airports: Map<string, AirportPoint>
	): { lat: number; lon: number } {
		const point = airports.get(`${airport.iata}|${airport.icao}`);
		return point ? { lat: point.lat, lon: point.lon } : { lat: airport.lat, lon: airport.lon };
	}

	function routePoints(
		flight: FlightMapEntry,
		airports: Map<string, AirportPoint>
	): Array<[number, number]> {
		const coords = greatCirclePath(
			airportPosition(flight.origin, airports),
			airportPosition(flight.destination, airports),
			72
		);
		const extra: Array<[number, number]> = [];
		if (flight.live) extra.push([flight.live.lon, flight.live.lat]);
		for (const point of flight.track) extra.push([point.lon, point.lat]);
		return coords.concat(extra);
	}

	function buildLines(airports: Map<string, AirportPoint>): FlightLineCollection {
		const features: FlightLineCollection['features'] = [];
		for (const flight of flights) {
			const color = colorOf(flight.addedBy);
			const selected = fitId === flight.id;
			const active = flight.status === 'active';
			const scheduled = flight.status === 'scheduled';
			const trackCoords: Array<[number, number]> = flight.track.map((p) => [p.lon, p.lat]);
			const hasTrack = trackCoords.length >= 2;
			const route = greatCirclePath(
				airportPosition(flight.origin, airports),
				airportPosition(flight.destination, airports),
				72
			);
			const baseOpacity = selected
				? 0.92
				: scheduled
					? 0.4
					: active
						? hasTrack
							? 0.32
							: 0.88
						: hasTrack
							? 0.36
							: 0.72;
			const baseWidth = selected
				? hasTrack
					? 2.4
					: 3.8
				: active
					? hasTrack
						? 1.8
						: 3.2
					: scheduled
						? 2
						: hasTrack
							? 1.6
							: 2.4;
			features.push({
				type: 'Feature',
				properties: { color, width: baseWidth, opacity: baseOpacity },
				geometry: { type: 'LineString', coordinates: route }
			});
			if (hasTrack) {
				features.push({
					type: 'Feature',
					properties: {
						color,
						width: selected ? 4.2 : active ? 3.5 : 2.8,
						opacity: selected ? 1 : active ? 0.96 : 0.82
					},
					geometry: { type: 'LineString', coordinates: trackCoords }
				});
			}
		}
		return { type: 'FeatureCollection', features };
	}

	function renderLines(): void {
		if (!map || !kit || !ready) return;
		kit.syncFlightLayers(map, buildLines(buildAirportMap()));
	}

	function renderMarkers(forceFit = false): void {
		if (!map || !kit) return;
		for (const marker of markers) marker.remove();
		markers = [];
		const airports = buildAirportMap();

		// Airport dots + labels (one per unique airport code, same shared coordinates as lines).
		for (const airport of airports.values()) {
			const element = kit.createFlightAirportMarker(airport.code, airport.color);
			const marker = new kit.Marker({ element, anchor: 'center' })
				.setLngLat([airport.lon, airport.lat])
				.addTo(map);
			markers.push(marker);
		}

		// Live planes for active flights.
		for (const flight of flights) {
			if (flight.status !== 'active' || !flight.live) continue;
			const color = colorOf(flight.addedBy);
			const label = `${flightDisplayName(flight)} · ${flight.origin.iata} → ${flight.destination.iata}`;
			const element = kit.createFlightPlaneMarker(color, flight.live.headingDeg ?? 0, label);
			const marker = new kit.Marker({ element, anchor: 'center' })
				.setLngLat([flight.live.lon, flight.live.lat])
				.addTo(map);
			markers.push(marker);
		}

		// Fit to the selected flight (when asked) or to every flight; only refit when the key changes.
		const focus = fitId ? flights.find((flight) => flight.id === fitId) : null;
		const scope = focus ? [focus] : flights;
		const points: Array<[number, number]> = [];
		for (const flight of scope) {
			for (const point of routePoints(flight, airports)) points.push(point);
		}
		const fitKey = `${focus ? focus.id : 'all'}:${scope.map((f) => f.id).join(',')}`;
		if (points.length === 0) {
			if (forceFit || lastFitKey !== 'empty') {
				lastFitKey = 'empty';
				kit.centerMap(map, [10, 20], 2, false);
			}
			return;
		}
		if (!forceFit && fitKey === lastFitKey) return;
		lastFitKey = fitKey;
		// Add a little padding around a single flight so endpoint markers aren't edge-hugging.
		const lngs = points.map((p) => p[0]);
		const lats = points.map((p) => p[1]);
		const pad = focus ? 1.2 : 0.8;
		const boundsPoints: Array<[number, number]> = [
			[Math.min(...lngs) - pad, Math.min(...lats) - pad],
			[Math.max(...lngs) + pad, Math.max(...lats) + pad]
		];
		kit.fitMapPadded(map, boundsPoints, {
			maxZoom: focus ? 6 : 5,
			singleZoom: 6,
			topHeadroom: 16,
			animate: false
		});
	}

	function renderAll(forceFit = false): void {
		renderLines();
		renderMarkers(forceFit);
	}

	onMount(() => {
		let disposed = false;
		(async () => {
			try {
				const mod = await import('#lib/client/map/mapkit.ts');
				if (disposed || !container) return;
				kit = mod;
				const instance = mod.createBaseMap(container, {
					center: [10, 20],
					zoom: 2,
					dark: mod.prefersDark()
				});
				map = instance;
				instance.on('style.load', () => {
					if (!disposed) renderAll(false);
				});
				stopTheme = mod.watchColorScheme((dark) => instance.setStyle(mod.mapStyle(dark)));
				// Keep the WebGL canvas + DOM markers in sync when the map box changes size
				// (orientation change, responsive layout, fonts, mobile URL bar, etc.).
				if (typeof ResizeObserver !== 'undefined') {
					resizeObserver = new ResizeObserver(() => {
						if (disposed || !map) return;
						map.resize();
						requestAnimationFrame(() => {
							if (!disposed) renderAll(false);
						});
					});
					resizeObserver.observe(container);
				}
				ready = true;
				requestAnimationFrame(() => {
					if (!disposed) renderAll(true);
				});
			} catch (err) {
				console.error('flight map failed to load', err);
				loadError = true;
			}
		})();
		return () => {
			disposed = true;
			resizeObserver?.disconnect();
			resizeObserver = null;
			stopTheme?.();
			stopTheme = null;
			for (const marker of markers) marker.remove();
			markers = [];
			map?.remove();
			map = null;
			kit = null;
			ready = false;
			lastFitKey = '';
		};
	});

	$effect(() => {
		void flights;
		void colors;
		void fitId;
		if (ready) renderAll(false);
	});

	let hasFlights = $derived(flights.length > 0);
</script>

<div
	class="relative isolate h-full w-full overflow-hidden rounded-[22px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[4px_4px_0_0_var(--pop-shadow)]"
	data-flight-map
	data-no-section-swipe
>
	<div bind:this={container} class="map-box h-full w-full" role="application" aria-label={ariaLabel}></div>

	{#if !ready && !loadError}
		<div class="pointer-events-none absolute inset-0 z-[500] flex items-center justify-center text-sm text-[var(--ink-soft)]">
			Loading map…
		</div>
	{/if}
	{#if loadError}
		<div class="absolute inset-0 z-[500] flex items-center justify-center p-6 text-center text-sm text-[var(--ink-soft)]">
			Couldn't load the map. Check your connection and try again.
		</div>
	{/if}
	{#if ready && !hasFlights}
		<div class="pointer-events-none absolute inset-0 z-[400] flex items-center justify-center p-6 text-center text-sm text-[var(--ink-soft)]">
			Add your first flight and its route will appear here.
		</div>
	{/if}
</div>

<style>
	/*
	 * Marker roots are also `.maplibregl-marker` elements: they MUST stay absolutely positioned
	 * at (top:0, left:0) with MapLibre's transform. A `position: relative` here puts each marker
	 * into normal flow, so markers stack vertically by their own heights and drift away from
	 * the route line endpoints (by 16/32/… px depending on marker order).
	 */
	:global(.flight-plane-wrap) {
		position: absolute;
		top: 0;
		left: 0;
		display: flex;
		width: 46px;
		height: 46px;
		align-items: center;
		justify-content: center;
		pointer-events: none;
	}

	:global(.flight-plane-pulse) {
		position: absolute;
		inset: 5px;
		border-radius: 999px;
		border: 2px solid var(--flight-color);
		background: color-mix(in srgb, var(--flight-color) 22%, transparent);
	}

	:global(.flight-plane-svg) {
		position: relative;
		transform-origin: 50% 50%;
		filter: drop-shadow(1px 2px 0 rgba(0, 0, 0, 0.28));
		transition: transform 500ms ease-out;
	}

	:global(.flight-airport-wrap) {
		position: absolute;
		top: 0;
		left: 0;
		width: 16px;
		height: 16px;
		pointer-events: none;
	}

	:global(.flight-airport-dot) {
		position: absolute;
		left: 50%;
		top: 50%;
		width: 11px;
		height: 11px;
		transform: translate(-50%, -50%);
		border: 2px solid var(--pop-border);
		border-radius: 999px;
		background: var(--flight-color);
		box-shadow: 1px 1px 0 0 var(--pop-shadow);
	}

	:global(.flight-airport-code) {
		position: absolute;
		left: 50%;
		bottom: 12px;
		transform: translateX(-50%);
		padding: 1px 5px;
		border: 2px solid var(--pop-border);
		border-radius: 999px;
		background: var(--card);
		box-shadow: 1px 1px 0 0 var(--pop-shadow);
		color: var(--ink);
		font-family: var(--font-display);
		font-size: 9px;
		font-weight: 700;
		line-height: 1.25;
		white-space: nowrap;
	}

	.map-box {
		/* Basemap attribution/zoom controls stay readable inside the rounded frame. */
		overflow: hidden;
	}
</style>

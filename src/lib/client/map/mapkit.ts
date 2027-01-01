// Shared MapLibre GL helpers for both maps (Live map + History map).
//
// Vector tiles + glyphs come from OpenFreeMap (https://openfreemap.org — free, no API key).
// The visual style is ours: src/lib/client/map/style-light.json / style-dark.json, generated
// from OpenFreeMap's Liberty style by scripts/build-map-style.mjs and recoloured to the
// app's "Sticker & Ink" palette. Nothing about the style is fetched from a third party at runtime.

import {
	AttributionControl,
	type GeoJSONSource,
	Map as MlMap,
	Marker,
	NavigationControl,
	setWorkerUrl,
	type StyleSpecification
} from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import darkStyle from './style-dark.json';
import lightStyle from './style-light.json';

export { Marker };
export type MapInstance = MlMap;
export type { StyleSpecification };
type GeoJsonData = Parameters<GeoJSONSource['setData']>[0];

/** 15 % of the map on each side, so pins never hug the frame. */
export const MAP_FIT_PADDING = 0.15;
/** Tailwind-free literal colours for the accuracy circles (style expressions can't read CSS vars). */
export const LIVE_COLORS = { sky: '#6b9bff', coral: '#ff6b5c' } as const;

/** Height of the live pin above its tip, and of the photo pin (px) — used for top fit padding. */
export const LIVE_PIN_HEIGHT = 56;
export const PHOTO_PIN_HEIGHT = 64;
/** Height of a trip map pin (single photo or grouped cluster) above its tip (px). */
export const TRIP_PIN_HEIGHT = 74;

let workerConfigured = false;
function ensureWorker(): void {
	if (workerConfigured) return;
	workerConfigured = true;
	// MapLibre v6 loads its worker relative to its own module URL; Vite emits the worker as an
	// asset instead, so point MapLibre at that asset explicitly.
	setWorkerUrl(workerUrl);
}

export function prefersDark(): boolean {
	return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Re-run `cb` whenever the OS colour scheme flips (the map style follows the app theme). */
export function watchColorScheme(cb: (dark: boolean) => void): () => void {
	const mq = window.matchMedia('(prefers-color-scheme: dark)');
	const handler = () => cb(mq.matches);
	mq.addEventListener('change', handler);
	return () => mq.removeEventListener('change', handler);
}

export function mapStyle(dark: boolean): StyleSpecification {
	return (dark ? darkStyle : lightStyle) as unknown as StyleSpecification;
}

export interface BaseMapOptions {
	center: [number, number];
	zoom: number;
	dark: boolean;
}

/** Create a themed MapLibre map with the app's attribution + zoom controls. */
export function createBaseMap(container: HTMLDivElement, opts: BaseMapOptions): MlMap {
	ensureWorker();
	const map = new MlMap({
		container,
		style: mapStyle(opts.dark),
		center: opts.center,
		zoom: opts.zoom,
		minZoom: 2,
		maxZoom: 19,
		attributionControl: false,
		dragRotate: false,
		pitchWithRotate: false,
		touchPitch: false
	});
	map.touchZoomRotate.disableRotation();
	map.keyboard.disableRotation();
	map.addControl(new AttributionControl({ compact: false }), 'bottom-left');
	map.addControl(new NavigationControl({ showCompass: false, visualizePitch: false }), 'bottom-right');
	return map;
}

function paddingFor(map: MlMap, topHeadroomPx: number) {
	const el = map.getContainer();
	const w = el.clientWidth;
	const h = el.clientHeight;
	return {
		w,
		h,
		padding: {
			left: Math.round(w * MAP_FIT_PADDING),
			right: Math.round(w * MAP_FIT_PADDING),
			bottom: Math.round(h * MAP_FIT_PADDING),
			// 15 % on top too, but never less than the pin height (plus a little air) so the
			// pin head is never clipped by the top edge.
			top: Math.round(Math.max(h * MAP_FIT_PADDING, topHeadroomPx + 10))
		}
	};
}

export interface FitOptions {
	/** Highest zoom the fit may use (so two pins a few metres apart don't zoom to street level). */
	maxZoom: number;
	/** Zoom used when there is only one point. */
	singleZoom?: number;
	/** Pixels the marker extends above its anchor (pin height), added to the top padding if needed. */
	topHeadroom?: number;
	animate?: boolean;
}

/**
 * Frame a set of [lng, lat] points with ~15 % padding on every side. One point → centred at
 * `singleZoom`. Two points at the same spot → `maxZoom` (not an error).
 */
export function fitMapPadded(map: MlMap, points: Array<[number, number]>, opts: FitOptions): void {
	if (points.length === 0) return;
	const el = map.getContainer();
	if (!el.clientWidth || !el.clientHeight) return;
	const singleZoom = opts.singleZoom ?? opts.maxZoom;
	const animate = opts.animate ?? false;

	if (points.length === 1) {
		const target = { center: points[0], zoom: singleZoom };
		if (animate) map.easeTo({ ...target, duration: 350 });
		else map.jumpTo(target);
		return;
	}

	let minLng = Infinity;
	let maxLng = -Infinity;
	let minLat = Infinity;
	let maxLat = -Infinity;
	for (const [lng, lat] of points) {
		if (lng < minLng) minLng = lng;
		if (lng > maxLng) maxLng = lng;
		if (lat < minLat) minLat = lat;
		if (lat > maxLat) maxLat = lat;
	}
	const { padding } = paddingFor(map, opts.topHeadroom ?? 0);
	const bounds: [[number, number], [number, number]] = [
		[minLng, minLat],
		[maxLng, maxLat]
	];
	map.fitBounds(bounds, {
		padding,
		maxZoom: opts.maxZoom,
		...(animate ? { duration: 350 } : { duration: 0 }),
		essential: true
	});
}

/** Centre on a single point (the "fit" button when there is only one pin). */
export function centerMap(map: MlMap, point: [number, number], zoom: number, animate = true): void {
	if (animate) map.easeTo({ center: point, zoom, duration: 350 });
	else map.jumpTo({ center: point, zoom });
}

/** A closed ring approximating a circle of `radiusM` metres around [lat, lon] (for accuracy circles). */
export function circleRing(lat: number, lon: number, radiusM: number, steps = 72): Array<[number, number]> {
	const earthRadius = 6_371_008.8;
	const latRad = (lat * Math.PI) / 180;
	const dLat = ((radiusM / earthRadius) * 180) / Math.PI;
	const dLon = dLat / Math.max(0.2, Math.cos(latRad));
	const ring: Array<[number, number]> = [];
	for (let i = 0; i < steps; i += 1) {
		const angle = (i / steps) * Math.PI * 2;
		ring.push([lon + Math.cos(angle) * dLon, lat + Math.sin(angle) * dLat]);
	}
	ring.push(ring[0]);
	return ring;
}

/** The teardrop pin used by both maps. The tip sits at (22, 56) — the bottom centre of the 44×56 box. */
export const PIN_PATH =
	'M 7.3 27.4 A 16.5 16.5 0 1 1 36.7 27.4 L 22 56 Z';

/** Marker root for a live spot: a precise pin (tip on the coordinate) over a small ground dot. */
export function createLivePin(color: string, label: string): HTMLDivElement {
	const root = document.createElement('div');
	root.className = 'map-pin-wrap';
	root.style.setProperty('--pin-color', color);
	root.title = label;
	root.setAttribute('role', 'img');
	root.setAttribute('aria-label', label);
	root.innerHTML = `
		<svg class="map-pin-svg" width="44" height="56" viewBox="0 0 44 56" aria-hidden="true">
			<path class="map-pin-body" d="${PIN_PATH}" />
			<circle class="map-pin-halo" cx="22" cy="20" r="8.5" />
			<circle class="map-pin-dot" cx="22" cy="20" r="4.2" />
		</svg>`;
	return root;
}

/** Tiny dot at the exact coordinate under a live pin. */
export function createGroundDot(color: string): HTMLDivElement {
	const root = document.createElement('div');
	root.className = 'map-dot-wrap';
	root.style.setProperty('--pin-color', color);
	root.innerHTML = `<span class="map-dot" aria-hidden="true"></span>`;
	return root;
}

/** Photo-history marker: a teardrop pin whose tip is the picture's location, photo in its head. */
export function createPhotoPin(photo: { seq: number; thumbUrl: string | null; title: string }, selected: boolean): HTMLDivElement {
	const root = document.createElement('div');
	root.className = 'photo-pin-wrap';
	root.title = photo.title;
	root.setAttribute('role', 'button');
	root.setAttribute('aria-label', photo.title);
	if (selected) root.classList.add('is-selected');

	const pin = document.createElement('div');
	pin.className = `photo-pin${selected ? ' is-selected' : ''}`;
	pin.innerHTML = `
		<svg class="photo-pin-svg" width="52" height="64" viewBox="0 0 52 64" aria-hidden="true">
			<path class="photo-pin-body" d="M 9.5 31.3 A 18.5 18.5 0 1 1 42.5 31.3 L 26 64 Z" />
		</svg>`;
	const thumb = document.createElement('span');
	thumb.className = 'photo-pin-thumb';
	if (photo.thumbUrl) {
		const img = document.createElement('img');
		img.src = photo.thumbUrl;
		img.alt = '';
		img.draggable = false;
		img.decoding = 'async';
		thumb.appendChild(img);
	}
	pin.appendChild(thumb);
	root.appendChild(pin);
	return root;
}

/**
 * Trip map marker for several photos taken at (roughly) the same place: a butter teardrop pin
 * (tip on the group's centre) with the newest photo's thumbnail in its head and a coral count
 * badge. Single photos on a trip use `createPhotoPin` as usual.
 */
export function createTripClusterPin(
	cluster: { count: number; thumbUrl: string | null; title: string },
	selected = false
): HTMLDivElement {
	const root = document.createElement('div');
	root.className = 'trip-cluster-wrap';
	root.title = cluster.title;
	root.setAttribute('role', 'button');
	root.setAttribute('aria-label', cluster.title);
	if (selected) root.classList.add('is-selected');

	const pin = document.createElement('div');
	pin.className = `trip-cluster-pin${selected ? ' is-selected' : ''}`;
	pin.innerHTML = `
		<svg class="trip-cluster-svg" width="58" height="74" viewBox="0 0 58 74" aria-hidden="true">
			<path class="trip-cluster-body" d="M 9 40.4 A 23 23 0 1 1 49 40.4 L 29 74 Z" />
		</svg>`;
	const thumb = document.createElement('span');
	thumb.className = 'trip-cluster-thumb';
	if (cluster.thumbUrl) {
		const img = document.createElement('img');
		img.src = cluster.thumbUrl;
		img.alt = '';
		img.draggable = false;
		img.decoding = 'async';
		thumb.appendChild(img);
	}
	pin.appendChild(thumb);
	const badge = document.createElement('span');
	badge.className = 'trip-cluster-count';
	badge.textContent = String(cluster.count);
	pin.appendChild(badge);
	root.appendChild(pin);
	return root;
}

export interface FlightLineFeatureProperties {
	color: string;
	width: number;
	opacity: number;
}

export interface FlightLineCollection {
	type: 'FeatureCollection';
	features: Array<{
		type: 'Feature';
		properties: FlightLineFeatureProperties;
		geometry: { type: 'LineString'; coordinates: Array<[number, number]> };
	}>;
}

/** Draw flight route/track lines (coloured per flight) above the base map, below DOM markers. */
export function syncFlightLayers(map: MlMap, data: FlightLineCollection): void {
	const sourceId = 'flights';
	try {
		const existing = map.getSource(sourceId) as GeoJSONSource | undefined;
		if (existing) {
			void existing.setData(data as unknown as GeoJsonData);
		} else {
			map.addSource(sourceId, { type: 'geojson', data: data as unknown as GeoJsonData });
		}
		if (!map.getLayer('flights-glow')) {
			map.addLayer({
				id: 'flights-glow',
				type: 'line',
				source: sourceId,
				layout: { 'line-cap': 'round', 'line-join': 'round' },
				paint: {
					'line-color': ['get', 'color'],
					'line-width': ['+', ['get', 'width'], 6],
					'line-opacity': 0.2,
					'line-blur': 4
				}
			});
		}
		if (!map.getLayer('flights-line')) {
			map.addLayer({
				id: 'flights-line',
				type: 'line',
				source: sourceId,
				layout: { 'line-cap': 'round', 'line-join': 'round' },
				paint: {
					'line-color': ['get', 'color'],
					'line-width': ['get', 'width'],
					'line-opacity': ['get', 'opacity']
				}
			});
		}
	} catch {
		// The style is still loading / being swapped: the `style.load` handler calls this again.
	}
}

/** Rotating plane marker for a live flight (heading 0 = north/up). */
export function createFlightPlaneMarker(
	color: string,
	headingDeg: number,
	label: string
): HTMLDivElement {
	const root = document.createElement('div');
	root.className = 'flight-plane-wrap';
	root.style.setProperty('--flight-color', color);
	root.title = label;
	root.setAttribute('role', 'img');
	root.setAttribute('aria-label', label);
	const heading = Number.isFinite(headingDeg) ? headingDeg : 0;
	root.innerHTML = `
		<span class="flight-plane-pulse" aria-hidden="true"></span>
		<svg class="flight-plane-svg" width="34" height="34" viewBox="0 0 24 24" style="transform: rotate(${heading}deg)" aria-hidden="true">
			<path d="M12 2.5c.9 0 1.6 1.2 1.6 2.8v5.1l6.2 3.7c.4.2.6.5.6.9v1.2L13.6 14v4.4l1.9 1.4c.3.2.5.5.5.9v1.1L12 20.7l-4 1.1v-1.1c0-.4.2-.7.5-.9l1.9-1.4V14L3.6 16.2V15c0-.4.2-.7.6-.9l6.2-3.7V5.3c0-1.6.7-2.8 1.6-2.8z" fill="var(--flight-color)" stroke="var(--pop-border)" stroke-width="1.2" stroke-linejoin="round"/>
		</svg>`;
	return root;
}

/** Small airport dot + IATA/ICAO label for the flight map. */
export function createFlightAirportMarker(code: string, color: string): HTMLDivElement {
	const root = document.createElement('div');
	root.className = 'flight-airport-wrap';
	root.style.setProperty('--flight-color', color);
	root.title = code;
	root.setAttribute('aria-label', code);
	root.innerHTML = `
		<span class="flight-airport-code">${code.replace(/[<>&"']/g, '')}</span>
		<span class="flight-airport-dot" aria-hidden="true"></span>`;
	return root;
}

export type AccuracyCollection = {
	type: 'FeatureCollection';
	features: Array<{
		type: 'Feature';
		properties: { color: string };
		geometry: { type: 'Polygon'; coordinates: Array<Array<[number, number]>> };
	}>;
};

/**
 * (Re)add the accuracy-circle layers after a style load or theme switch, then apply `data`.
 * Layers live above the base map but below DOM markers (markers are always on top).
 */
export function syncAccuracyLayers(map: MlMap, data: AccuracyCollection): void {
	const sourceId = 'accuracy';
	try {
		const existing = map.getSource(sourceId) as GeoJSONSource | undefined;
		if (existing) void existing.setData(data as unknown as GeoJsonData);
		else map.addSource(sourceId, { type: 'geojson', data: data as unknown as GeoJsonData });
		if (!map.getLayer('accuracy-fill')) {
			map.addLayer({
				id: 'accuracy-fill',
				type: 'fill',
				source: sourceId,
				paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.16 }
			});
		}
		if (!map.getLayer('accuracy-line')) {
			map.addLayer({
				id: 'accuracy-line',
				type: 'line',
				source: sourceId,
				paint: { 'line-color': ['get', 'color'], 'line-opacity': 0.85, 'line-width': 2 }
			});
		}
	} catch {
		// The style is still loading (or being swapped): the `style.load` handler calls this again.
	}
}

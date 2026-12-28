<script lang="ts" module>
	export interface MapLayer {
		marker: LocationInfo | null;
		theme: 'sky' | 'coral';
		/** The person's chosen accent colour ("#rrggbb"); falls back to the theme colour. */
		color?: string;
		/** Marker title / accessibility label (e.g. "You" or the other person's name). */
		label?: string;
	}
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import type { LocationInfo } from '#lib/shared/types.ts';
	// Types only — the real mapkit module (MapLibre GL + vector styles) is imported dynamically on
	// mount so none of it lands in the initial bundle.
	import type { AccuracyCollection, MapInstance } from '#lib/client/map/mapkit.ts';

	type MapKit = typeof import('#lib/client/map/mapkit.ts');

	interface Props {
		/** One layer per person: own latest spot (sky) and the other person's shared spot (coral). */
		layers: MapLayer[];
		fitKey?: string;
		ariaLabel?: string;
	}

	let { layers, fitKey = 'default', ariaLabel = 'Map of shared locations' }: Props = $props();

	let container = $state<HTMLDivElement | undefined>(undefined);
	let ready = $state(false);
	let loadError = $state(false);

	// Plain (non-reactive) map handles; MapLibre objects must not be wrapped in Svelte proxies.
	let kit: MapKit | null = null;
	let map: MapInstance | null = null;
	let markers: Array<{ remove(): void }> = [];
	let stopTheme: (() => void) | null = null;
	let lastFitKey: string | null = null;
	let fittedThemes = '';
	let accuracyData: AccuracyCollection = { type: 'FeatureCollection', features: [] };

	onMount(() => {
		let disposed = false;
		(async () => {
			try {
				// Loaded on demand: MapLibre + the vector styles are only fetched when a map mounts.
				const mod = await import('#lib/client/map/mapkit.ts');
				if (disposed || !container) return;
				kit = mod;
				const instance = mod.createBaseMap(container, {
					center: [20, 10],
					zoom: 2,
					dark: mod.prefersDark()
				});
				map = instance;
				// The style is (re)loaded on first paint and on every light/dark switch: put the
				// accuracy-circle layers back on top of the fresh style.
				instance.on('style.load', () => mod.syncAccuracyLayers(instance, accuracyData));
				stopTheme = mod.watchColorScheme((dark) => instance.setStyle(mod.mapStyle(dark)));
				ready = true;
				// One frame so the container has its final size before framing the pins.
				requestAnimationFrame(() => {
					if (!disposed) render(true);
				});
			} catch (err) {
				console.error('map failed to load', err);
				loadError = true;
			}
		})();
		return () => {
			disposed = true;
			stopTheme?.();
			stopTheme = null;
			for (const marker of markers) marker.remove();
			markers = [];
			map?.remove();
			map = null;
			kit = null;
			ready = false;
		};
	});

	// Re-render markers whenever the latest spots change (after MapLibre is ready).
	$effect(() => {
		void layers;
		void fitKey;
		if (ready) render(false);
	});

	function computeAccuracy(): AccuracyCollection {
		const features: AccuracyCollection['features'] = [];
		for (const layer of layers) {
			const spot = layer.marker;
			if (!spot) continue;
			if (spot.accuracyM && spot.accuracyM > 0 && spot.accuracyM < 25_000) {
				features.push({
					type: 'Feature',
					properties: {
						color: layer.color ?? kit?.LIVE_COLORS[layer.theme] ?? '#6b9bff'
					},
					geometry: {
						type: 'Polygon',
						coordinates: [kit ? kit.circleRing(spot.lat, spot.lon, spot.accuracyM) : []]
					}
				});
			}
		}
		return { type: 'FeatureCollection', features };
	}

	function currentPoints(): Array<[number, number]> {
		const points: Array<[number, number]> = [];
		for (const layer of layers) {
			if (layer.marker) points.push([layer.marker.lon, layer.marker.lat]);
		}
		return points;
	}

	function render(forceFit: boolean) {
		if (!map || !kit) return;
		for (const marker of markers) marker.remove();
		markers = [];
		const themes: string[] = [];

		for (const layer of layers) {
			const spot = layer.marker;
			if (!spot) continue;
			themes.push(layer.theme);
			const label = layer.label ?? (layer.theme === 'sky' ? 'You' : 'Other person');
			const lngLat: [number, number] = [spot.lon, spot.lat];
			const color = layer.color ?? kit.LIVE_COLORS[layer.theme];

			// Small dot exactly on the coordinate, then the pin whose tip lands on that dot.
			const dotEl = kit.createGroundDot(color);
			dotEl.style.pointerEvents = 'none';
			const dot = new kit.Marker({ element: dotEl, anchor: 'center' }).setLngLat(lngLat).addTo(map);
			const pin = new kit.Marker({ element: kit.createLivePin(color, label), anchor: 'bottom' })
				.setLngLat(lngLat)
				.addTo(map);
			markers.push(dot, pin);
		}

		accuracyData = computeAccuracy();
		kit.syncAccuracyLayers(map, accuracyData);

		// Frame both pins on first display (and when a pin that wasn't on screen before appears):
		// fitBounds with 15 % padding on every side, plus room for the pin head on top.
		const themesNow = [...themes].sort().join(',');
		const gainedTheme = themes.some((theme) => !fittedThemes.split(',').includes(theme));
		if (forceFit || fitKey !== lastFitKey || gainedTheme) {
			lastFitKey = fitKey;
			fittedThemes = themesNow;
			kit.fitMapPadded(map, currentPoints(), {
				maxZoom: 15,
				singleZoom: 15,
				topHeadroom: kit.LIVE_PIN_HEIGHT
			});
		} else {
			fittedThemes = themesNow;
		}
	}

	/** Re-center on every marker currently drawn (the button on the page). */
	export function recenter(): void {
		if (!map || !kit) return;
		const points = currentPoints();
		if (points.length === 0) {
			kit.centerMap(map, [20, 10], 2, true);
			return;
		}
		fittedThemes = layers
			.filter((layer) => layer.marker)
			.map((layer) => layer.theme)
			.sort()
			.join(',');
		kit.fitMapPadded(map, points, {
			maxZoom: 15,
			singleZoom: 15,
			topHeadroom: kit.LIVE_PIN_HEIGHT,
			animate: true
		});
	}

	let hasData = $derived(layers.some((layer) => layer.marker !== null));
</script>

<div
	class="relative isolate h-full w-full overflow-hidden rounded-[22px] border-2 border-[var(--pop-border)] shadow-[4px_4px_0_0_var(--pop-shadow)]"
	style="background: var(--sunken);"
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
	{#if ready && !hasData}
		<div class="pointer-events-none absolute inset-0 z-[400] flex items-center justify-center p-6 text-center text-sm text-[var(--ink-soft)]">
			No positions yet.
		</div>
	{/if}
</div>

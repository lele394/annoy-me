<script lang="ts">
	import { onMount } from 'svelte';
	import type { TripImage } from '#lib/shared/types.ts';
	import { clusterTripImages } from '#lib/shared/trip-cluster.ts';
	// Types only — mapkit (MapLibre GL + vector styles) is imported dynamically on mount.
	import type { MapInstance } from '#lib/client/map/mapkit.ts';
	import Icon from './Icon.svelte';

	type MapKit = typeof import('#lib/client/map/mapkit.ts');

	interface Props {
		images: TripImage[];
		/** A pin holding a single photo was tapped. */
		onselect: (image: TripImage) => void;
		/** A grouped pin (2+ photos at the same spot) was tapped. */
		oncluster: (images: TripImage[]) => void;
	}

	let { images, onselect, oncluster }: Props = $props();

	let container = $state<HTMLDivElement | undefined>(undefined);
	let ready = $state(false);
	let loadError = $state(false);

	let kit: MapKit | null = null;
	let map: MapInstance | null = null;
	let markers: Array<{ remove(): void }> = [];
	let stopTheme: (() => void) | null = null;
	let lastFitKey = '';

	let located = $derived(images.filter((image) => image.location !== null));
	/** Photos taken within ~40 m of each other share one pin (newest photo = the pin's thumb). */
	let clusters = $derived(
		clusterTripImages(
			located.map((image) => ({
				image,
				lat: image.location?.lat ?? 0,
				lon: image.location?.lon ?? 0
			}))
		)
	);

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
				stopTheme = mod.watchColorScheme((dark) => instance.setStyle(mod.mapStyle(dark)));
				ready = true;
				requestAnimationFrame(() => {
					if (!disposed) render();
				});
			} catch (err) {
				console.error('trip map failed to load', err);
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

	$effect(() => {
		void images;
		if (ready) render();
	});

	function render(): void {
		if (!map || !kit) return;
		for (const marker of markers) marker.remove();
		markers = [];

		for (const cluster of clusters) {
			const members = cluster.items.map((item) => item.image);
			let element: HTMLDivElement;
			if (members.length === 1) {
				const only = members[0];
				element = kit.createPhotoPin({ seq: 0, thumbUrl: only.media.thumbUrl, title: 'Photo' }, false);
				element.addEventListener('click', (event) => {
					event.stopPropagation();
					onselect(only);
				});
			} else {
				// The cluster's centre is the anchor; the newest photo (by when it was taken) is the cover.
				const timeOf = (image: TripImage) => {
					const ms = Date.parse(image.takenAt ?? image.createdAt);
					return Number.isFinite(ms) ? ms : 0;
				};
				const newest = members.reduce((best, image) => (timeOf(image) >= timeOf(best) ? image : best), members[0]);
				element = kit.createTripClusterPin({
					count: members.length,
					thumbUrl: newest.media.thumbUrl,
					title: `${members.length} photos here`
				});
				element.addEventListener('click', (event) => {
					event.stopPropagation();
					oncluster(members);
				});
			}
			const marker = new kit.Marker({ element, anchor: 'bottom' })
				.setLngLat([cluster.lon, cluster.lat])
				.addTo(map);
			markers.push(marker);
		}

		const fitKey = located.map((image) => image.id).join(',');
		if (located.length > 0 && fitKey !== lastFitKey) {
			lastFitKey = fitKey;
			fitAll();
		}
	}

	/** Fit the view to every located photo (~15 % padding each side, room for pin heads on top). */
	export function fitAll(): void {
		if (!map || !kit) return;
		const pts: Array<[number, number]> = [];
		for (const cluster of clusters) pts.push([cluster.lon, cluster.lat]);
		if (pts.length === 0) {
			kit.centerMap(map, [10, 20], 2, false);
			return;
		}
		kit.fitMapPadded(map, pts, {
			maxZoom: 13,
			singleZoom: 13,
			topHeadroom: kit.TRIP_PIN_HEIGHT,
			animate: false
		});
	}
</script>

<div
	class="relative isolate h-full w-full overflow-hidden rounded-[22px] border-2 border-[var(--pop-border)] shadow-[4px_4px_0_0_var(--pop-shadow)]"
	style="background: var(--sunken);"
>
	<div
		bind:this={container}
		class="map-box h-full w-full"
		role="application"
		aria-label="Map of where this trip's photos were taken"
	></div>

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

	{#if ready}
		<button
			type="button"
			class="icon-btn card-pop-sm absolute right-3 top-3 z-[900] !h-11 !w-11"
			aria-label="Fit all photos on the map"
			onclick={fitAll}
		>
			<Icon name="map-pin" size={20} />
		</button>
	{/if}
</div>

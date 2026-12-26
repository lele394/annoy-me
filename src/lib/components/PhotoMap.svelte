<script lang="ts">
	import { onMount } from 'svelte';
	import type { Message } from '#lib/shared/types.ts';
	// Types only — mapkit (MapLibre GL + vector styles) is imported dynamically on mount.
	import type { MapInstance } from '#lib/client/map/mapkit.ts';
	import Icon from './Icon.svelte';

	type MapKit = typeof import('#lib/client/map/mapkit.ts');

	interface Props {
		photos: Message[];
		selectedSeq?: number | null;
		onselect: (photo: Message) => void;
	}

	let { photos, selectedSeq = null, onselect }: Props = $props();

	let container = $state<HTMLDivElement | undefined>(undefined);
	let ready = $state(false);
	let loadError = $state(false);

	let kit: MapKit | null = null;
	let map: MapInstance | null = null;
	let markers: Array<{ remove(): void }> = [];
	let stopTheme: (() => void) | null = null;
	let lastFitKey = '';

	let located = $derived(photos.filter((photo) => photo.location !== null));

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
				console.error('photo map failed to load', err);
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
		void photos;
		void selectedSeq;
		if (ready) render();
	});

	function render(): void {
		if (!map || !kit) return;
		for (const marker of markers) marker.remove();
		markers = [];

		for (const photo of located) {
			const loc = photo.location;
			if (!loc) continue;
			const title = photo.body?.trim() ? photo.body.trim().slice(0, 60) : 'Picture';
			const element = kit.createPhotoPin(
				{ seq: photo.seq, thumbUrl: photo.media?.thumbUrl ?? null, title },
				photo.seq === selectedSeq
			);
			element.addEventListener('click', (event) => {
				event.stopPropagation();
				onselect(photo);
			});
			const marker = new kit.Marker({ element, anchor: 'bottom' })
				.setLngLat([loc.lon, loc.lat])
				.addTo(map);
			markers.push(marker);
		}

		const fitKey = located.map((photo) => photo.seq).join(',');
		if (located.length > 0 && fitKey !== lastFitKey) {
			lastFitKey = fitKey;
			fitAll();
		}
	}

	/** Fit the view to every located picture (~15 % padding each side, room for pin heads on top). */
	export function fitAll(): void {
		if (!map || !kit) return;
		const pts: Array<[number, number]> = [];
		for (const photo of located) {
			if (photo.location) pts.push([photo.location.lon, photo.location.lat]);
		}
		if (pts.length === 0) {
			kit.centerMap(map, [10, 20], 2, false);
			return;
		}
		kit.fitMapPadded(map, pts, {
			maxZoom: 14,
			singleZoom: 14,
			topHeadroom: kit.PHOTO_PIN_HEIGHT,
			animate: false
		});
	}
</script>

<div
	class="relative isolate h-full w-full overflow-hidden rounded-[22px] border-2 border-[var(--pop-border)] shadow-[4px_4px_0_0_var(--pop-shadow)]"
	style="background: var(--sunken);"
>
	<div bind:this={container} class="map-box h-full w-full" role="application" aria-label="Map of where pictures were taken"></div>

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
			aria-label="Fit all pictures on the map"
			onclick={fitAll}
		>
			<Icon name="map-pin" size={20} />
		</button>
	{/if}
</div>

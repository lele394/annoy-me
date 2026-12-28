<script lang="ts">
	import { untrack } from 'svelte';
	import {
		complementaryInk,
		contrastInk,
		hexToHls,
		hlsToHex,
		hlsToRgb
	} from '#lib/shared/hls.ts';
	import Icon from './Icon.svelte';

	interface Props {
		/** Starting colour (#rgb / #rrggbb); live changes go out through `oninput`. */
		value: string;
		disabled?: boolean;
		/** Fires on every wheel/slider change with the opaque lowercase hex (#rrggbb). */
		oninput?: (hex: string) => void;
	}

	let { value, disabled = false, oninput }: Props = $props();

	const uid = $props.id();
	const SIZE = 320; // backing pixels of the square HLS wheel canvas (the disc fills it)

	// Capture the starting colour once; later prop changes are adopted by the effect below.
	const start = untrack(() => hexToHls(value)) ?? { h: 0, s: 0, l: 50 };
	let h = $state(start.h);
	let s = $state(start.s);
	let l = $state(start.l);

	let wheelEl = $state<HTMLCanvasElement | undefined>(undefined);
	let dragging = false;
	let dragPointer: number | null = null;
	/** Last hex we emitted, so the parent echoing it back doesn't reset our HLS state. */
	let emitted = untrack(() => value.toLowerCase());

	let selectedHex = $derived(hlsToHex(h, s, l));
	let previewInk = $derived(contrastInk(selectedHex));
	/** The drop on the preview uses the 180° hue-shifted (complementary) colour of the pick. */
	let previewDropInk = $derived(complementaryInk(selectedHex));
	/** Luminance track: exact HLS colours from L=0 (black) to L=100 (white) at this hue/sat. */
	let luminanceTrack = $derived.by(() => {
		const stops: string[] = [];
		for (let step = 0; step <= 10; step += 1) stops.push(`${hlsToHex(h, s, step * 10)} ${step * 10}%`);
		return `linear-gradient(to right, ${stops.join(', ')})`;
	});
	/** Wheel marker in % of the wheel box; saturation 100% sits just inside the rim. */
	let markerLeft = $derived(50 + Math.cos((h * Math.PI) / 180) * (s / 100) * 48);
	let markerTop = $derived(50 + Math.sin((h * Math.PI) / 180) * (s / 100) * 48);

	// Adopt a colour handed in by the parent when it isn't simply our own last emission (e.g. the
	// sheet reopened with a different starting colour). Keeping h/s/l locally preserves the hue
	// while the marker sits at the grey centre.
	$effect(() => {
		const incoming = value.toLowerCase();
		if (incoming === emitted) return;
		const parsed = hexToHls(incoming);
		if (!parsed) return;
		h = parsed.h;
		s = parsed.s;
		l = parsed.l;
		emitted = incoming;
	});

	/** Paint the disc: hue = angle around the circle (0° right = red, clockwise), saturation = radius. */
	function renderWheel(): void {
		const canvas = wheelEl;
		if (!canvas) return;
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		const image = ctx.createImageData(SIZE, SIZE);
		const data = image.data;
		const centre = SIZE / 2;
		const radius = centre - 0.5;
		for (let y = 0; y < SIZE; y += 1) {
			const dy = y + 0.5 - centre;
			for (let x = 0; x < SIZE; x += 1) {
				const dx = x + 0.5 - centre;
				const distance = Math.hypot(dx, dy);
				const index = (y * SIZE + x) * 4;
				if (distance > radius) {
					data[index + 3] = 0;
					continue;
				}
				const hue = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
				const sat = Math.min(1, distance / radius) * 100;
				const rgb = hlsToRgb(hue, sat, l);
				data[index] = rgb.r;
				data[index + 1] = rgb.g;
				data[index + 2] = rgb.b;
				data[index + 3] = 255;
			}
		}
		ctx.putImageData(image, 0, 0);
	}

	// Only the luminance changes the wheel bitmap (hue/saturation just move the marker).
	$effect(() => {
		void l;
		void wheelEl;
		renderWheel();
	});

	function adopt(nextH: number, nextS: number): void {
		h = ((nextH % 360) + 360) % 360;
		s = Math.max(0, Math.min(100, nextS));
		const hex = hlsToHex(h, s, l);
		emitted = hex;
		oninput?.(hex);
	}

	function setFromPointer(event: PointerEvent): void {
		const canvas = wheelEl;
		if (!canvas) return;
		const rect = canvas.getBoundingClientRect();
		const radius = rect.width / 2;
		if (radius <= 0) return;
		const dx = event.clientX - (rect.left + radius);
		const dy = event.clientY - (rect.top + radius);
		adopt((Math.atan2(dy, dx) * 180) / Math.PI, Math.min(1, Math.hypot(dx, dy) / radius) * 100);
	}

	function onWheelDown(event: PointerEvent): void {
		if (disabled) return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		event.preventDefault();
		try {
			wheelEl?.setPointerCapture(event.pointerId);
		} catch {
			// pointer capture is best effort
		}
		dragPointer = event.pointerId;
		dragging = true;
		setFromPointer(event);
	}

	function onWheelMove(event: PointerEvent): void {
		if (!dragging || event.pointerId !== dragPointer) return;
		event.preventDefault();
		setFromPointer(event);
	}

	function endWheelDrag(event: PointerEvent): void {
		if (!dragging || event.pointerId !== dragPointer) return;
		dragging = false;
		dragPointer = null;
		try {
			wheelEl?.releasePointerCapture(event.pointerId);
		} catch {
			// ignore
		}
	}

	function onWheelKeydown(event: KeyboardEvent): void {
		if (disabled) return;
		if (event.key === 'ArrowLeft') adopt(h - 4, s);
		else if (event.key === 'ArrowRight') adopt(h + 4, s);
		else if (event.key === 'ArrowUp') adopt(h, s + 5);
		else if (event.key === 'ArrowDown') adopt(h, s - 5);
		else return;
		event.preventDefault();
	}

	function onLuminanceInput(event: Event): void {
		if (disabled) return;
		const next = Number((event.currentTarget as HTMLInputElement).value);
		if (!Number.isFinite(next)) return;
		l = Math.max(0, Math.min(100, next));
		const hex = hlsToHex(h, s, l);
		emitted = hex;
		oninput?.(hex);
	}
</script>

<!--
	Reusable custom colour picker in the app's "Sticker & Ink" style: an HLS circle (angle = hue,
	radius = saturation) redrawn on a canvas at the current luminance, a luminance slider, and a
	sticker preview of the selected colour with its hex code. Hosts wrap it in a Sheet and decide
	when to commit/apply the live `oninput` hex (Draw: "Use colour"; Settings: "Save color").
-->
<div class="flex flex-col gap-3" data-color-picker>
	<div
		class="relative mx-auto aspect-square w-full max-w-[272px] rounded-full border-2 border-[var(--pop-border)] shadow-[3px_3px_0_0_var(--pop-shadow)]"
	>
		<canvas
			bind:this={wheelEl}
			width={SIZE}
			height={SIZE}
			class="block h-full w-full touch-none select-none rounded-full"
			aria-label="Hue and saturation circle. Drag, or use the arrow keys, to choose the colour."
			title="Hue & saturation"
			tabindex={disabled ? -1 : 0}
			onpointerdown={onWheelDown}
			onpointermove={onWheelMove}
			onpointerup={endWheelDrag}
			onpointercancel={endWheelDrag}
			onkeydown={onWheelKeydown}
		></canvas>
		<span
			class="pointer-events-none absolute h-[22px] w-[22px] -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white shadow-[0_0_0_2px_var(--pop-border),2px_2px_0_0_var(--pop-shadow)]"
			style="left: {markerLeft}%; top: {markerTop}%; background: {selectedHex};"
			aria-hidden="true"
			data-color-wheel-marker
		></span>
	</div>

	<div>
		<div class="flex items-baseline justify-between gap-2">
			<label class="field-label !mb-0" for="hls-luminance-{uid}">Luminance</label>
			<span class="font-mono text-xs tabular-nums text-[var(--ink-soft)]" data-color-luminance-value>
				{Math.round(l)}%
			</span>
		</div>
		<input
			id="hls-luminance-{uid}"
			class="hls-slider mt-1.5"
			type="range"
			min="0"
			max="100"
			step="1"
			value={Math.round(l)}
			style="--hls-track: {luminanceTrack}; --hls-thumb: {selectedHex};"
			aria-label="Luminance"
			{disabled}
			oninput={onLuminanceInput}
		/>
	</div>

	<div
		class="card-pop-sm flex items-center gap-3 p-3 transition-colors"
		style="background: {selectedHex}; color: {previewInk};"
		data-color-preview
	>
		<span
			class="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-2 border-current"
			style="color: {previewDropInk};"
			aria-hidden="true"
			data-color-drop
		>
			<Icon name="droplet" size={20} />
		</span>
		<div class="min-w-0 flex-1">
			<p class="font-display text-[11px] font-semibold uppercase tracking-[0.08em] opacity-80">
				Selected color
			</p>
			<p class="font-mono text-[17px] font-semibold leading-tight tracking-wide" data-color-hex>
				{selectedHex.toUpperCase()}
			</p>
		</div>
	</div>
</div>

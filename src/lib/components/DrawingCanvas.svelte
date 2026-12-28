<script lang="ts">
	import { onMount } from 'svelte';
	import {
		FILL_TOLERANCE,
		floodFill,
		hexToRgba,
		normalizeHexColor,
		rgbaToHex,
		type Rgba
	} from '#lib/shared/flood-fill.ts';
	import { complementaryInk, contrastInk } from '#lib/shared/hls.ts';
	import ColorPicker from './ColorPicker.svelte';
	import Icon from './Icon.svelte';
	import Sheet from './Sheet.svelte';

	type Tool = 'pen' | 'eraser' | 'fill' | 'picker';
	type Background = 'light' | 'dark';

	interface Props {
		/** Canvas background; bindable so the page header can show the Paper / Night toggle. */
		bg?: Background;
		/** True while a send is in flight: blocks drawing and tool changes. */
		disabled?: boolean;
		onchange?: (hasInk: boolean) => void;
	}

	let { bg = $bindable<Background>('light'), disabled = false, onchange }: Props = $props();

	// Seven presets (Ink, Coral, Butter, Mint, Sky, Grape, White) + the custom colour well:
	// together they fill one phone row, so the colour well stays in frame beside the presets.
	// Picked/recent custom colours scroll in after it.
	const COLORS = [
		{ name: 'Ink', value: '#1f1b2d' },
		{ name: 'Coral', value: '#ff6b5c' },
		{ name: 'Butter', value: '#ffd447' },
		{ name: 'Mint', value: '#5bd69b' },
		{ name: 'Sky', value: '#6b9bff' },
		{ name: 'Grape', value: '#a77bff' },
		{ name: 'White', value: '#ffffff' }
	];
	const TOOLS: ReadonlyArray<{ id: Tool; label: string; hint: string; icon: string }> = [
		{ id: 'pen', label: 'Pen', hint: 'Draw with a brush', icon: 'pencil' },
		{ id: 'fill', label: 'Fill', hint: 'Fill a closed area with the current colour', icon: 'fill' },
		{ id: 'eraser', label: 'Eraser', hint: 'Drag to erase', icon: 'eraser' },
		{
			id: 'picker',
			label: 'Pick',
			hint: 'Pick a colour from the canvas (release to use it)',
			icon: 'eyedropper'
		}
	];
	const BACKGROUNDS: Record<Background, string> = { light: '#ffffff', dark: '#17141f' };
	const INK = '#1f1b2d';
	const WHITE = '#ffffff';
	const LOGICAL = 1000; // internal drawing resolution
	const BRUSH = 18; // stroke width in logical units
	const RECENT_KEY = 'am.draw.customColors';
	const RECENT_MAX = 10; // custom colour history is capped at 10 (newest first)
	const FRAME_MAX = 520;
	const FRAME_MIN = 48;
	/** Colour-picker loupe: 68 px circle floating above the pointer. */
	const PICK_RADIUS = 34;
	const PICK_GAP = 26; // distance between the pointer and the bottom of the loupe

	type Point = { x: number; y: number };
	type Action =
		| { kind: 'stroke'; tool: 'pen' | 'eraser'; color: string; points: Point[] }
		| { kind: 'fill'; color: string; x: number; y: number };

	let tool = $state<Tool>('pen');
	let color = $state(INK);
	let actions = $state<Action[]>([]);
	let canvasEl = $state<HTMLCanvasElement | undefined>(undefined);
	let stageEl = $state<HTMLDivElement | undefined>(undefined);
	/** Side of the square canvas frame in CSS px (largest square that fits the stage). */
	let frameSize = $state(280);
	/** Recently used custom colours (newest first), kept on this device. */
	let recentColors = $state<string[]>([]);
	/** Custom-colour picker sheet (HLS circle + luminance slider), opened from the custom swatch. */
	let customOpen = $state(false);
	let pickerValue = $state('#1f1b2d');

	let active = false;
	let activePointer: number | null = null;
	let current: Extract<Action, { kind: 'stroke' }> | null = null;

	// ---- colour picker (eyedropper): press to preview, release to commit
	let picking = false;
	let pickPointer: number | null = null;
	/** Live sample while pressed: the colour under the cursor + where the loupe floats (client px). */
	let pickPreview = $state<{
		color: string;
		x: number;
		y: number;
		pointerX: number;
		pointerY: number;
	} | null>(null);

	let hasInk = $derived(actions.length > 0);
	let isCustomColor = $derived(!COLORS.some((swatch) => swatch.value === color));
	let customSelected = $derived(isCustomColor && tool !== 'eraser');
	let toolLabel = $derived(
		tool === 'eraser'
			? 'Eraser'
			: tool === 'fill'
				? `Fill · ${color.toUpperCase()}`
				: tool === 'picker'
					? `Pick · ${color.toUpperCase()}`
					: `Brush · ${color.toUpperCase()}`
	);
	let canvasCursor = $derived(tool === 'fill' ? 'cell' : 'crosshair');
	let emptyHint = $derived(
		tool === 'fill'
			? 'Tap a closed area to fill it'
			: tool === 'picker'
				? 'Press the canvas to pick a colour'
				: 'Finger, mouse or stylus'
	);

	onMount(() => {
		try {
			const saved = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
			if (Array.isArray(saved)) {
				recentColors = saved
					.map((value) => (typeof value === 'string' ? normalizeHexColor(value) : null))
					.filter((value): value is string => value !== null)
					.slice(0, RECENT_MAX);
			}
		} catch {
			// recents are a nice-to-have
		}
		renderAll();
	});

	// Keep the square frame as large as the stage allows: first on mount, then whenever the stage
	// resizes (window resize, mobile keyboard opening over the caption field, orientation change).
	$effect(() => {
		const el = stageEl;
		if (!el) return;
		const measure = (): void => {
			const rect = el.getBoundingClientRect();
			if (rect.width < 1 || rect.height < 1) return;
			frameSize = Math.max(FRAME_MIN, Math.floor(Math.min(rect.width, rect.height, FRAME_MAX)));
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		window.addEventListener('resize', measure);
		return () => {
			observer.disconnect();
			window.removeEventListener('resize', measure);
		};
	});

	$effect(() => {
		// Repaint whenever the committed actions or the background change.
		void actions;
		void bg;
		renderAll();
	});

	function ctxOf(): CanvasRenderingContext2D | null {
		return canvasEl?.getContext('2d', { willReadFrequently: true }) ?? null;
	}

	function paintStroke(ctx: CanvasRenderingContext2D, action: Extract<Action, { kind: 'stroke' }>): void {
		const paint = action.tool === 'eraser' ? BACKGROUNDS[bg] : action.color;
		ctx.strokeStyle = paint;
		ctx.fillStyle = paint;
		ctx.lineWidth = BRUSH;
		ctx.lineCap = 'round';
		ctx.lineJoin = 'round';
		const pts = action.points;
		if (pts.length === 0) return;
		if (pts.length === 1) {
			ctx.beginPath();
			ctx.arc(pts[0].x, pts[0].y, BRUSH / 2, 0, Math.PI * 2);
			ctx.fill();
			return;
		}
		ctx.beginPath();
		ctx.moveTo(pts[0].x, pts[0].y);
		for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
		ctx.stroke();
	}

	/** Paint one fill action onto a LOGICAL×LOGICAL context; returns the number of pixels changed. */
	function paintFill(ctx: CanvasRenderingContext2D, action: Extract<Action, { kind: 'fill' }>): number {
		const fill: Rgba | null = hexToRgba(action.color);
		if (!fill) return 0;
		const x = Math.min(LOGICAL - 1, Math.max(0, Math.floor(action.x)));
		const y = Math.min(LOGICAL - 1, Math.max(0, Math.floor(action.y)));
		const image = ctx.getImageData(0, 0, LOGICAL, LOGICAL);
		const changed = floodFill(image.data, LOGICAL, LOGICAL, x, y, fill, FILL_TOLERANCE);
		if (changed > 0) ctx.putImageData(image, 0, 0);
		return changed;
	}

	function paintAction(ctx: CanvasRenderingContext2D, action: Action): void {
		if (action.kind === 'stroke') paintStroke(ctx, action);
		else paintFill(ctx, action);
	}

	function renderAll(): void {
		const ctx = ctxOf();
		if (!ctx) return;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.fillStyle = BACKGROUNDS[bg];
		ctx.fillRect(0, 0, LOGICAL, LOGICAL);
		for (const action of actions) paintAction(ctx, action);
	}

	function position(event: { clientX: number; clientY: number }): Point {
		const rect = canvasEl!.getBoundingClientRect();
		const scale = LOGICAL / rect.width;
		return {
			x: Math.min(LOGICAL, Math.max(0, (event.clientX - rect.left) * scale)),
			y: Math.min(LOGICAL, Math.max(0, (event.clientY - rect.top) * scale))
		};
	}

	function applyFill(point: Point): void {
		if (disabled) return;
		const ctx = ctxOf();
		const fill = hexToRgba(color);
		if (!ctx || !fill) return;
		const image = ctx.getImageData(0, 0, LOGICAL, LOGICAL);
		const x = Math.min(LOGICAL - 1, Math.max(0, Math.floor(point.x)));
		const y = Math.min(LOGICAL - 1, Math.max(0, Math.floor(point.y)));
		const changed = floodFill(image.data, LOGICAL, LOGICAL, x, y, fill, FILL_TOLERANCE);
		if (changed === 0) return;
		ctx.putImageData(image, 0, 0);
		actions = [...actions, { kind: 'fill', color, x, y }];
		onchange?.(true);
	}

	/** Hex colour of the canvas pixel under a pointer (current background + strokes + fills). */
	function sampleAt(event: { clientX: number; clientY: number }): string {
		const ctx = ctxOf();
		if (!ctx) return color;
		const point = position(event);
		const x = Math.min(LOGICAL - 1, Math.max(0, Math.floor(point.x)));
		const y = Math.min(LOGICAL - 1, Math.max(0, Math.floor(point.y)));
		const pixel = ctx.getImageData(x, y, 1, 1).data;
		return rgbaToHex({ r: pixel[0], g: pixel[1], b: pixel[2], a: 255 });
	}

	/**
	 * Update the floating loupe while the picker pointer is down. The loupe is a big colour circle
	 * floating PICK_GAP px above the cursor (clamped inside the viewport); a small dot marks the
	 * exact sample point. Nothing is committed here — the colour is only applied on release.
	 */
	function updatePickPreview(event: { clientX: number; clientY: number }): void {
		const sampled = sampleAt(event);
		// Keep the whole loupe in the viewport with a small inset; near the top it may sit almost
		// against the edge so it still floats above the pointer.
		const margin = PICK_RADIUS + 4;
		const viewportW = typeof window !== 'undefined' ? window.innerWidth : 400;
		const x = Math.min(Math.max(event.clientX, margin), Math.max(margin, viewportW - margin));
		const y = Math.max(margin, event.clientY - PICK_RADIUS - PICK_GAP);
		pickPreview = { color: sampled, x, y, pointerX: event.clientX, pointerY: event.clientY };
	}

	function startPick(event: PointerEvent): void {
		event.preventDefault();
		try {
			canvasEl?.setPointerCapture(event.pointerId);
		} catch {
			// pointer capture is best effort
		}
		pickPointer = event.pointerId;
		picking = true;
		updatePickPreview(event);
	}

	/** Lift / declick: validate the pixel under the release point, commit it as the custom colour. */
	function finishPick(event: PointerEvent): void {
		if (!picking || event.pointerId !== pickPointer) return;
		event.preventDefault();
		const picked = sampleAt(event);
		try {
			canvasEl?.releasePointerCapture(event.pointerId);
		} catch {
			// ignore
		}
		picking = false;
		pickPointer = null;
		pickPreview = null;
		chooseColor(picked);
		rememberCustom(picked);
	}

	/** Pointer cancelled (system gesture / call): drop the preview without assigning a colour. */
	function cancelPick(event: PointerEvent): void {
		if (!picking || event.pointerId !== pickPointer) return;
		try {
			canvasEl?.releasePointerCapture(event.pointerId);
		} catch {
			// ignore
		}
		picking = false;
		pickPointer = null;
		pickPreview = null;
	}

	function startStroke(event: PointerEvent): void {
		if (disabled || active || picking) return; // one stroke/pick at a time: a second finger is ignored
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		event.preventDefault();
		if (tool === 'picker') {
			startPick(event);
			return;
		}
		if (tool === 'fill') {
			applyFill(position(event));
			return;
		}
		const ctx = ctxOf();
		if (!ctx || !canvasEl) return;
		try {
			canvasEl.setPointerCapture(event.pointerId);
		} catch {
			// pointer capture is best effort
		}
		activePointer = event.pointerId;
		const point = position(event);
		current = {
			kind: 'stroke',
			tool,
			color: tool === 'eraser' ? BACKGROUNDS[bg] : color,
			points: [point]
		};
		active = true;
		// dot for a tap
		ctx.fillStyle = current.color;
		ctx.beginPath();
		ctx.arc(point.x, point.y, BRUSH / 2, 0, Math.PI * 2);
		ctx.fill();
	}

	function moveStroke(event: PointerEvent): void {
		if (picking) {
			if (event.pointerId !== pickPointer) return;
			event.preventDefault();
			updatePickPreview(event);
			return;
		}
		if (!active || !current || event.pointerId !== activePointer) return;
		event.preventDefault();
		const ctx = ctxOf();
		if (!ctx) return;
		// Coalesced events carry the sub-frame samples phones report while the finger moves fast.
		const samples =
			typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [];
		const points = samples.length > 0 ? samples : [event];
		for (const sample of points) {
			const point = position(sample);
			const last = current.points[current.points.length - 1];
			if (Math.hypot(point.x - last.x, point.y - last.y) < 1.5) continue;
			current.points.push(point);
			ctx.strokeStyle = current.color;
			ctx.lineWidth = BRUSH;
			ctx.lineCap = 'round';
			ctx.lineJoin = 'round';
			ctx.beginPath();
			ctx.moveTo(last.x, last.y);
			ctx.lineTo(point.x, point.y);
			ctx.stroke();
		}
	}

	function endStroke(event: PointerEvent): void {
		if (picking) {
			finishPick(event);
			return;
		}
		if (!active || !current) return;
		if (event.pointerId !== activePointer) return;
		active = false;
		activePointer = null;
		const finished = current;
		current = null;
		try {
			canvasEl?.releasePointerCapture(event.pointerId);
		} catch {
			// ignore
		}
		actions = [...actions, finished];
		onchange?.(true);
	}

	/** pointercancel: a cancelled pick is discarded; a cancelled stroke keeps what was drawn. */
	function cancelPointer(event: PointerEvent): void {
		if (picking) {
			cancelPick(event);
			return;
		}
		endStroke(event);
	}

	function undo(): void {
		if (actions.length === 0) return;
		actions = actions.slice(0, -1);
		onchange?.(actions.length > 0);
	}

	/** Clear the canvas (also callable by the parent after a successful send / Send another). */
	export function clear(): void {
		if (actions.length === 0) {
			renderAll();
			return;
		}
		actions = [];
		onchange?.(false);
	}

	/** Render the drawing (background + strokes + fills) to a PNG blob at `size`×`size`. */
	export async function exportPng(size = 1024): Promise<Blob | null> {
		const out = document.createElement('canvas');
		out.width = size;
		out.height = size;
		const outCtx = out.getContext('2d');
		if (!outCtx) return null;
		// Fills are computed at the logical resolution, then the whole drawing is scaled up once.
		const work = document.createElement('canvas');
		work.width = LOGICAL;
		work.height = LOGICAL;
		const workCtx = work.getContext('2d', { willReadFrequently: true });
		if (!workCtx) return null;
		workCtx.fillStyle = BACKGROUNDS[bg];
		workCtx.fillRect(0, 0, LOGICAL, LOGICAL);
		for (const action of actions) paintAction(workCtx, action);
		outCtx.imageSmoothingEnabled = true;
		outCtx.imageSmoothingQuality = 'high';
		outCtx.drawImage(work, 0, 0, size, size);
		return new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
	}

	function rememberCustom(value: string): void {
		recentColors = [value, ...recentColors.filter((item) => item !== value)].slice(0, RECENT_MAX);
		try {
			localStorage.setItem(RECENT_KEY, JSON.stringify(recentColors));
		} catch {
			// storage is best-effort
		}
	}

	/** Pick a colour: choosing one while erasing switches back to the pen; the fill tool stays. */
	function chooseColor(value: string): void {
		const normalized = normalizeHexColor(value) ?? value.toLowerCase();
		color = normalized;
		if (tool === 'eraser') tool = 'pen';
	}

	function choosePreset(value: string): void {
		chooseColor(value);
	}

	function openCustomPicker(): void {
		if (disabled) return;
		// Start from the active custom colour; if a preset is active, start from the latest custom
		// colour (or a bright default) so the wheel opens vivid instead of near-black on Ink.
		pickerValue = isCustomColor ? color : (recentColors[0] ?? '#a77bff');
		customOpen = true;
	}

	function closeCustomPicker(): void {
		customOpen = false;
	}

	/** Sheet primary action: make the picked colour the brush/custom colour and remember it. */
	function applyCustomPicker(): void {
		chooseColor(pickerValue);
		rememberCustom(pickerValue);
		customOpen = false;
	}

	function pickRecent(value: string): void {
		chooseColor(value);
		rememberCustom(value);
	}
</script>

<!--
	The drawing studio surface: a square canvas that always fills the available stage and a compact
	two-row tray (colours, tools, undo/clear) sized for thumbs. The page owns the header, caption
	and Send row; see routes/(app)/send/draw/+page.svelte.
-->
<div class="flex min-h-0 min-w-0 flex-1 flex-col gap-2" data-no-section-swipe>
	<div
		bind:this={stageEl}
		class="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden"
	>
		<div
			class="relative shrink-0 overflow-hidden rounded-[22px] border-2 border-[var(--pop-border)] shadow-[3px_3px_0_0_var(--pop-shadow)]"
			style="width: {frameSize}px; height: {frameSize}px; background: {BACKGROUNDS[bg]};"
			data-draw-frame
		>
			<canvas
				bind:this={canvasEl}
				width={LOGICAL}
				height={LOGICAL}
				class="block h-full w-full touch-none select-none"
				style="cursor: {canvasCursor};"
				aria-label={tool === 'fill'
					? 'Drawing canvas. Fill tool: tap a closed area to fill it with the current colour.'
					: tool === 'eraser'
						? 'Drawing canvas. Eraser tool: drag to erase.'
						: tool === 'picker'
							? 'Drawing canvas. Colour picker tool: press to preview the colour under the cursor, release to use it.'
							: 'Drawing canvas. Draw with your finger, mouse or stylus.'}
				onpointerdown={startStroke}
				onpointermove={moveStroke}
				onpointerup={endStroke}
				onpointercancel={cancelPointer}
			>
				Your browser doesn't support the drawing canvas.
			</canvas>
			{#if !hasInk}
				<!-- Fixed colours: the canvas is the same white/night in both app themes. -->
				<div
					class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 px-6 text-center"
				>
					<span
						class="font-display text-[18px] font-semibold {bg === 'dark' ? 'text-white' : 'text-[#1F1B2D]'}"
					>
						Draw something
					</span>
					<span class="text-xs {bg === 'dark' ? 'text-white/70' : 'text-[#6a6478]'}">
						{emptyHint}
					</span>
				</div>
			{/if}
		</div>
	</div>

	<span class="sr-only" aria-live="polite">{toolLabel}</span>

	<div class="draw-tray flex shrink-0 flex-col gap-2" data-no-section-swipe>
		<!-- palette: horizontally scrollable so every swatch keeps a 40 px touch target -->
		<div class="draw-palette -mx-1 flex items-center gap-1.5 px-1 py-0.5" role="group" aria-label="Brush colour">
			{#each COLORS as swatch (swatch.value)}
				{const selected = $derived(tool !== 'eraser' && color === swatch.value)}
				<button
					type="button"
					class="draw-swatch flex shrink-0 items-center justify-center rounded-full border-2 border-[var(--pop-border)] transition-transform active:scale-95 disabled:opacity-50"
					style="background: {swatch.value}; color: {contrastInk(swatch.value)};"
					aria-label="{swatch.name} brush"
					aria-pressed={selected}
					disabled={disabled}
					onclick={() => choosePreset(swatch.value)}
				>
					{#if selected}<Icon name="check" size={16} stroke={3} />{/if}
				</button>
			{/each}

			<!-- Custom colour: opens the HLS picker sheet. The drop stays on the swatch even when a
			     custom colour is active — coloured 180° around the hue wheel from the fill so it
			     stays readable (with an ink/white fallback for greys). -->
			<button
				type="button"
				class="draw-swatch relative flex shrink-0 items-center justify-center rounded-full border-2 border-[var(--pop-border)] transition-transform active:scale-95 disabled:opacity-50"
				style="background: {customSelected
					? color
					: 'var(--card)'}; color: {customSelected ? complementaryInk(color) : 'var(--ink-soft)'};"
				aria-label="Custom colour"
				title="Custom colour"
				aria-haspopup="dialog"
				aria-expanded={customOpen}
				disabled={disabled}
				onclick={openCustomPicker}
			>
				<Icon name="droplet" size={17} />
			</button>

			{#if recentColors.length > 0}
				<span class="h-6 w-px shrink-0 bg-[var(--hairline)]" aria-hidden="true"></span>
			{/if}

			{#each recentColors as recent (recent)}
				{const selected = $derived(tool !== 'eraser' && color === recent)}
				<button
					type="button"
					class="draw-swatch flex shrink-0 items-center justify-center rounded-full border-2 border-[var(--pop-border)] transition-transform active:scale-95 disabled:opacity-50"
					style="background: {recent}; color: {contrastInk(recent)};"
					aria-label="Recent colour {recent.toUpperCase()}"
					title="Recent colour {recent.toUpperCase()}"
					aria-pressed={selected}
					disabled={disabled}
					onclick={() => pickRecent(recent)}
				>
					{#if selected}<Icon name="check" size={16} stroke={3} />{/if}
				</button>
			{/each}
		</div>

		<!-- tools + undo/clear -->
		<div class="flex items-center gap-1.5" role="group" aria-label="Drawing tools">
			<div class="flex min-w-0 flex-1 items-center gap-1 rounded-[16px] border-2 border-[var(--hairline)] bg-[var(--sunken)] p-1">
				{#each TOOLS as item (item.id)}
					{const activeTool = $derived(tool === item.id)}
					<button
						type="button"
						class="inline-flex min-h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[11px] border-2 px-1 font-display text-[13px] font-semibold leading-none transition-transform active:scale-95 disabled:opacity-50 {activeTool
							? 'border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
							: 'border-transparent text-[var(--ink-soft)]'}"
						aria-label={item.label}
						title={item.hint}
						aria-pressed={activeTool}
						disabled={disabled}
						onclick={() => (tool = item.id)}
					>
						<Icon name={item.icon} size={16} />
						<!-- Four tools: labels only where there is room (iPad/desktop); phones use icons. -->
						<span class="draw-tool-label">{item.label}</span>
					</button>
				{/each}
			</div>
			<button
				type="button"
				class="icon-btn card-pop-sm !h-11 !w-11 shrink-0 disabled:cursor-not-allowed disabled:opacity-40"
				aria-label="Undo last stroke"
				title="Undo"
				disabled={!hasInk || disabled}
				onclick={undo}
			>
				<Icon name="refresh" size={17} />
			</button>
			<button
				type="button"
				class="icon-btn card-pop-sm !h-11 !w-11 shrink-0 disabled:cursor-not-allowed disabled:opacity-40"
				aria-label="Clear the canvas"
				title="Clear"
				disabled={!hasInk || disabled}
				onclick={clear}
			>
				<Icon name="trash" size={17} />
			</button>
		</div>
	</div>
</div>

<!--
	Colour picker loupe: while the Pick tool is held down, a big colour circle floats above the
	cursor showing the pixel under it (plus a small dot at the exact sample point). It follows the
	pointer and disappears on release, when the colour is committed as the custom colour.
-->
{#if pickPreview}
	<div
		class="pointer-events-none fixed z-[85]"
		style="left: {pickPreview.x}px; top: {pickPreview.y}px; transform: translate(-50%, -50%);"
		aria-hidden="true"
		data-draw-pick-bubble
	>
		<span
			class="block h-[68px] w-[68px] rounded-full border-2 border-[var(--pop-border)] shadow-[3px_4px_0_0_var(--pop-shadow)]"
			style="background: {pickPreview.color};"
		></span>
	</div>
	<div
		class="pointer-events-none fixed z-[85] h-4 w-4 rounded-full border-2 border-[var(--pop-border)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
		style="left: {pickPreview.pointerX}px; top: {pickPreview.pointerY}px; transform: translate(-50%, -50%); background: {pickPreview.color};"
		aria-hidden="true"
		data-draw-pick-dot
	></div>
{/if}

<!-- Custom colour picker: HLS circle + luminance slider + selected-colour preview. Nothing changes
     in the palette or the history until "Use colour" is pressed. -->
<Sheet open={customOpen} title="Custom colour" onclose={closeCustomPicker}>
	<ColorPicker value={pickerValue} oninput={(hex) => (pickerValue = hex)} disabled={disabled} />
	<div class="mt-4 grid grid-cols-2 gap-2">
		<button type="button" class="btn btn-quiet" onclick={closeCustomPicker}>Cancel</button>
		<button type="button" class="btn btn-primary" onclick={applyCustomPicker}>
			<Icon name="check" size={17} /> Use colour
		</button>
	</div>
</Sheet>

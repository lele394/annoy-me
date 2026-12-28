<script lang="ts">
	import { onMount } from 'svelte';
	import {
		FILL_TOLERANCE,
		floodFill,
		hexToRgba,
		normalizeHexColor,
		type Rgba
	} from '#lib/shared/flood-fill.ts';
	import Icon from './Icon.svelte';

	type Tool = 'pen' | 'eraser' | 'fill';
	type Background = 'light' | 'dark';

	interface Props {
		/** Canvas background; bindable so the page header can show the Paper / Night toggle. */
		bg?: Background;
		/** True while a send is in flight: blocks drawing and tool changes. */
		disabled?: boolean;
		onchange?: (hasInk: boolean) => void;
	}

	let { bg = $bindable<Background>('light'), disabled = false, onchange }: Props = $props();

	const COLORS = [
		{ name: 'Ink', value: '#1f1b2d' },
		{ name: 'Coral', value: '#ff6b5c' },
		{ name: 'Butter', value: '#ffd447' },
		{ name: 'Mint', value: '#5bd69b' },
		{ name: 'Sky', value: '#6b9bff' },
		{ name: 'Cherry', value: '#ff5a6e' },
		{ name: 'Grape', value: '#a77bff' },
		{ name: 'White', value: '#ffffff' }
	];
	const TOOLS: ReadonlyArray<{ id: Tool; label: string; icon: string }> = [
		{ id: 'pen', label: 'Pen', icon: 'pencil' },
		{ id: 'fill', label: 'Fill', icon: 'fill' },
		{ id: 'eraser', label: 'Eraser', icon: 'eraser' }
	];
	const BACKGROUNDS: Record<Background, string> = { light: '#ffffff', dark: '#17141f' };
	const INK = '#1f1b2d';
	const WHITE = '#ffffff';
	const LOGICAL = 1000; // internal drawing resolution
	const BRUSH = 18; // stroke width in logical units
	const RECENT_KEY = 'am.draw.customColors';
	const RECENT_MAX = 6;
	const FRAME_MAX = 520;
	const FRAME_MIN = 48;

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

	let active = false;
	let activePointer: number | null = null;
	let current: Extract<Action, { kind: 'stroke' }> | null = null;

	let hasInk = $derived(actions.length > 0);
	let isCustomColor = $derived(!COLORS.some((swatch) => swatch.value === color));
	let customSelected = $derived(isCustomColor && tool !== 'eraser');
	let toolLabel = $derived(
		tool === 'eraser' ? 'Eraser' : tool === 'fill' ? `Fill · ${color.toUpperCase()}` : `Brush · ${color.toUpperCase()}`
	);
	let canvasCursor = $derived(tool === 'fill' ? 'cell' : 'crosshair');

	/** Ink or white text for a swatch fill (keeps checks / icons readable on custom colours). */
	function textOn(hex: string): string {
		const rgba = hexToRgba(hex);
		if (!rgba) return WHITE;
		const luminance = (0.299 * rgba.r + 0.587 * rgba.g + 0.114 * rgba.b) / 255;
		return luminance > 0.62 ? INK : WHITE;
	}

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

	function startStroke(event: PointerEvent): void {
		if (disabled || active) return; // one stroke at a time: a second finger/palm is ignored
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		event.preventDefault();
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

	/** Live colour from the native colour well: becomes the brush colour right away. */
	function onNativeColorInput(event: Event): void {
		const value = normalizeHexColor((event.currentTarget as HTMLInputElement).value);
		if (!value) return;
		chooseColor(value);
	}

	function onNativeColorChange(event: Event): void {
		const value = normalizeHexColor((event.currentTarget as HTMLInputElement).value);
		if (!value) return;
		rememberCustom(value);
		chooseColor(value);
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
						: 'Drawing canvas. Draw with your finger, mouse or stylus.'}
				onpointerdown={startStroke}
				onpointermove={moveStroke}
				onpointerup={endStroke}
				onpointercancel={endStroke}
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
						{tool === 'fill' ? 'Tap a closed area to fill it' : 'Finger, mouse or stylus'}
					</span>
				</div>
			{/if}
		</div>
	</div>

	<span class="sr-only" aria-live="polite">{toolLabel}</span>

	<div class="flex shrink-0 flex-col gap-2" data-no-section-swipe>
		<!-- palette: horizontally scrollable so every swatch keeps a 40 px touch target -->
		<div class="draw-palette -mx-1 flex items-center gap-2 px-1 py-0.5" role="group" aria-label="Brush colour">
			{#each COLORS as swatch (swatch.value)}
				{const selected = $derived(tool !== 'eraser' && color === swatch.value)}
				<button
					type="button"
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 border-[var(--pop-border)] transition-transform active:scale-95 disabled:opacity-50"
					style="background: {swatch.value}; color: {textOn(swatch.value)};"
					aria-label="{swatch.name} brush"
					aria-pressed={selected}
					disabled={disabled}
					onclick={() => choosePreset(swatch.value)}
				>
					{#if selected}<Icon name="check" size={16} stroke={3} />{/if}
				</button>
			{/each}

			<!-- Custom colour: the native colour well opens straight from this swatch. -->
			<label
				class="relative flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full border-2 border-[var(--pop-border)] transition-transform focus-within:outline-[3px] focus-within:outline-offset-2 focus-within:outline-[var(--focus)] active:scale-95"
				style="background: {customSelected
					? color
					: 'var(--card)'}; color: {customSelected ? textOn(color) : 'var(--ink-soft)'};"
				title="Custom colour"
			>
				{#if customSelected}
					<Icon name="check" size={16} stroke={3} />
				{:else}
					<Icon name="droplet" size={17} />
				{/if}
				<input
					type="color"
					class="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
					value={normalizeHexColor(color) ?? '#000000'}
					aria-label="Custom colour"
					title="Custom colour"
					{disabled}
					oninput={onNativeColorInput}
					onchange={onNativeColorChange}
				/>
			</label>

			{#each recentColors as recent (recent)}
				{const selected = $derived(tool !== 'eraser' && color === recent)}
				<button
					type="button"
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 border-[var(--pop-border)] transition-transform active:scale-95 disabled:opacity-50"
					style="background: {recent}; color: {textOn(recent)};"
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
						class="inline-flex min-h-10 min-w-10 flex-1 items-center justify-center gap-1.5 rounded-[11px] border-2 px-1.5 font-display text-[13px] font-semibold leading-none transition-transform active:scale-95 disabled:opacity-50 {activeTool
							? 'border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
							: 'border-transparent text-[var(--ink-soft)]'}"
						aria-label={item.label}
						aria-pressed={activeTool}
						disabled={disabled}
						onclick={() => (tool = item.id)}
					>
						<Icon name={item.icon} size={15} />
						<span class="hidden min-[360px]:inline">{item.label}</span>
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

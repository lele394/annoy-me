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

	interface Props {
		onchange?: (hasInk: boolean) => void;
	}

	let { onchange }: Props = $props();

	type Tool = 'pen' | 'eraser' | 'fill';
	type Bg = 'light' | 'dark';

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
	const BACKGROUNDS: Record<Bg, string> = { light: '#ffffff', dark: '#17141f' };
	const INK = '#1f1b2d';
	const WHITE = '#ffffff';
	const LOGICAL = 1000; // internal drawing resolution
	const BRUSH = 18; // stroke width in logical units
	const RECENT_KEY = 'am.draw.customColors';
	const RECENT_MAX = 6;

	type Point = { x: number; y: number };
	type Action =
		| { kind: 'stroke'; tool: 'pen' | 'eraser'; color: string; points: Point[] }
		| { kind: 'fill'; color: string; x: number; y: number };

	let bg = $state<Bg>('light');
	let tool = $state<Tool>('pen');
	let color = $state(INK);
	let actions = $state<Action[]>([]);
	let canvasEl = $state<HTMLCanvasElement | undefined>(undefined);

	// ---- advanced colour picker
	let advancedOpen = $state(false);
	/** Draft colour of the advanced picker ("#rrggbb"). */
	let customInput = $state('#a77bff');
	let customError = $state<string | null>(null);
	/** Recently used custom colours (newest first), kept on this device. */
	let recentColors = $state<string[]>([]);

	let active = false;
	let current: Extract<Action, { kind: 'stroke' }> | null = null;

	let hasInk = $derived(actions.length > 0);
	let colorLabel = $derived(
		COLORS.find((swatch) => swatch.value === color)?.name ?? color.toUpperCase()
	);
	let isCustomColor = $derived(!COLORS.some((swatch) => swatch.value === color));
	let canvasCursor = $derived(tool === 'fill' ? 'cell' : 'crosshair');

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

	function position(event: PointerEvent): Point {
		const rect = canvasEl!.getBoundingClientRect();
		const scale = LOGICAL / rect.width;
		return {
			x: Math.min(LOGICAL, Math.max(0, (event.clientX - rect.left) * scale)),
			y: Math.min(LOGICAL, Math.max(0, (event.clientY - rect.top) * scale))
		};
	}

	function applyFill(point: Point): void {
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
		if (!active || !current) return;
		event.preventDefault();
		const ctx = ctxOf();
		if (!ctx) return;
		const point = position(event);
		const last = current.points[current.points.length - 1];
		if (Math.hypot(point.x - last.x, point.y - last.y) < 1.5) return;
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

	function endStroke(event: PointerEvent): void {
		if (!active || !current) return;
		active = false;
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

	/** Clear the canvas (also callable by the parent after a successful send). */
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
		customError = null;
	}

	function openAdvanced(): void {
		advancedOpen = !advancedOpen;
		customError = null;
		if (advancedOpen) customInput = color;
	}

	/** Live colour from the native colour well: becomes the brush colour right away. */
	function onNativeColorInput(event: Event): void {
		const value = normalizeHexColor((event.currentTarget as HTMLInputElement).value);
		if (!value) return;
		customInput = value;
		customError = null;
		chooseColor(value);
	}

	function onNativeColorChange(event: Event): void {
		const value = normalizeHexColor((event.currentTarget as HTMLInputElement).value);
		if (!value) return;
		customInput = value;
		rememberCustom(value);
		chooseColor(value);
	}

	function applyCustomColor(): void {
		const normalized = normalizeHexColor(customInput);
		if (!normalized) {
			customError = 'Use a hex colour like #6B9BFF.';
			return;
		}
		customError = null;
		customInput = normalized;
		rememberCustom(normalized);
		chooseColor(normalized);
	}

	function applyCustomSubmit(event: SubmitEvent): void {
		event.preventDefault();
		applyCustomColor();
	}

	function pickRecent(value: string): void {
		customInput = value;
		customError = null;
		chooseColor(value);
		rememberCustom(value);
	}

	function chooseBackground(next: Bg): void {
		if (bg === next) return;
		bg = next;
		// Keep the brush visible on the new background.
		if (next === 'dark' && color === INK) color = WHITE;
		if (next === 'light' && color === WHITE) color = INK;
	}

	function toolLabel(): string {
		if (tool === 'eraser') return 'Eraser';
		if (tool === 'fill') return `Fill · ${colorLabel}`;
		return `Brush · ${colorLabel}`;
	}
</script>

<div>
	<div class="flex items-center justify-between gap-2">
		<p class="field-label !mb-0">Your doodle</p>
		<div class="flex gap-1" role="group" aria-label="Canvas background">
			<button
				type="button"
				class="min-h-8 rounded-full border-2 px-3 font-display text-[12px] font-semibold {bg === 'light'
					? 'border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)]'
					: 'border-[var(--hairline)] bg-[var(--card)] text-[var(--ink-soft)]'}"
				aria-pressed={bg === 'light'}
				onclick={() => chooseBackground('light')}
			>
				Paper
			</button>
			<button
				type="button"
				class="min-h-8 rounded-full border-2 px-3 font-display text-[12px] font-semibold {bg === 'dark'
					? 'border-[var(--pop-border)] bg-[var(--ink)] text-[var(--paper)]'
					: 'border-[var(--hairline)] bg-[var(--card)] text-[var(--ink-soft)]'}"
				aria-pressed={bg === 'dark'}
				onclick={() => chooseBackground('dark')}
			>
				Night
			</button>
		</div>
	</div>

	<div
		class="relative mt-2.5 overflow-hidden rounded-[20px] border-2 border-[var(--pop-border)] shadow-[3px_3px_0_0_var(--pop-shadow)]"
		style="background: {BACKGROUNDS[bg]}"
	>
		<canvas
			bind:this={canvasEl}
			width={LOGICAL}
			height={LOGICAL}
			class="block aspect-square w-full touch-none select-none"
			style="cursor: {canvasCursor};"
			aria-label={tool === 'fill'
				? 'Drawing canvas. Fill tool: tap a closed area to fill it with the current colour.'
				: 'Drawing canvas. Draw with your finger or mouse.'}
			onpointerdown={startStroke}
			onpointermove={moveStroke}
			onpointerup={endStroke}
			onpointercancel={endStroke}
		>
			Your browser doesn't support the drawing canvas.
		</canvas>
		{#if !hasInk}
			<!-- Fixed colours: the overlay sits on the canvas, whose colour is the same in light and dark themes. -->
			<div class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 px-6 text-center">
				<span class="font-display text-[16px] font-semibold {bg === 'dark' ? 'text-white' : 'text-[#1F1B2D]'}">
					Doodle something for them
				</span>
				<span class="text-xs {bg === 'dark' ? 'text-white/70' : 'text-[#6A6478]'}">
					Draw with your finger — they get it as a picture.
				</span>
			</div>
		{/if}
	</div>

	<!-- default palette + advanced colour picker -->
	<div class="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Brush colour">
		{#each COLORS as swatch (swatch.value)}
			{const selected = $derived(tool !== 'eraser' && color === swatch.value)}
			<button
				type="button"
				class="h-8 w-8 rounded-full border-2 border-[var(--pop-border)] transition-transform {selected
					? 'scale-110 shadow-[0_0_0_2px_var(--paper),0_0_0_4px_var(--pop-border)]'
					: 'active:scale-95'}"
				style="background: {swatch.value};"
				aria-label="{swatch.name} brush"
				aria-pressed={selected}
				onclick={() => choosePreset(swatch.value)}
			></button>
		{/each}
		<button
			type="button"
			class="btn btn-sm {advancedOpen || isCustomColor ? 'btn-butter' : ''}"
			aria-expanded={advancedOpen}
			aria-controls="draw-advanced-colors"
			onclick={openAdvanced}
		>
			<Icon name="droplet" size={15} /> Advanced
			<Icon name={advancedOpen ? 'chevron-down' : 'chevron-right'} size={14} />
		</button>
	</div>

	{#if advancedOpen}
		<div
			id="draw-advanced-colors"
			class="mt-2.5 rounded-[18px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] p-3"
		>
			<div class="flex items-end gap-2">
				<div class="shrink-0">
					<label class="field-label" for="draw-color-well">Pick a colour</label>
					<input
						id="draw-color-well"
						type="color"
						class="h-11 w-14 cursor-pointer rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--card)] p-1 shadow-[2px_2px_0_0_color-mix(in_srgb,var(--pop-shadow)_35%,transparent)]"
						value={normalizeHexColor(customInput) ?? '#000000'}
						oninput={onNativeColorInput}
						onchange={onNativeColorChange}
					/>
				</div>
				<form class="min-w-0 flex-1" onsubmit={applyCustomSubmit}>
					<label class="field-label" for="draw-color-hex">Or type a hex code</label>
					<div class="flex items-center gap-1.5">
						<span
							class="h-11 w-11 shrink-0 rounded-[14px] border-2 border-[var(--pop-border)]"
							style="background: {normalizeHexColor(customInput) ?? '#ffffff'};"
							aria-hidden="true"
						></span>
						<input
							id="draw-color-hex"
							class="input !min-h-11 !px-2.5 !text-[13px] font-mono uppercase"
							type="text"
							inputmode="text"
							autocomplete="off"
							autocapitalize="characters"
							spellcheck="false"
							maxlength="7"
							placeholder="#6B9BFF"
							value={customInput}
							oninput={(event) => {
								customInput = event.currentTarget.value;
								customError = null;
							}}
						/>
						<button type="submit" class="btn btn-sm shrink-0">Use</button>
					</div>
				</form>
			</div>
			{#if customError}
				<p class="mt-2 text-xs font-medium text-[var(--cherry)]" role="alert">{customError}</p>
			{/if}
			{#if recentColors.length > 0}
				<div class="mt-2.5 flex flex-wrap items-center gap-1.5">
					<span class="text-[11px] font-semibold uppercase tracking-wide text-[var(--ink-soft)]">Recent</span>
					{#each recentColors as recent (recent)}
						<button
							type="button"
							class="h-7 w-7 rounded-full border-2 border-[var(--pop-border)] transition-transform active:scale-95 {color === recent
								? 'scale-110 shadow-[0_0_0_2px_var(--paper),0_0_0_3px_var(--pop-border)]'
								: ''}"
							style="background: {recent};"
							aria-label="Use recent colour {recent.toUpperCase()}"
							aria-pressed={color === recent}
							onclick={() => pickRecent(recent)}
						></button>
					{/each}
				</div>
			{/if}
		</div>
	{/if}

	<!-- tools -->
	<div class="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Drawing tools">
		<span
			class="inline-flex items-center gap-1.5 rounded-full border-2 border-[var(--hairline)] bg-[var(--card)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ink-soft)]"
			aria-live="polite"
		>
			<span
				class="h-3.5 w-3.5 rounded-full border border-[var(--pop-border)]"
				style="background: {tool === 'eraser' ? BACKGROUNDS[bg] : color};"
				aria-hidden="true"
			></span>
			{toolLabel()}
		</span>
		<button
			type="button"
			class="btn btn-sm {tool === 'pen' ? 'btn-butter' : ''}"
			aria-pressed={tool === 'pen'}
			onclick={() => (tool = 'pen')}
		>
			<Icon name="pencil" size={15} /> Pen
		</button>
		<button
			type="button"
			class="btn btn-sm {tool === 'fill' ? 'btn-butter' : ''}"
			aria-pressed={tool === 'fill'}
			onclick={() => (tool = 'fill')}
		>
			<Icon name="fill" size={15} /> Fill
		</button>
		<button
			type="button"
			class="btn btn-sm {tool === 'eraser' ? 'btn-butter' : ''}"
			aria-pressed={tool === 'eraser'}
			onclick={() => (tool = 'eraser')}
		>
			<Icon name="eraser" size={15} /> Eraser
		</button>
		<span class="mx-0.5 hidden h-5 w-px bg-[var(--hairline)] sm:inline-block" aria-hidden="true"></span>
		<button type="button" class="btn btn-sm" disabled={!hasInk} onclick={undo}>
			<Icon name="refresh" size={15} /> Undo
		</button>
		<button type="button" class="btn btn-sm btn-quiet" disabled={!hasInk} onclick={clear}>
			Clear
		</button>
	</div>
	<p class="mt-2 text-xs leading-snug text-[var(--ink-soft)]">
		Fill: pick a colour, tap <span class="font-semibold">Fill</span>, then tap an area on the canvas.
	</p>
</div>

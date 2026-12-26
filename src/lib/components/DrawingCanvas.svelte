<script lang="ts">
	import { onMount } from 'svelte';
	import Icon from './Icon.svelte';

	interface Props {
		onchange?: (hasInk: boolean) => void;
	}

	let { onchange }: Props = $props();

	type Tool = 'pen' | 'eraser';
	type Bg = 'light' | 'dark';

	const COLORS = [
		{ name: 'Ink', value: '#1F1B2D' },
		{ name: 'Coral', value: '#FF6B5C' },
		{ name: 'Butter', value: '#FFD447' },
		{ name: 'Mint', value: '#5BD69B' },
		{ name: 'Sky', value: '#6B9BFF' },
		{ name: 'Cherry', value: '#FF5A6E' },
		{ name: 'White', value: '#FFFFFF' }
	];
	const BACKGROUNDS: Record<Bg, string> = { light: '#FFFFFF', dark: '#17141F' };
	const INK = '#1F1B2D';
	const LOGICAL = 1000; // internal drawing resolution
	const BRUSH = 18; // stroke width in logical units

	interface Stroke {
		tool: Tool;
		color: string;
		points: Array<{ x: number; y: number }>;
	}

	let bg = $state<Bg>('light');
	let tool = $state<Tool>('pen');
	let color = $state(INK);
	let strokes = $state<Stroke[]>([]);
	let canvasEl = $state<HTMLCanvasElement | undefined>(undefined);

	let active = false;
	let current: Stroke | null = null;

	let hasInk = $derived(strokes.length > 0);

	onMount(() => {
		renderAll();
	});

	$effect(() => {
		// Repaint whenever the committed strokes or the background change.
		void strokes;
		void bg;
		renderAll();
	});

	function ctxOf(): CanvasRenderingContext2D | null {
		return canvasEl?.getContext('2d') ?? null;
	}

	function paintStroke(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
		const paint = stroke.tool === 'eraser' ? BACKGROUNDS[bg] : stroke.color;
		ctx.strokeStyle = paint;
		ctx.fillStyle = paint;
		ctx.lineWidth = BRUSH;
		ctx.lineCap = 'round';
		ctx.lineJoin = 'round';
		const pts = stroke.points;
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

	function renderAll(): void {
		const ctx = ctxOf();
		if (!ctx) return;
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.fillStyle = BACKGROUNDS[bg];
		ctx.fillRect(0, 0, LOGICAL, LOGICAL);
		for (const stroke of strokes) paintStroke(ctx, stroke);
	}

	function position(event: PointerEvent): { x: number; y: number } {
		const rect = canvasEl!.getBoundingClientRect();
		const scale = LOGICAL / rect.width;
		return {
			x: Math.min(LOGICAL, Math.max(0, (event.clientX - rect.left) * scale)),
			y: Math.min(LOGICAL, Math.max(0, (event.clientY - rect.top) * scale))
		};
	}

	function startStroke(event: PointerEvent): void {
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		event.preventDefault();
		const ctx = ctxOf();
		if (!ctx || !canvasEl) return;
		try {
			canvasEl.setPointerCapture(event.pointerId);
		} catch {
			// pointer capture is best effort
		}
		const point = position(event);
		current = { tool, color: tool === 'eraser' ? BACKGROUNDS[bg] : color, points: [point] };
		active = true;
		// dot for a tap
		ctx.fillStyle = current.tool === 'eraser' ? BACKGROUNDS[bg] : current.color;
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
		ctx.strokeStyle = current.tool === 'eraser' ? BACKGROUNDS[bg] : current.color;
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
		strokes = [...strokes, finished];
		onchange?.(true);
	}

	function undo(): void {
		if (strokes.length === 0) return;
		strokes = strokes.slice(0, -1);
		onchange?.(strokes.length > 0);
	}

	/** Clear the canvas (also callable by the parent after a successful send). */
	export function clear(): void {
		if (strokes.length === 0) {
			renderAll();
			return;
		}
		strokes = [];
		onchange?.(false);
	}

	/** Render the drawing (background + strokes) to a PNG blob at `size`×`size`. */
	export async function exportPng(size = 1024): Promise<Blob | null> {
		const out = document.createElement('canvas');
		out.width = size;
		out.height = size;
		const ctx = out.getContext('2d');
		if (!ctx) return null;
		ctx.fillStyle = BACKGROUNDS[bg];
		ctx.fillRect(0, 0, size, size);
		const scale = size / LOGICAL;
		ctx.setTransform(scale, 0, 0, scale, 0, 0);
		for (const stroke of strokes) paintStroke(ctx, stroke);
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		return new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
	}

	function chooseColor(value: string): void {
		color = value;
		tool = 'pen';
	}

	function chooseBackground(next: Bg): void {
		if (bg === next) return;
		bg = next;
		// Keep the brush visible on the new background.
		if (next === 'dark' && color === INK) color = '#FFFFFF';
		if (next === 'light' && color === '#FFFFFF') color = INK;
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
			style="cursor: crosshair;"
			aria-label="Drawing canvas. Draw with your finger or mouse."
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

	<!-- palette -->
	<div class="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Brush colour">
		{#each COLORS as swatch (swatch.value)}
			{const selected = $derived(tool === 'pen' && color === swatch.value)}
			<button
				type="button"
				class="h-8 w-8 rounded-full border-2 border-[var(--pop-border)] transition-transform {selected
					? 'scale-110 shadow-[0_0_0_2px_var(--paper),0_0_0_4px_var(--pop-border)]'
					: 'active:scale-95'}"
				style="background: {swatch.value};"
				aria-label="{swatch.name} brush"
				aria-pressed={selected}
				onclick={() => chooseColor(swatch.value)}
			></button>
		{/each}
	</div>

	<!-- tools -->
	<div class="mt-3 flex flex-wrap items-center gap-2">
		<button
			type="button"
			class="btn btn-sm {tool === 'eraser' ? 'btn-butter' : ''}"
			aria-pressed={tool === 'eraser'}
			onclick={() => (tool = tool === 'eraser' ? 'pen' : 'eraser')}
		>
			<Icon name="eraser" size={16} /> Eraser
		</button>
		<button type="button" class="btn btn-sm" disabled={!hasInk} onclick={undo}>
			<Icon name="refresh" size={16} /> Undo
		</button>
		<button type="button" class="btn btn-sm btn-quiet" disabled={!hasInk} onclick={clear}>
			Clear
		</button>
	</div>
</div>

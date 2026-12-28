<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import Icon from './Icon.svelte';

	// Full-screen Chat media viewer: photos support pinch/wheel/double-tap zoom + panning, and
	// albums can be browsed with swipe/arrow buttons/keys. Photos and videos can be downloaded
	// (the decrypted local blob URL is saved with a dated filename). Ergonomic defaults: black
	// backdrop, large touch targets, safe-area padding, Escape closes, focus restored on close.
	interface Item {
		id: string;
		kind: 'image' | 'video';
		mime: string;
		fullUrl: string;
		thumbUrl?: string | null;
		width: number;
		height: number;
		createdAt: number;
		alt?: string;
	}

	interface Props {
		items: Item[];
		index?: number;
		onclose: () => void;
	}

	let { items, index = 0, onclose }: Props = $props();

	const MIN_SCALE = 1;
	const MAX_SCALE = 6;
	const ZOOM_STEP = 1.5;
	const DOUBLE_TAP_SCALE = 2.6;
	const TAP_DISTANCE = 32;
	const TAP_MS = 320;

	let current = $state(
		untrack(() => Math.min(Math.max(index, 0), Math.max(items.length - 1, 0)))
	);
	let scale = $state(1);
	let tx = $state(0);
	let ty = $state(0);
	let dragging = $state(false);
	let imageEl = $state<HTMLImageElement | undefined>(undefined);
	let stageEl = $state<HTMLDivElement | undefined>(undefined);
	let closeBtn = $state<HTMLButtonElement | undefined>(undefined);

	let item = $derived(items[current]);
	let isImage = $derived(item?.kind === 'image');
	let canNavigate = $derived(items.length > 1);
	let zoomed = $derived(scale > 1.01);

	interface Point {
		x: number;
		y: number;
	}

	interface Gesture {
		mode: 'pan' | 'pinch' | 'swipe';
		startX: number;
		startY: number;
		startTx: number;
		startTy: number;
		startScale: number;
		startDist: number;
		content: Point | null;
		moved: boolean;
	}

	const pointers = new Map<number, Point>();
	let gesture: Gesture | null = null;
	let lastTap: { t: number; x: number; y: number } = { t: 0, x: 0, y: 0 };
	let lastTouchZoomAt = 0;
	let previousFocus: HTMLElement | null = null;

	function stageCenter(): Point {
		const rect = stageEl?.getBoundingClientRect();
		if (!rect) return { x: 0, y: 0 };
		return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
	}

	function clampPan(x: number, y: number, s = scale): Point {
		const el = imageEl;
		const stage = stageEl;
		if (!el || !stage) return { x: 0, y: 0 };
		const maxX = Math.max(0, (el.offsetWidth * s - stage.clientWidth) / 2);
		const maxY = Math.max(0, (el.offsetHeight * s - stage.clientHeight) / 2);
		return {
			x: Math.min(maxX, Math.max(-maxX, x)),
			y: Math.min(maxY, Math.max(-maxY, y))
		};
	}

	function resetView(): void {
		scale = 1;
		tx = 0;
		ty = 0;
		dragging = false;
		pointers.clear();
		gesture = null;
	}

	function applyZoom(nextScale: number, clientX?: number, clientY?: number): void {
		const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, nextScale));
		if (s <= 1.01) {
			scale = 1;
			tx = 0;
			ty = 0;
			return;
		}
		const center = stageCenter();
		const px = (clientX ?? center.x) - center.x;
		const py = (clientY ?? center.y) - center.y;
		const ratio = s / scale;
		const clamped = clampPan(px - (px - tx) * ratio, py - (py - ty) * ratio, s);
		scale = s;
		tx = clamped.x;
		ty = clamped.y;
	}

	function zoomBy(factor: number, clientX?: number, clientY?: number): void {
		if (!isImage) return;
		applyZoom(scale * factor, clientX, clientY);
	}

	function toggleZoom(clientX?: number, clientY?: number): void {
		if (!isImage) return;
		if (zoomed) resetView();
		else applyZoom(DOUBLE_TAP_SCALE, clientX, clientY);
	}

	function go(delta: number): void {
		if (!canNavigate) return;
		current = (current + delta + items.length) % items.length;
		resetView();
	}

	function onPointerDown(event: PointerEvent): void {
		if (!isImage) return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		try {
			(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		} catch {
			// pointer capture is best-effort
		}
		pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
		if (pointers.size === 2) {
			const [a, b] = [...pointers.values()];
			const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
			const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
			const center = stageCenter();
			gesture = {
				mode: 'pinch',
				startX: mid.x,
				startY: mid.y,
				startTx: tx,
				startTy: ty,
				startScale: scale,
				startDist: dist,
				content: { x: (mid.x - center.x - tx) / scale, y: (mid.y - center.y - ty) / scale },
				moved: true
			};
			dragging = true;
			return;
		}
		if (pointers.size === 1) {
			const pan = zoomed;
			gesture = {
				mode: pan ? 'pan' : 'swipe',
				startX: event.clientX,
				startY: event.clientY,
				startTx: tx,
				startTy: ty,
				startScale: scale,
				startDist: 0,
				content: null,
				moved: false
			};
			dragging = pan;
		}
	}

	function onPointerMove(event: PointerEvent): void {
		if (!isImage || !pointers.has(event.pointerId)) return;
		pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
		const g = gesture;
		if (!g) return;
		if (g.mode === 'pinch' && pointers.size >= 2 && g.content) {
			const [a, b] = [...pointers.values()];
			const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
			const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
			const center = stageCenter();
			const nextScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, g.startScale * (dist / g.startDist)));
			if (nextScale <= 1.01) {
				scale = 1;
				tx = 0;
				ty = 0;
				return;
			}
			const nx = mid.x - center.x - g.content.x * nextScale;
			const ny = mid.y - center.y - g.content.y * nextScale;
			const clamped = clampPan(nx, ny, nextScale);
			scale = nextScale;
			tx = clamped.x;
			ty = clamped.y;
			return;
		}
		if (g.mode === 'pan') {
			const dx = event.clientX - g.startX;
			const dy = event.clientY - g.startY;
			if (Math.abs(dx) > 4 || Math.abs(dy) > 4) g.moved = true;
			const clamped = clampPan(g.startTx + dx, g.startTy + dy);
			tx = clamped.x;
			ty = clamped.y;
			return;
		}
		if (g.mode === 'swipe') {
			const dx = event.clientX - g.startX;
			const dy = event.clientY - g.startY;
			if (Math.abs(dx) > 6 || Math.abs(dy) > 6) g.moved = true;
		}
		if (event.cancelable) event.preventDefault();
	}

	function endPointer(event: PointerEvent, allowAction = true): void {
		if (!pointers.has(event.pointerId)) return;
		const g = gesture;
		pointers.delete(event.pointerId);
		if (pointers.size === 0) {
			dragging = false;
			gesture = null;
			if (!allowAction || !g) return;
			if (g.moved) {
				lastTap = { t: 0, x: 0, y: 0 };
			} else if (event.pointerType === 'touch') {
				// Touch double-tap toggles zoom both ways — including when already zoomed (the first
				// tap is then a zero-movement pan, not a swipe).
				const now = performance.now();
				if (
					now - lastTap.t <= TAP_MS &&
					Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) <= TAP_DISTANCE
				) {
					lastTap = { t: 0, x: 0, y: 0 };
					lastTouchZoomAt = now;
					toggleZoom(event.clientX, event.clientY);
					return;
				}
				lastTap = { t: now, x: event.clientX, y: event.clientY };
			}
			if (g.mode === 'swipe') {
				const dx = event.clientX - g.startX;
				const dy = event.clientY - g.startY;
				if (canNavigate && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.2) {
					go(dx < 0 ? 1 : -1);
					return;
				}
			}
			return;
		}
		// One finger lifted from a pinch/pan: continue with the remaining finger.
		if (pointers.size === 1) {
			const [p] = [...pointers.values()];
			const pan = zoomed;
			gesture = {
				mode: pan ? 'pan' : 'swipe',
				startX: p.x,
				startY: p.y,
				startTx: tx,
				startTy: ty,
				startScale: scale,
				startDist: 0,
				content: null,
				moved: false
			};
			dragging = pan;
		}
	}

	function onDoubleClick(event: MouseEvent): void {
		if (!isImage) return;
		event.preventDefault();
		if (performance.now() - lastTouchZoomAt < 700) return; // touch double-tap already handled
		toggleZoom(event.clientX, event.clientY);
	}

	function onWheel(event: WheelEvent): void {
		if (!isImage) return;
		event.preventDefault();
		zoomBy(Math.exp(-event.deltaY * 0.0018), event.clientX, event.clientY);
	}

	function extensionFor(mime: string): string {
		const base = mime.toLowerCase();
		if (base === 'image/png') return 'png';
		if (base === 'image/webp') return 'webp';
		if (base === 'video/webm') return 'webm';
		if (base === 'video/quicktime') return 'mov';
		if (base === 'video/mp4') return 'mp4';
		return 'jpg';
	}

	function download(): void {
		const currentItem = item;
		if (!currentItem) return;
		const pad = (n: number) => String(n).padStart(2, '0');
		const d = new Date(currentItem.createdAt || Date.now());
		const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
		const name = `annoy-me-${currentItem.kind === 'video' ? 'video' : 'photo'}-${stamp}.${extensionFor(currentItem.mime)}`;
		const link = document.createElement('a');
		link.href = currentItem.fullUrl;
		link.download = name;
		link.rel = 'noopener';
		document.body.appendChild(link);
		link.click();
		link.remove();
	}

	function onKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape') {
			event.preventDefault();
			onclose();
		} else if (event.key === 'ArrowLeft') {
			event.preventDefault();
			go(-1);
		} else if (event.key === 'ArrowRight') {
			event.preventDefault();
			go(1);
		} else if (event.key === '+' || event.key === '=') {
			if (isImage) {
				event.preventDefault();
				zoomBy(ZOOM_STEP);
			}
		} else if (event.key === '-' || event.key === '_') {
			if (isImage) {
				event.preventDefault();
				zoomBy(1 / ZOOM_STEP);
			}
		} else if (event.key === '0') {
			if (isImage) {
				event.preventDefault();
				resetView();
			}
		}
	}

	onMount(() => {
		previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		// `.chat-page` is position:fixed (its own stacking context); lift it above the z-40 dock
		// while the viewer is open so the viewer's z-90 layer truly covers the whole screen.
		document.documentElement.classList.add('media-viewer-open');
		window.addEventListener('keydown', onKeydown);
		void tick().then(() => closeBtn?.focus({ preventScroll: true }));
		return () => {
			document.documentElement.classList.remove('media-viewer-open');
			window.removeEventListener('keydown', onKeydown);
			if (previousFocus && previousFocus.isConnected) {
				try {
					previousFocus.focus({ preventScroll: true });
				} catch {
					// ignore
				}
			}
		};
	});
</script>

<div
	class="media-viewer fixed inset-0 z-[90] flex flex-col bg-black/95 text-white select-none"
	role="dialog"
	aria-modal="true"
	aria-label="Media viewer"
>
	<!-- Top bar: close · counter · download -->
	<div
		class="relative z-20 flex shrink-0 items-center justify-between gap-2 px-3 pb-1"
		style="padding-top: calc(10px + env(safe-area-inset-top));"
	>
		<button bind:this={closeBtn} type="button" class="viewer-btn" aria-label="Close viewer" onclick={onclose}>
			<Icon name="x" size={22} />
		</button>
		<p class="pointer-events-none min-w-0 flex-1 truncate text-center font-display text-[14px] font-semibold text-white/90">
			{#if canNavigate}
				{current + 1} / {items.length}
			{:else if item}
				{item.kind === 'video' ? 'Video' : 'Photo'}
			{/if}
		</p>
		<button
			type="button"
			class="viewer-btn"
			aria-label={item?.kind === 'video' ? 'Download video' : 'Download photo'}
			title={item?.kind === 'video' ? 'Download video' : 'Download photo'}
			onclick={download}
		>
			<Icon name="download" size={20} />
		</button>
	</div>

	<!-- Stage: zoomable photo or video player; previous/next buttons overlay on the sides -->
	<div class="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden" bind:this={stageEl}>
		{#if item}
			{#key item.id}
				{#if item.kind === 'image'}
					<div
						class="absolute inset-0 flex touch-none items-center justify-center"
						role="application"
						aria-label="Zoomable photo — pinch, double-tap or use plus and minus to zoom"
						style="cursor: {zoomed ? (dragging ? 'grabbing' : 'grab') : 'zoom-in'};"
						onwheel={onWheel}
						onpointerdown={onPointerDown}
						onpointermove={onPointerMove}
						onpointerup={(event) => endPointer(event)}
						onpointercancel={(event) => endPointer(event, false)}
						ondblclick={onDoubleClick}
					>
						<img
							bind:this={imageEl}
							src={item.fullUrl}
							alt={item.alt ?? 'Photo'}
							draggable="false"
							class="max-h-full max-w-full object-contain will-change-transform"
							style="transform: translate3d({tx}px, {ty}px, 0) scale({scale}); transition: {dragging
								? 'none'
								: 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1)'};"
						/>
					</div>
				{:else}
					<!-- svelte-ignore a11y_media_has_caption -->
					<video
						src={item.fullUrl}
						poster={item.thumbUrl ?? undefined}
						controls
						playsinline
						preload="metadata"
						class="relative z-[1] max-h-full max-w-full bg-black object-contain"
						aria-label={item.alt || 'Video'}
					></video>
				{/if}
			{/key}
		{/if}

		{#if canNavigate}
			<button
				type="button"
				class="viewer-nav left-2 sm:left-4"
				aria-label="Previous photo or video"
				title="Previous"
				onclick={() => go(-1)}
			>
				<Icon name="chevron-left" size={26} />
			</button>
			<button
				type="button"
				class="viewer-nav right-2 sm:right-4"
				aria-label="Next photo or video"
				title="Next"
				onclick={() => go(1)}
			>
				<Icon name="chevron-right" size={26} />
			</button>
		{/if}
	</div>

	{#if isImage}
		<div
			class="relative z-20 flex shrink-0 items-center justify-center gap-2 px-4 pt-2"
			style="padding-bottom: calc(14px + env(safe-area-inset-bottom));"
		>
			<button
				type="button"
				class="viewer-pill"
				aria-label="Zoom out"
				title="Zoom out"
				disabled={scale <= MIN_SCALE + 0.01}
				onclick={() => zoomBy(1 / ZOOM_STEP)}
			>
				<Icon name="minus" size={18} />
			</button>
			<button
				type="button"
				class="viewer-pill min-w-[68px] tabular-nums"
				aria-label="Reset zoom"
				title="Reset zoom"
				onclick={resetView}
			>
				{Math.round(scale * 100)}%
			</button>
			<button
				type="button"
				class="viewer-pill"
				aria-label="Zoom in"
				title="Zoom in"
				disabled={scale >= MAX_SCALE - 0.01}
				onclick={() => zoomBy(ZOOM_STEP)}
			>
				<Icon name="plus" size={18} />
			</button>
		</div>
	{/if}
</div>

<style>
	.media-viewer {
		background: #050508;
		overscroll-behavior: contain;
	}

	.viewer-btn {
		display: inline-flex;
		width: 44px;
		height: 44px;
		flex-shrink: 0;
		align-items: center;
		justify-content: center;
		border-radius: 999px;
		border: 2px solid rgba(255, 255, 255, 0.28);
		background: rgba(0, 0, 0, 0.45);
		color: #fff;
		transition:
			transform 0.1s ease-out,
			background-color 0.12s ease-out;
	}

	.viewer-btn:hover {
		background: rgba(255, 255, 255, 0.16);
	}

	.viewer-btn:active {
		transform: scale(0.93);
	}

	.viewer-nav {
		position: absolute;
		top: 50%;
		z-index: 20;
		display: inline-flex;
		width: 44px;
		height: 44px;
		align-items: center;
		justify-content: center;
		transform: translateY(-50%);
		border-radius: 999px;
		border: 2px solid rgba(255, 255, 255, 0.28);
		background: rgba(0, 0, 0, 0.45);
		color: #fff;
		transition:
			transform 0.1s ease-out,
			background-color 0.12s ease-out;
	}

	.viewer-nav:hover {
		background: rgba(255, 255, 255, 0.16);
	}

	.viewer-nav:active {
		transform: translateY(-50%) scale(0.93);
	}

	.viewer-pill {
		display: inline-flex;
		height: 40px;
		align-items: center;
		justify-content: center;
		border-radius: 999px;
		border: 2px solid rgba(255, 255, 255, 0.28);
		background: rgba(0, 0, 0, 0.45);
		padding-inline: 12px;
		font-size: 13px;
		font-weight: 600;
		color: #fff;
		transition:
			transform 0.1s ease-out,
			background-color 0.12s ease-out;
	}

	.viewer-pill:hover:not(:disabled) {
		background: rgba(255, 255, 255, 0.16);
	}

	.viewer-pill:active:not(:disabled) {
		transform: scale(0.95);
	}

	.viewer-pill:disabled {
		opacity: 0.35;
	}
</style>

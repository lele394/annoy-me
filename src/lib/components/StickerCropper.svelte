<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { errorMessage } from '#lib/client/api.ts';
	import { LIMITS } from '#lib/shared/constants.ts';
	import Icon from './Icon.svelte';
	import Sheet from './Sheet.svelte';
	import UploadProgressBar from './UploadProgressBar.svelte';

	interface Props {
		file: File;
		onclose: () => void;
		/**
		 * Receives the cropped + resized + compressed image and an optional upload-progress callback;
		 * may throw (shown inline as an error).
		 */
		onsave: (blob: Blob, onProgress?: (percent: number) => void) => Promise<void>;
	}

	let { file, onclose, onsave }: Props = $props();

	type HandleMode = 'move' | 'nw' | 'ne' | 'sw' | 'se';
	interface CropRect {
		x: number;
		y: number;
		w: number;
		h: number;
	}

	const STAGE_PADDING = 16;
	const MIN_CROP_PX = 24;

	let objectUrl = $state<string | null>(null);
	let imgEl = $state<HTMLImageElement | undefined>(undefined);
	let stageEl = $state<HTMLDivElement | undefined>(undefined);
	let imgW = $state(0);
	let imgH = $state(0);
	let stageW = $state(0);
	let stageH = $state(0);
	let ready = $state(false);
	let loadError = $state<string | null>(null);
	/** Normalised crop rectangle (0..1) within the source image; starts as the whole image. */
	let crop = $state<CropRect>({ x: 0, y: 0, w: 1, h: 1 });
	let saving = $state(false);
	let savePercent = $state<number | null>(null);
	let saveError = $state<string | null>(null);
	let drag: {
		mode: HandleMode;
		pointerId: number;
		startX: number;
		startY: number;
		crop: CropRect;
	} | null = null;

	let scale = $derived(
		ready && imgW > 0 && imgH > 0 && stageW > 0 && stageH > 0
			? Math.min(stageW / imgW, stageH / imgH)
			: 0
	);
	let dispW = $derived(Math.max(1, Math.floor(imgW * scale)));
	let dispH = $derived(Math.max(1, Math.floor(imgH * scale)));
	let cropPx = $derived({
		left: crop.x * dispW,
		top: crop.y * dispH,
		width: crop.w * dispW,
		height: crop.h * dispH
	});

	function clamp(value: number, min: number, max: number): number {
		return Math.min(max, Math.max(min, value));
	}

	function measureStage(): void {
		const el = stageEl;
		if (!el) return;
		const rect = el.getBoundingClientRect();
		stageW = Math.max(1, Math.floor(rect.width - STAGE_PADDING * 2));
		stageH = Math.max(1, Math.floor(rect.height - STAGE_PADDING * 2));
	}

	// Measure the crop stage whenever it is bound/resized (sheet opening, rotation, window resize).
	$effect(() => {
		const el = stageEl;
		if (!el || typeof ResizeObserver === 'undefined') return;
		const observer = new ResizeObserver(() => measureStage());
		observer.observe(el);
		measureStage();
		return () => observer.disconnect();
	});

	function onImageLoad(): void {
		const el = imgEl;
		if (!el || !el.naturalWidth || !el.naturalHeight) {
			onImageError();
			return;
		}
		if (el.naturalWidth * el.naturalHeight > LIMITS.stickerMaxSourcePixels) {
			loadError = 'That image is too large to crop — pick a smaller one.';
			return;
		}
		imgW = el.naturalWidth;
		imgH = el.naturalHeight;
		crop = { x: 0, y: 0, w: 1, h: 1 };
		loadError = null;
		saveError = null;
		ready = true;
		measureStage();
	}

	function onImageError(): void {
		ready = false;
		loadError = "Couldn't open that image — try another one.";
	}

	function resetCrop(): void {
		if (saving) return;
		crop = { x: 0, y: 0, w: 1, h: 1 };
		saveError = null;
	}

	function detachDragListeners(): void {
		window.removeEventListener('pointermove', onDragMove);
		window.removeEventListener('pointerup', onDragEnd);
		window.removeEventListener('pointercancel', onDragEnd);
	}

	function clearDrag(): void {
		detachDragListeners();
		drag = null;
	}

	function startDrag(event: PointerEvent, mode: HandleMode): void {
		if (!ready || saving) return;
		if (!event.isPrimary) return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		event.preventDefault();
		clearDrag();
		drag = {
			mode,
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			crop: { ...crop }
		};
		window.addEventListener('pointermove', onDragMove);
		window.addEventListener('pointerup', onDragEnd);
		window.addEventListener('pointercancel', onDragEnd);
	}

	function onDragMove(event: PointerEvent): void {
		if (!drag || event.pointerId !== drag.pointerId) return;
		if (event.cancelable) event.preventDefault();
		const dx = (event.clientX - drag.startX) / Math.max(1, dispW);
		const dy = (event.clientY - drag.startY) / Math.max(1, dispH);
		const c = drag.crop;
		const minW = Math.min(1, MIN_CROP_PX / Math.max(1, dispW));
		const minH = Math.min(1, MIN_CROP_PX / Math.max(1, dispH));
		const right = c.x + c.w;
		const bottom = c.y + c.h;
		let next: CropRect;
		if (drag.mode === 'move') {
			next = {
				x: clamp(c.x + dx, 0, 1 - c.w),
				y: clamp(c.y + dy, 0, 1 - c.h),
				w: c.w,
				h: c.h
			};
		} else if (drag.mode === 'nw') {
			const nx = clamp(c.x + dx, 0, right - minW);
			const ny = clamp(c.y + dy, 0, bottom - minH);
			next = { x: nx, y: ny, w: right - nx, h: bottom - ny };
		} else if (drag.mode === 'ne') {
			const nr = clamp(right + dx, c.x + minW, 1);
			const ny = clamp(c.y + dy, 0, bottom - minH);
			next = { x: c.x, y: ny, w: nr - c.x, h: bottom - ny };
		} else if (drag.mode === 'sw') {
			const nx = clamp(c.x + dx, 0, right - minW);
			const nb = clamp(bottom + dy, c.y + minH, 1);
			next = { x: nx, y: c.y, w: right - nx, h: nb - c.y };
		} else {
			const nr = clamp(right + dx, c.x + minW, 1);
			const nb = clamp(bottom + dy, c.y + minH, 1);
			next = { x: c.x, y: c.y, w: nr - c.x, h: nb - c.y };
		}
		crop = next;
		saveError = null;
	}

	function onDragEnd(event: PointerEvent): void {
		if (drag && event.pointerId === drag.pointerId) clearDrag();
	}

	function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
		return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), type, quality));
	}

	/**
	 * Crop the selected zone, scale it down so the longest side is ≤ 512 px (never upscaled),
	 * compress to WebP (PNG fallback if the browser can't encode WebP) and hand the blob to the
	 * upload callback. Transparent pixels stay transparent.
	 */
	async function saveSticker(): Promise<void> {
		if (saving || !ready || !imgEl) return;
		saving = true;
		savePercent = null;
		saveError = null;
		try {
			const sx = clamp(Math.round(crop.x * imgW), 0, Math.max(0, imgW - 1));
			const sy = clamp(Math.round(crop.y * imgH), 0, Math.max(0, imgH - 1));
			const sw = clamp(Math.round(crop.w * imgW), 1, imgW - sx);
			const sh = clamp(Math.round(crop.h * imgH), 1, imgH - sy);
			const outScale = Math.min(1, LIMITS.stickerMaxEdge / Math.max(sw, sh));
			const outW = Math.max(1, Math.round(sw * outScale));
			const outH = Math.max(1, Math.round(sh * outScale));
			const canvas = document.createElement('canvas');
			canvas.width = outW;
			canvas.height = outH;
			const ctx = canvas.getContext('2d');
			if (!ctx) throw new Error("Couldn't prepare that image.");
			ctx.imageSmoothingEnabled = true;
			ctx.imageSmoothingQuality = 'high';
			ctx.clearRect(0, 0, outW, outH);
			ctx.drawImage(imgEl, sx, sy, sw, sh, 0, 0, outW, outH);
			let blob = await canvasToBlob(canvas, 'image/webp', LIMITS.stickerClientQuality);
			if (!blob || blob.size === 0) blob = await canvasToBlob(canvas, 'image/png');
			if (!blob || blob.size === 0) throw new Error("Couldn't compress that sticker.");
			if (blob.size > LIMITS.stickerMaxUploadBytes) {
				throw new Error('That sticker is too large — select a smaller area.');
			}
			await onsave(blob, (percent) => {
				savePercent = Math.max(0, Math.min(100, Math.round(percent)));
			});
		} catch (err) {
			saveError = errorMessage(err, "Couldn't save that sticker.");
		} finally {
			saving = false;
			savePercent = null;
		}
	}

	function requestClose(): void {
		if (saving) return;
		clearDrag();
		onclose();
	}

	onMount(() => {
		objectUrl = URL.createObjectURL(file);
	});

	onDestroy(() => {
		clearDrag();
		if (objectUrl) {
			try {
				URL.revokeObjectURL(objectUrl);
			} catch {
				// ignore
			}
		}
	});
</script>

<Sheet open={true} title="New sticker" onclose={requestClose}>
	<div data-sticker-cropper>
		{#if loadError}
			<p
				class="rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-3 text-sm font-medium"
				role="alert"
			>
				{loadError}
			</p>
			<button type="button" class="btn btn-block mt-4" onclick={requestClose}>Close</button>
		{:else}
			<p class="text-xs leading-relaxed text-[var(--ink-soft)]">
				Choose the part of the picture to keep. The sticker is saved as a static image with its longest side at most
				512 px.
			</p>

			<div class="sticker-crop-stage" bind:this={stageEl}>
				{#if objectUrl}
					<div
						class="sticker-crop-box {ready && dispW > 0 ? '' : 'invisible'}"
						style="width: {ready ? dispW : 1}px; height: {ready ? dispH : 1}px;"
					>
						<img
							bind:this={imgEl}
							src={objectUrl}
							alt="Crop preview"
							class="sticker-crop-img"
							draggable="false"
							onload={onImageLoad}
							onerror={onImageError}
						/>
						{#if ready && dispW > 0}
							<!-- Dim everything outside the selected crop rectangle. -->
							<div class="sticker-crop-dim" style="left: 0; top: 0; width: 100%; height: {cropPx.top}px;"></div>
							<div
								class="sticker-crop-dim"
								style="left: 0; top: {cropPx.top + cropPx.height}px; width: 100%; height: {Math.max(0, dispH - cropPx.top - cropPx.height)}px;"
							></div>
							<div
								class="sticker-crop-dim"
								style="left: 0; top: {cropPx.top}px; width: {cropPx.left}px; height: {cropPx.height}px;"
							></div>
							<div
								class="sticker-crop-dim"
								style="left: {cropPx.left + cropPx.width}px; top: {cropPx.top}px; width: {Math.max(0, dispW - cropPx.left - cropPx.width)}px; height: {cropPx.height}px;"
							></div>
							<div
								class="sticker-crop-selection"
								style="left: {cropPx.left}px; top: {cropPx.top}px; width: {cropPx.width}px; height: {cropPx.height}px;"
								role="presentation"
								onpointerdown={(event) => startDrag(event, 'move')}
							>
								<span class="sticker-crop-line-v" style="left: 33.333%;" aria-hidden="true"></span>
								<span class="sticker-crop-line-v" style="left: 66.666%;" aria-hidden="true"></span>
								<span class="sticker-crop-line-h" style="top: 33.333%;" aria-hidden="true"></span>
								<span class="sticker-crop-line-h" style="top: 66.666%;" aria-hidden="true"></span>
								<button
									type="button"
									class="sticker-crop-handle sticker-crop-handle-nw"
									aria-label="Resize crop from top left"
									tabindex="-1"
									onpointerdown={(event) => {
										event.stopPropagation();
										startDrag(event, 'nw');
									}}
								></button>
								<button
									type="button"
									class="sticker-crop-handle sticker-crop-handle-ne"
									aria-label="Resize crop from top right"
									tabindex="-1"
									onpointerdown={(event) => {
										event.stopPropagation();
										startDrag(event, 'ne');
									}}
								></button>
								<button
									type="button"
									class="sticker-crop-handle sticker-crop-handle-sw"
									aria-label="Resize crop from bottom left"
									tabindex="-1"
									onpointerdown={(event) => {
										event.stopPropagation();
										startDrag(event, 'sw');
									}}
								></button>
								<button
									type="button"
									class="sticker-crop-handle sticker-crop-handle-se"
									aria-label="Resize crop from bottom right"
									tabindex="-1"
									onpointerdown={(event) => {
										event.stopPropagation();
										startDrag(event, 'se');
									}}
								></button>
							</div>
						{/if}
					</div>
				{/if}
				{#if !ready}
					<span class="sticker-crop-loading" role="status" aria-label="Loading image">
						<span
							class="inline-block h-5 w-5 animate-spin rounded-full border-[3px] border-[var(--ink-soft)] border-t-transparent"
							aria-hidden="true"
						></span>
					</span>
				{/if}
			</div>

			<div class="mt-1.5 flex items-start justify-between gap-2 text-[11px] leading-snug text-[var(--ink-soft)]">
				<span>Drag the corners to resize the crop zone · drag inside to move it.</span>
				<button
					type="button"
					class="shrink-0 font-semibold text-[var(--ink)] underline underline-offset-2 disabled:opacity-50"
					disabled={saving || !ready}
					onclick={resetCrop}
				>
					Reset
				</button>
			</div>

			{#if saveError}
				<p
					class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
					role="alert"
				>
					{saveError}
				</p>
			{/if}

			{#if saving && savePercent !== null}
				<UploadProgressBar
					percent={savePercent}
					label="Saving sticker"
					tone="bg-[var(--mint)]"
					testid="sticker-upload"
					class="mt-3"
				/>
			{/if}
			<div class="mt-3 flex gap-2">
				<button type="button" class="btn flex-1" disabled={saving} onclick={requestClose}>Cancel</button>
				<button
					type="button"
					class="btn btn-primary flex-1"
					data-sticker-save
					disabled={saving || !ready}
					onclick={() => void saveSticker()}
				>
					{#if saving}
						<span
							class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
							aria-hidden="true"
						></span>
						{savePercent !== null ? `Saving… ${savePercent}%` : 'Saving…'}
					{:else}
						<Icon name="check" size={17} /> Save sticker
					{/if}
				</button>
			</div>
		{/if}
	</div>
</Sheet>

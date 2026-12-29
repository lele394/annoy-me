<script lang="ts">
	import { onDestroy } from 'svelte';
	import { errorMessage } from '#lib/client/api.ts';
	import { stickerStore } from '#lib/client/stickers.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import type { Sticker } from '#lib/shared/types.ts';
	import Icon from './Icon.svelte';

	interface Props {
		/** True while a message/sticker is sending or recording: taps are ignored and tiles dim. */
		busy?: boolean;
		onsend: (sticker: Sticker) => void | Promise<void>;
		onadd: () => void;
		onclose: () => void;
	}

	let { busy = false, onsend, onadd, onclose }: Props = $props();

	const LONG_PRESS_MS = 520;
	const MOVE_CANCEL_PX = 10;

	let pinningId = $state<string | null>(null);
	let press: { id: string; pointerId: number; startX: number; startY: number; timer: number } | null =
		null;
	/** After a long press the release must not also send the sticker. */
	let suppressClick: { id: string; until: number } = { id: '', until: 0 };

	function detachPressListeners(): void {
		window.removeEventListener('pointermove', onPressMove);
		window.removeEventListener('pointerup', onPressEnd);
		window.removeEventListener('pointercancel', onPressEnd);
	}

	function clearPress(): void {
		if (press) window.clearTimeout(press.timer);
		detachPressListeners();
		press = null;
	}

	async function togglePin(sticker: Sticker): Promise<void> {
		if (pinningId) return;
		const wasPinned = sticker.pinnedAt !== null;
		pinningId = sticker.id;
		try {
			await stickerStore.togglePin(sticker.id);
			toasts.show(wasPinned ? 'Sticker unpinned' : 'Sticker pinned to the top', 'success');
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't update that sticker."), 'error');
		} finally {
			pinningId = null;
		}
	}

	function onPressMove(event: PointerEvent): void {
		if (!press || event.pointerId !== press.pointerId) return;
		if (Math.hypot(event.clientX - press.startX, event.clientY - press.startY) > MOVE_CANCEL_PX) {
			clearPress();
		}
	}

	function onPressEnd(event: PointerEvent): void {
		if (press && event.pointerId === press.pointerId) clearPress();
	}

	function startPress(event: PointerEvent, sticker: Sticker): void {
		if (!event.isPrimary) return;
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		if (busy || pinningId || !stickerStore.urlFor(sticker.id)) return;
		clearPress();
		const p = {
			id: sticker.id,
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			timer: 0
		};
		p.timer = window.setTimeout(() => {
			if (press !== p) return;
			detachPressListeners();
			press = null;
			suppressClick = { id: sticker.id, until: performance.now() + 700 };
			try {
				navigator.vibrate?.(8);
			} catch {
				// haptics are best-effort
			}
			void togglePin(sticker);
		}, LONG_PRESS_MS);
		press = p;
		window.addEventListener('pointermove', onPressMove);
		window.addEventListener('pointerup', onPressEnd);
		window.addEventListener('pointercancel', onPressEnd);
	}

	function onTileClick(event: MouseEvent, sticker: Sticker): void {
		clearPress();
		if (suppressClick.id === sticker.id) {
			const suppressed = performance.now() <= suppressClick.until;
			suppressClick = { id: '', until: 0 };
			if (suppressed) {
				event.preventDefault();
				return;
			}
		}
		if (busy || pinningId || !stickerStore.urlFor(sticker.id)) return;
		void onsend(sticker);
	}

	function onTileContextMenu(event: MouseEvent, sticker: Sticker): void {
		event.preventDefault();
		if (busy || pinningId) return;
		clearPress();
		suppressClick = { id: sticker.id, until: performance.now() + 700 };
		void togglePin(sticker);
	}

	onDestroy(clearPress);
</script>

<div
	class="sticker-panel rounded-[20px] border-2 border-[var(--pop-border)] bg-[var(--card)] p-2 shadow-[3px_3px_0_0_var(--pop-shadow)]"
	data-sticker-panel
>
	<div class="flex items-center justify-between gap-2 px-1 pb-1.5">
		<div class="min-w-0">
			<p class="eyebrow text-[10px] leading-none">Stickers</p>
			<p class="mt-1 truncate text-[11px] leading-none text-[var(--ink-soft)]">
				Tap to send · hold to pin
			</p>
		</div>
		<div class="flex shrink-0 items-center gap-0.5">
			{#if stickerStore.syncing}
				<span
					class="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-[var(--ink-soft)] border-t-transparent"
					aria-label="Refreshing stickers"
					role="status"
				></span>
			{/if}
			<button
				type="button"
				class="icon-btn !h-8 !w-8 !rounded-[11px]"
				aria-label="Close stickers"
				title="Close stickers"
				onclick={onclose}
			>
				<Icon name="x" size={15} />
			</button>
		</div>
	</div>

	<div class="sticker-panel-scroll">
		<div class="sticker-grid" role="group" aria-label="Your stickers">
			<!-- Always first: add a new sticker from the device gallery. -->
			<button
				type="button"
				class="sticker-tile sticker-tile-add"
				aria-label="Add sticker"
				title="Add sticker"
				data-sticker-add
				onclick={onadd}
			>
				<Icon name="plus" size={24} />
			</button>

			{#if stickerStore.stickers.length === 0}
				<div class="sticker-panel-empty">
					{#if !stickerStore.loaded}
						<span class="flex items-center gap-2">
							<span class="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-[var(--ink-soft)] border-t-transparent" aria-hidden="true"></span>
							Loading stickers…
						</span>
					{:else if stickerStore.error}
						<span>{stickerStore.error}</span>
						<button
							type="button"
							class="font-semibold text-[var(--ink)] underline underline-offset-2"
							onclick={() => void stickerStore.refresh()}
						>
							Try again
						</button>
					{:else}
						<span>No stickers yet — tap + to turn a picture into a sticker.</span>
					{/if}
				</div>
			{:else}
				{#each stickerStore.stickers as sticker (sticker.id)}
					{const url = $derived(stickerStore.urlFor(sticker.id))}
					{const pinned = $derived(sticker.pinnedAt !== null)}
					<button
						type="button"
						class="sticker-tile sticker-tile-image {pinned ? 'sticker-tile-pinned' : ''}"
						aria-label={pinned ? 'Send pinned sticker (hold to unpin)' : 'Send sticker (hold to pin)'}
						title={pinned ? 'Hold to unpin' : 'Hold to pin'}
						data-sticker-id={sticker.id}
						data-sticker-pinned={pinned ? 'true' : undefined}
						disabled={busy || !url}
						onpointerdown={(event) => startPress(event, sticker)}
						oncontextmenu={(event) => onTileContextMenu(event, sticker)}
						onclick={(event) => onTileClick(event, sticker)}
					>
						{#if url}
							<img src={url} alt="" class="sticker-tile-img" draggable="false" />
						{:else}
							<span class="skeleton h-full w-full !rounded-[11px]" aria-hidden="true"></span>
						{/if}
						{#if pinned}
							<span class="sticker-pin-badge" aria-hidden="true">
								<Icon name="pin" size={11} />
							</span>
						{/if}
					</button>
				{/each}
			{/if}
		</div>
	</div>
</div>

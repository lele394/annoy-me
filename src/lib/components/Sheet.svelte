<script lang="ts" module>
	// Number of sheets currently open (nested sheets keep the page scroll locked until the last
	// one closes).
	let openSheetCount = 0;
</script>

<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import { SHEET_ENTRY_KEY, trackSheetHistoryPop } from '#lib/client/sheet-history.ts';
	import Icon from './Icon.svelte';

	interface Props {
		open: boolean;
		title?: string;
		onclose: () => void;
		children: Snippet;
	}

	let { open, title = '', onclose, children }: Props = $props();
	let panel = $state<HTMLDivElement | undefined>(undefined);
	let wasOpen = false;
	let lastFocused: HTMLElement | null = null;
	/** Id of the history entry pushed for this open sheet (null when not open / already popped). */
	let sheetEntryId: string | null = null;
	let viewportRaf = 0;

	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.stopPropagation();
			onclose();
		}
	}

	/** `html.sheet-open` lifts fixed shells (e.g. the Draw studio) above the nav dock while a sheet is open. */
	function syncOpenClass(): void {
		if (typeof document === 'undefined') return;
		document.documentElement.classList.toggle('sheet-open', openSheetCount > 0);
	}

	function clearSheetViewportVars(): void {
		if (typeof document === 'undefined') return;
		const root = document.documentElement;
		for (const name of ['--sheet-vv-height', '--sheet-vv-top', '--sheet-vv-left', '--sheet-vv-width']) {
			root.style.removeProperty(name);
		}
		root.classList.remove('sheet-keyboard-open');
	}

	/**
	 * Pin the sheet backdrop to the *visual* viewport. On phones the on-screen keyboard (or pinch
	 * zoom) shrinks `visualViewport` while `position: fixed; inset: 0` stays glued to the layout
	 * viewport, which used to leave the bottom sheet — e.g. Chat's Edit message prompt — underneath
	 * the keyboard. Updating `--sheet-vv-*` on every resize/pan keeps the panel just above the
	 * keyboard; the panel's max-height follows `--sheet-vv-height` so it can scroll inside the
	 * remaining space instead of overflowing above the screen.
	 */
	function syncSheetViewport(): void {
		if (typeof window === 'undefined') return;
		const root = document.documentElement;
		const vv = window.visualViewport;
		const layoutH = Math.round(window.innerHeight || root.clientHeight || 0);
		const height = Math.max(1, Math.round(vv?.height ?? layoutH));
		const top = Math.max(0, Math.round(vv?.offsetTop ?? 0));
		const width = Math.max(1, Math.round(vv?.width ?? window.innerWidth ?? root.clientWidth));
		const left = Math.max(0, Math.round(vv?.offsetLeft ?? 0));
		root.style.setProperty('--sheet-vv-height', `${height}px`);
		root.style.setProperty('--sheet-vv-top', `${top}px`);
		root.style.setProperty('--sheet-vv-left', `${left}px`);
		root.style.setProperty('--sheet-vv-width', `${width}px`);
		// Keyboard open (a large visual-viewport shrink) or a short/landscape viewport: tighten the
		// sheet paddings a little so an input plus its action buttons fit above the keyboard.
		const compact = height < 560 || (layoutH > 0 && layoutH - height > 80);
		root.classList.toggle('sheet-keyboard-open', compact);
	}

	function onSheetViewportChange(): void {
		if (viewportRaf) return;
		viewportRaf = requestAnimationFrame(() => {
			viewportRaf = 0;
			syncSheetViewport();
		});
	}

	function startSheetViewportTracking(): void {
		if (typeof window === 'undefined') return;
		window.addEventListener('resize', onSheetViewportChange);
		window.visualViewport?.addEventListener('resize', onSheetViewportChange);
		window.visualViewport?.addEventListener('scroll', onSheetViewportChange);
		syncSheetViewport();
		// The keyboard can still be animating open when the sheet mounts: re-measure next frame too.
		onSheetViewportChange();
	}

	function stopSheetViewportTracking(): void {
		if (typeof window === 'undefined') return;
		window.removeEventListener('resize', onSheetViewportChange);
		window.visualViewport?.removeEventListener('resize', onSheetViewportChange);
		window.visualViewport?.removeEventListener('scroll', onSheetViewportChange);
		if (viewportRaf) {
			cancelAnimationFrame(viewportRaf);
			viewportRaf = 0;
		}
		if (openSheetCount === 0) clearSheetViewportVars();
	}

	/** Push a same-URL history entry (keeping SvelteKit's own state) so Back lands on it. */
	function pushSheetEntry(): void {
		const id = `sheet-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
		const current = history.state;
		const nextState =
			current && typeof current === 'object' ? { ...(current as Record<string, unknown>) } : {};
		nextState[SHEET_ENTRY_KEY] = id;
		sheetEntryId = id;
		history.pushState(nextState, '', location.href);
	}

	/** Remove this sheet's history entry when it closes normally (X, backdrop, Escape, parent). */
	function releaseSheetEntry(): void {
		if (!sheetEntryId) return;
		const id = sheetEntryId;
		sheetEntryId = null;
		const state = history.state as Record<string, unknown> | null;
		// Only pop it if it is still the current entry (a SvelteKit navigation may have replaced it).
		if (state && state[SHEET_ENTRY_KEY] === id) {
			trackSheetHistoryPop();
			history.back();
		}
	}

	/** Browser / phone Back while this sheet is open: close the sheet, keep the page. */
	async function onPopState(): Promise<void> {
		if (!sheetEntryId) return;
		const state = history.state as Record<string, unknown> | null;
		if (state && state[SHEET_ENTRY_KEY] === sheetEntryId) return; // our entry is still active
		sheetEntryId = null; // the browser already popped it — don't touch history again
		onclose();
		await tick();
		// Some sheets refuse to close while busy (saving/uploading): put the guard back so the
		// next Back press is caught too.
		if (open && wasOpen && !sheetEntryId) pushSheetEntry();
	}

	$effect(() => {
		if (typeof document === 'undefined') return;
		if (open && !wasOpen) {
			wasOpen = true;
			openSheetCount += 1;
			syncOpenClass();
			lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			document.body.style.overflow = 'hidden';
			window.addEventListener('keydown', onKeydown);
			window.addEventListener('popstate', onPopState);
			startSheetViewportTracking();
			pushSheetEntry();
			queueMicrotask(() => panel?.focus());
		} else if (!open && wasOpen) {
			wasOpen = false;
			openSheetCount = Math.max(0, openSheetCount - 1);
			if (openSheetCount === 0) document.body.style.overflow = '';
			syncOpenClass();
			window.removeEventListener('keydown', onKeydown);
			window.removeEventListener('popstate', onPopState);
			stopSheetViewportTracking();
			releaseSheetEntry();
			lastFocused?.focus?.();
		}
	});

	$effect(() => {
		return () => {
			if (typeof document !== 'undefined') {
				if (wasOpen) {
					openSheetCount = Math.max(0, openSheetCount - 1);
					wasOpen = false;
				}
				if (openSheetCount === 0) document.body.style.overflow = '';
				syncOpenClass();
				window.removeEventListener('keydown', onKeydown);
				window.removeEventListener('popstate', onPopState);
				stopSheetViewportTracking();
				releaseSheetEntry();
			}
		};
	});
</script>

{#if open}
	<div
		class="sheet-backdrop"
		role="presentation"
		onclick={(event) => {
			if (event.target === event.currentTarget) onclose();
		}}
	>
		<div
			class="sheet-panel"
			role="dialog"
			aria-modal="true"
			aria-label={title || 'Dialog'}
			tabindex="-1"
			bind:this={panel}
		>
			<div class="sheet-grip"></div>
			<div class="mb-3 flex items-center justify-between gap-3">
				<h2 class="font-display text-xl">{title}</h2>
				<button type="button" class="icon-btn" aria-label="Close" onclick={onclose}>
					<Icon name="x" />
				</button>
			</div>
			{@render children()}
		</div>
	</div>
{/if}

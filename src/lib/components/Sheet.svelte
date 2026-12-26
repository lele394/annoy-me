<script lang="ts">
	import type { Snippet } from 'svelte';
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

	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.stopPropagation();
			onclose();
		}
	}

	$effect(() => {
		if (typeof document === 'undefined') return;
		if (open && !wasOpen) {
			wasOpen = true;
			lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			document.body.style.overflow = 'hidden';
			window.addEventListener('keydown', onKeydown);
			queueMicrotask(() => panel?.focus());
		} else if (!open && wasOpen) {
			wasOpen = false;
			document.body.style.overflow = '';
			window.removeEventListener('keydown', onKeydown);
			lastFocused?.focus?.();
		}
	});

	$effect(() => {
		return () => {
			if (typeof document !== 'undefined') {
				document.body.style.overflow = '';
				window.removeEventListener('keydown', onKeydown);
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

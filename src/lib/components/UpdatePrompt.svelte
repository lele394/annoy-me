<script lang="ts">
	import { update } from '#lib/client/update.svelte.ts';
	import Icon from './Icon.svelte';
</script>

<!-- "New version ready" banner: shown after a new service worker takes over this open page. -->
{#if update.ready}
	<div
		class="pointer-events-none fixed inset-x-0 z-[70] flex justify-center px-4"
		style="bottom: calc(92px + env(safe-area-inset-bottom))"
		role="status"
		aria-live="polite"
	>
		<div
			class="card-pop-sm toast-in pointer-events-auto flex max-w-[min(92vw,480px)] items-center gap-2.5 bg-[var(--butter-soft)] py-2 pl-2.5 pr-1.5"
		>
			<span
				class="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] border-2 border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)]"
				aria-hidden="true"
			>
				<Icon name="refresh" size={18} />
			</span>
			<p class="font-display text-[15px] font-semibold leading-tight">A new version is ready</p>
			<button type="button" class="btn btn-sm btn-primary shrink-0" onclick={() => update.reload()}>
				Reload
			</button>
			<button
				type="button"
				class="icon-btn shrink-0"
				aria-label="Dismiss update notice"
				onclick={() => update.dismiss()}
			>
				<Icon name="x" size={16} />
			</button>
		</div>
	</div>
{/if}

<script lang="ts">
	import { toasts } from '#lib/client/toast.svelte.ts';
	import Icon from './Icon.svelte';
</script>

<div
	class="pointer-events-none fixed inset-x-0 top-0 z-[80] flex flex-col items-center gap-2 px-4"
	style="padding-top: calc(12px + env(safe-area-inset-top))"
	aria-live="polite"
	aria-atomic="false"
>
	{#each toasts.items as toast (toast.id)}
		<div class="toast" role="status">
			{#if toast.tone === 'error'}
				<span class="flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--cherry)] text-[var(--on-accent)]">
					<Icon name="alert" size={14} />
				</span>
			{:else if toast.tone === 'success'}
				<span class="flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--mint)] text-[var(--on-accent)]">
					<Icon name="check" size={14} />
				</span>
			{/if}
			<span>{toast.text}</span>
		</div>
	{/each}
</div>

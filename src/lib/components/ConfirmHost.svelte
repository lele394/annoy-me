<script lang="ts">
	import { onMount } from 'svelte';
	import { answerConfirm, subscribeConfirm, type ConfirmRequest } from '#lib/client/confirm.ts';
	import Sheet from './Sheet.svelte';

	let current = $state<ConfirmRequest | null>(null);

	onMount(() => subscribeConfirm((request) => (current = request)));

	function answer(confirmed: boolean): void {
		if (current) answerConfirm(current.id, confirmed);
	}
</script>

<!-- One app-wide confirm sheet: any page can call `confirmAction({...})` and await the answer. -->
<Sheet open={current !== null} title={current?.title ?? 'Are you sure?'} onclose={() => answer(false)}>
	{#if current}
		<p class="text-sm leading-relaxed text-[var(--ink-soft)]" data-confirm-message>{current.message}</p>
		<div class="mt-5 flex gap-2">
			<button type="button" class="btn btn-quiet flex-1" onclick={() => answer(false)} data-confirm-cancel>
				{current.cancelLabel ?? 'Cancel'}
			</button>
			<button
				type="button"
				class="btn flex-1 {current.tone === 'danger' ? 'btn-danger' : 'btn-primary'}"
				onclick={() => answer(true)}
				data-confirm-ok
			>
				{current.confirmLabel ?? 'Confirm'}
			</button>
		</div>
	{/if}
</Sheet>

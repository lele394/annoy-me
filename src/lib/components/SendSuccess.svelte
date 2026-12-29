<script lang="ts">
	import Icon from './Icon.svelte';

	interface Props {
		/** e.g. "Doodle sent", "Picture sent", "Doodle queued". */
		label: string;
		/** True when the item was saved to the offline send queue instead of sent immediately. */
		queued?: boolean;
		/** Reset the page's composer and stay on the same kind. */
		onanother?: () => void;
	}

	let { label, queued = false, onanother }: Props = $props();
</script>

<!-- In-page confirmation shown after a send (or after queueing it while offline). -->
<section
	class="card-pop mt-5 flex flex-col items-center gap-3 px-5 py-7 text-center"
	role="status"
	aria-live="polite"
	data-send-success={queued ? 'queued' : 'sent'}
>
	<span
		class="flex h-14 w-14 items-center justify-center rounded-[18px] border-2 border-[var(--pop-border)] {queued
			? 'bg-[var(--butter)]'
			: 'bg-[var(--mint)]'} text-[var(--on-accent)] shadow-[3px_3px_0_0_var(--pop-shadow)]"
		aria-hidden="true"
	>
		<Icon name={queued ? 'clock' : 'check'} size={26} />
	</span>
	<div>
		<p class="font-display text-[22px] leading-tight">{label}</p>
		<p class="mt-1 text-sm leading-relaxed text-[var(--ink-soft)]">
			{#if queued}
				Saved on this device — it sends automatically when you're back online.
			{:else}
				It's waiting in your shared thread on Home.
			{/if}
		</p>
	</div>
	<div class="mt-2 flex w-full flex-col gap-2">
		{#if onanother}
			<button type="button" class="btn btn-primary btn-block" onclick={onanother}>
				<Icon name="plus" size={18} /> Send another
			</button>
		{/if}
		{#if queued}
			<a href="/send#send-queue" class="btn btn-block">
				<Icon name="clock" size={18} /> View send queue
			</a>
		{:else}
			<a href="/" class="btn btn-block {onanother ? '' : 'btn-primary'}">
				<Icon name="inbox" size={18} /> Open Home
			</a>
		{/if}
	</div>
</section>

<script lang="ts">
	import Icon from './Icon.svelte';

	interface Props {
		/** e.g. "Doodle sent", "Picture sent", "Video sent". */
		label: string;
		/** Reset the page's composer and stay on the same kind. */
		onanother?: () => void;
	}

	let { label, onanother }: Props = $props();
</script>

<!-- In-page confirmation shown after a successful send (replaces the old sheet + toast-only close). -->
<section class="card-pop mt-5 flex flex-col items-center gap-3 px-5 py-7 text-center" role="status" aria-live="polite">
	<span
		class="flex h-14 w-14 items-center justify-center rounded-[18px] border-2 border-[var(--pop-border)] bg-[var(--mint)] text-[var(--on-accent)] shadow-[3px_3px_0_0_var(--pop-shadow)]"
		aria-hidden="true"
	>
		<Icon name="check" size={26} />
	</span>
	<div>
		<p class="font-display text-[22px] leading-tight">{label}</p>
		<p class="mt-1 text-sm leading-relaxed text-[var(--ink-soft)]">
			It's waiting in your shared thread on Home.
		</p>
	</div>
	<div class="mt-2 flex w-full flex-col gap-2">
		{#if onanother}
			<button type="button" class="btn btn-primary btn-block" onclick={onanother}>
				<Icon name="plus" size={18} /> Send another
			</button>
		{/if}
		<a href="/" class="btn btn-block {onanother ? '' : 'btn-primary'}">
			<Icon name="inbox" size={18} /> Open Home
		</a>
	</div>
</section>

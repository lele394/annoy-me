<script lang="ts">
	import { SILENT_NOTES_ENABLED } from '#lib/shared/constants.ts';
	import SendKindHeader from '#lib/components/SendKindHeader.svelte';
	import TextSend from '#lib/components/TextSend.svelte';
</script>

<svelte:head>
	<title>Quiet note · Annoy Me</title>
</svelte:head>

<main class="screen page-pad">
	<SendKindHeader kind="silent" />
	{#if SILENT_NOTES_ENABLED}
		<TextSend mode="silent" />
	{:else}
		<div class="card-pop mt-5 p-5 text-center">
			<p class="font-display text-[19px] leading-tight">Quiet notes are off</p>
			<p class="mt-1 text-sm leading-relaxed text-[var(--ink-soft)]">
				Quiet notes are hidden right now. Send a Notify to buzz their phone instead.
			</p>
			<a href="/send/notify" class="btn btn-primary btn-block mt-4">Send a Notify</a>
		</div>
	{/if}
</main>

<script lang="ts">
	import SendKindHeader from '#lib/components/SendKindHeader.svelte';
	import TextSend from '#lib/components/TextSend.svelte';
</script>

<svelte:head>
	<title>Notify · Annoy Me</title>
</svelte:head>

<main class="screen page-pad">
	<SendKindHeader kind="notify" />
	<TextSend mode="notify" />
</main>

<script lang="ts">
	import SendKindHeader from '#lib/components/SendKindHeader.svelte';
	import VoiceSend from '#lib/components/VoiceSend.svelte';
</script>

<svelte:head>
	<title>Voice · Annoy Me</title>
</svelte:head>

<main class="screen page-pad">
	<SendKindHeader kind="voice" />
	<VoiceSend />
</main>

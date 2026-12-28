<script lang="ts">
	import SendKindHeader from '#lib/components/SendKindHeader.svelte';
	import PictureSend from '#lib/components/PictureSend.svelte';
</script>

<svelte:head>
	<title>Picture · Annoy Me</title>
</svelte:head>

<main class="screen page-pad">
	<SendKindHeader kind="picture" />
	<PictureSend />
</main>

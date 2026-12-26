<script lang="ts">
	import { page } from '$app/state';
	import Pip from '#lib/components/Pip.svelte';
</script>

<svelte:head>
	<title>Oops · Annoy Me</title>
</svelte:head>

<main class="screen flex min-h-dvh flex-col justify-center py-10 text-center">
	<div class="flex justify-center"><Pip size={124} pose="sleepy" /></div>
	<h1 class="mt-3 text-[30px] leading-tight">
		{page.status === 404 ? 'Lost, are we?' : 'Something went sideways'}
	</h1>
	<p class="mx-auto mt-2 max-w-[300px] text-sm leading-relaxed text-[var(--ink-soft)]">
		{page.status === 404
			? "This page doesn't exist. Maybe Pip doodled over it."
			: 'An unexpected error happened. Give it another try in a moment.'}
	</p>
	<a class="btn btn-primary mt-5 self-center" href="/">Take me home</a>
</main>

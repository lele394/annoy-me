<script lang="ts">
	// Sent is merged into the shared Home thread (everything from both sides lives there).
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';

	onMount(() => {
		void goto('/', { replace: true });
	});
</script>

<main class="screen flex min-h-dvh items-center justify-center">
	<p class="text-sm text-[var(--ink-soft)]">Opening your messages…</p>
</main>

<script lang="ts">
	// The inbox is merged into the shared Home thread. Keep this route as a redirect so old
	// links and notifications like /inbox?m=42 still open the right message.
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';

	onMount(() => {
		const m = page.url.searchParams.get('m');
		void goto(m ? `/?m=${encodeURIComponent(m)}` : '/', { replace: true });
	});
</script>

<main class="screen flex min-h-dvh items-center justify-center">
	<p class="text-sm text-[var(--ink-soft)]">Opening your messages…</p>
</main>

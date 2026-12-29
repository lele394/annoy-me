<script lang="ts">
	// Reusable offline callout for Send pages (and anywhere else an action cannot be queued).
	import { online } from '#lib/client/online.svelte.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { OFFLINE_SEND_HINT, OFFLINE_SEND_MESSAGE } from '#lib/shared/offline.ts';
	import Icon from './Icon.svelte';

	interface Props {
		title?: string;
		/** Defaults to the Send explanation; pass a custom line for other blocks. */
		body?: string;
		/** Show the "Chat still queues" hint (default true). */
		chatHint?: boolean;
		class?: string;
	}

	let {
		title = "You're offline — sends are queued",
		body = OFFLINE_SEND_MESSAGE,
		chatHint = true,
		class: className = ''
	}: Props = $props();

	let offline = $derived(online.offline || session.offline || session.readOnly);
</script>

{#if offline}
	<div
		class="flex items-start gap-3 rounded-[18px] border-2 border-[var(--pop-border)] bg-[var(--butter-soft)] px-3.5 py-3 shadow-[2px_2px_0_0_var(--pop-shadow)] {className}"
		role="status"
		data-offline-notice
	>
		<span
			class="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)]"
			aria-hidden="true"
		>
			<Icon name="wifi-off" size={18} />
		</span>
		<div class="min-w-0 text-sm leading-relaxed">
			<p class="font-display text-[15px] font-semibold leading-tight">{title}</p>
			<p class="mt-1 text-[var(--ink-soft)]">{body}</p>
			{#if chatHint}
				<p class="mt-1 text-xs leading-relaxed text-[var(--ink-soft)]">{OFFLINE_SEND_HINT}</p>
			{/if}
		</div>
	</div>
{/if}

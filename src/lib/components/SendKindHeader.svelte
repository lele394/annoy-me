<script lang="ts">
	import { session } from '#lib/client/session.svelte.ts';
	import { SILENT_NOTES_ENABLED } from '#lib/shared/constants.ts';
	import {
		SEND_KINDS,
		availableSendKinds,
		type SendKind
	} from '#lib/client/send-kinds.ts';
	import Icon from './Icon.svelte';
	import OfflineNotice from './OfflineNotice.svelte';

	interface Props {
		/** Active kind; "silent" resolves to the "Quiet note" entry. */
		kind: SendKind;
	}

	let { kind }: Props = $props();

	let config = $derived(session.me?.config);
	let current = $derived(SEND_KINDS.find((item) => item.id === kind) ?? SEND_KINDS[0]);
	let tabs = $derived(
		availableSendKinds({
			drawingEnabled: Boolean(config?.drawingEnabled),
			silentEnabled: SILENT_NOTES_ENABLED
		})
	);
</script>

<!--
	Header for the non-canvas Send pages (Notify / Picture / Voice / Quiet): a back link to the Send
	hub, the page title with its coloured sticker badge, and a real-link kind switcher (each kind is
	its own page — no tabs inside a popup).
-->
<header class="pt-1">
	<a
		href="/send"
		class="inline-flex min-h-10 items-center gap-0.5 rounded-full pr-3 font-display text-sm font-semibold text-[var(--ink-soft)] hover:text-[var(--ink)]"
	>
		<Icon name="chevron-left" size={18} /> Send
	</a>
	<div class="mt-1 flex items-start justify-between gap-3">
		<div class="min-w-0">
			<p class="eyebrow">send something</p>
			<h1 class="mt-1 text-[30px] leading-none">{current.label}</h1>
		</div>
		<span
			class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[15px] border-2 border-[var(--pop-border)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
			style="background: {current.bg};"
			aria-hidden="true"
		>
			<Icon name={current.icon} size={22} />
		</span>
	</div>

	<nav class="mt-4 flex items-stretch gap-1.5" aria-label="Kind of message">
		{#each tabs as item (item.id)}
			{const active = $derived(item.id === kind)}
			<a
				href={item.href}
				aria-current={active ? 'page' : undefined}
				class="flex min-h-[50px] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-[16px] border-2 px-0.5 py-2 font-display text-[11px] font-semibold leading-none transition-transform active:scale-[0.98] min-[360px]:text-[12px] {active
					? 'border-[var(--pop-border)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
					: 'border-[var(--hairline)] bg-[var(--card)] text-[var(--ink-soft)]'}"
				style={active ? `background:${item.bg}; color: var(--on-accent);` : ''}
			>
				<Icon name={item.icon} size={18} />
				{item.tabLabel}
			</a>
		{/each}
	</nav>
	<OfflineNotice class="mt-3" />
</header>

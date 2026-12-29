<script lang="ts">
	import { session } from '#lib/client/session.svelte.ts';
	import { DEFAULT_ACCENTS, resolveAccentColor } from '#lib/shared/accents.ts';
	import { SILENT_NOTES_ENABLED } from '#lib/shared/constants.ts';
	import { availableSendKinds } from '#lib/client/send-kinds.ts';
	import { sendState } from '#lib/client/send-state.svelte.ts';
	import Icon from '#lib/components/Icon.svelte';
	import OfflineNotice from '#lib/components/OfflineNotice.svelte';
	import Pip from '#lib/components/Pip.svelte';
	import SendQueue from '#lib/components/SendQueue.svelte';
	import type { Role } from '#lib/shared/types.ts';

	let me = $derived(session.me);
	let config = $derived(me?.config);
	let myRole = $derived<Role>(me?.user.role ?? 'owner');
	let otherRole = $derived<Role>(myRole === 'owner' ? 'partner' : 'owner');
	let otherName = $derived(me?.partner && me.partner.claimed ? me.partner.displayName : 'your person');
	let otherColor = $derived(
		me?.partner?.accentColor ?? resolveAccentColor(otherRole, DEFAULT_ACCENTS[otherRole])
	);
	// Each card is a real page under /send/… (no composer popup); Draw hides when disabled and
	// Quiet note stays behind SILENT_NOTES_ENABLED.
	let cards = $derived(
		availableSendKinds({
			drawingEnabled: Boolean(config?.drawingEnabled),
			silentEnabled: SILENT_NOTES_ENABLED
		})
	);
</script>

<svelte:head>
	<title>Send · Annoy Me</title>
</svelte:head>

<main class="screen page-pad">
	<header class="flex items-start justify-between gap-3 pt-2">
		<div class="min-w-0">
			<p class="eyebrow">send something</p>
			<h1 class="mt-1 text-[30px] leading-none">Send something</h1>
		</div>
		<span
			class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[15px] border-2 border-[var(--pop-border)] bg-[var(--coral)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
			aria-hidden="true"
		>
			<Icon name="send" size={22} />
		</span>
	</header>
	<p class="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
		Pick a way to annoy <span class="font-semibold" style="color: {otherColor};">{otherName}</span>.
		Everything you send lands in your shared thread on Home.
	</p>

	<OfflineNotice class="mt-4" />

	<!-- queued Send items (prepared offline, or waiting for a retry) with cancel/dismiss -->
	<SendQueue />

	<!-- interaction cards: each one navigates to its own page -->
	<section class="mt-5" aria-labelledby="send-options-heading">
		<h2 id="send-options-heading" class="sr-only">Send interactions</h2>
		<div class="grid grid-cols-2 gap-3">
			{#each cards as card (card.id)}
				<a
					href={card.href}
					class="card-pop flex min-h-[148px] flex-col items-start gap-3 !rounded-[22px] p-4 text-left transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
				>
					<span
						class="flex h-12 w-12 shrink-0 items-center justify-center rounded-[15px] border-2 border-[var(--pop-border)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
						style="background: {card.bg};"
						aria-hidden="true"
					>
						<Icon name={card.icon} size={22} />
					</span>
					<span class="min-w-0">
						<span class="block font-display text-[18px] font-semibold leading-tight">{card.label}</span>
						<span class="mt-1 block text-xs leading-snug text-[var(--ink-soft)]">{card.description}</span>
					</span>
				</a>
			{/each}
		</div>
	</section>

	{#if sendState.lastSentLabel}
		<section class="card-pop-sm mt-4 flex items-center gap-3 p-3.5" aria-live="polite" data-last-sent>
			<span
				class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] {sendState.lastSentQueued
					? 'bg-[var(--butter)]'
					: 'bg-[var(--mint)]'} text-[var(--on-accent)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
				aria-hidden="true"
			>
				<Icon name={sendState.lastSentQueued ? 'clock' : 'check'} size={18} />
			</span>
			<div class="min-w-0 flex-1">
				<p class="font-display text-[15px] leading-tight">{sendState.lastSentLabel}</p>
				<p class="mt-0.5 truncate text-xs text-[var(--ink-soft)]">
					{sendState.lastSentQueued
						? 'Saved to the queue — sends when you’re back online.'
						: "It's waiting in your shared thread."}
				</p>
			</div>
			{#if sendState.lastSentQueued}
				<a href="#send-queue" class="btn btn-sm btn-quiet !min-h-[36px] !px-3">View queue</a>
			{:else}
				<a href="/" class="btn btn-sm btn-quiet !min-h-[36px] !px-3">Open Home</a>
			{/if}
		</section>
	{/if}

	<!-- small reminder of where things end up -->
	<section class="card-pop-sm mt-4 flex items-start gap-3 p-4">
		<Pip size={48} pose="happy" soft />
		<div class="min-w-0">
			<p class="font-display text-[15px] leading-tight">Straight to the thread</p>
			<p class="mt-1 text-xs leading-relaxed text-[var(--ink-soft)]">
				Messages, pictures, doodles and voice notes you send here show up in the shared thread on
				Home. Photos, videos and voice notes also join your History timeline.
			</p>
		</div>
	</section>
</main>

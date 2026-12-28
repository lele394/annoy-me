<script lang="ts">
	import { session } from '#lib/client/session.svelte.ts';
	import { DEFAULT_ACCENTS, resolveAccentColor } from '#lib/shared/accents.ts';
	import { SILENT_NOTES_ENABLED } from '#lib/shared/constants.ts';
	import Composer from '#lib/components/Composer.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Pip from '#lib/components/Pip.svelte';
	import type { Message, Role } from '#lib/shared/types.ts';

	type ComposeKind = 'silent' | 'notify' | 'picture' | 'drawing' | 'voice';

	interface SendCard {
		id: ComposeKind;
		label: string;
		description: string;
		icon: string;
		bg: string;
	}

	// The dedicated Send tab: one place for every interaction. Each card opens the composer sheet
	// on that tab; sent things land in the shared thread on Home.
	const SEND_CARDS: SendCard[] = [
		{
			id: 'notify',
			label: 'Notify',
			description: 'A buzzy message for their phone.',
			icon: 'bell',
			bg: 'var(--coral)'
		},
		{
			id: 'picture',
			label: 'Picture',
			description: 'Photo, camera snap or video.',
			icon: 'image',
			bg: 'var(--sky)'
		},
		{
			id: 'drawing',
			label: 'Draw',
			description: 'Sketch a doodle on a blank canvas.',
			icon: 'pencil',
			bg: 'var(--mint)'
		},
		{
			id: 'voice',
			label: 'Voice',
			description: 'Record a voice note and send it over.',
			icon: 'mic',
			bg: 'var(--butter)'
		},
		// Quiet notes stay hidden behind SILENT_NOTES_ENABLED (same flag as the composer).
		{
			id: 'silent',
			label: 'Quiet note',
			description: 'A note in the thread with no buzz.',
			icon: 'send',
			bg: 'var(--butter)'
		}
	];

	let me = $derived(session.me);
	let config = $derived(me?.config);
	let myRole = $derived<Role>(me?.user.role ?? 'owner');
	let otherRole = $derived<Role>(myRole === 'owner' ? 'partner' : 'owner');
	let otherName = $derived(me?.partner && me.partner.claimed ? me.partner.displayName : 'your person');
	let otherColor = $derived(
		me?.partner?.accentColor ?? resolveAccentColor(otherRole, DEFAULT_ACCENTS[otherRole])
	);
	let cards = $derived(
		SEND_CARDS.filter(
			(card) =>
				(card.id !== 'silent' || SILENT_NOTES_ENABLED) &&
				(card.id !== 'drawing' || config?.drawingEnabled)
		)
	);

	let composerOpen = $state(false);
	let composerTab = $state<ComposeKind>('notify');
	let lastSent = $state<Message | null>(null);

	let lastSentLabel = $derived.by(() => {
		if (!lastSent) return '';
		if (lastSent.kind === 'picture') {
			return lastSent.media?.mime.startsWith('video/') ? 'Video sent' : 'Picture sent';
		}
		if (lastSent.kind === 'drawing') return 'Doodle sent';
		if (lastSent.kind === 'voice') return 'Voice sent';
		if (lastSent.kind === 'silent') return 'Quiet note sent';
		return 'Notify sent';
	});

	function openComposer(tab: ComposeKind): void {
		composerTab = tab;
		composerOpen = true;
	}

	function onSent(message: Message): void {
		lastSent = message;
	}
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

	<!-- interaction cards: one per composer tab -->
	<section class="mt-5" aria-labelledby="send-options-heading">
		<h2 id="send-options-heading" class="sr-only">Send interactions</h2>
		<div class="grid grid-cols-2 gap-3">
			{#each cards as card (card.id)}
				<button
					type="button"
					class="card-pop flex min-h-[148px] flex-col items-start gap-3 !rounded-[22px] p-4 text-left transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
					onclick={() => openComposer(card.id)}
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
				</button>
			{/each}
		</div>
	</section>

	{#if lastSent}
		<section class="card-pop-sm mt-4 flex items-center gap-3 p-3.5" aria-live="polite">
			<span
				class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] bg-[var(--mint)] text-[var(--on-accent)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
				aria-hidden="true"
			>
				<Icon name="check" size={18} />
			</span>
			<div class="min-w-0 flex-1">
				<p class="font-display text-[15px] leading-tight">{lastSentLabel}</p>
				<p class="mt-0.5 truncate text-xs text-[var(--ink-soft)]">It's waiting in your shared thread.</p>
			</div>
			<a href="/" class="btn btn-sm btn-quiet !min-h-[36px] !px-3">Open Home</a>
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

{#if composerOpen && config}
	<Composer
		open={composerOpen}
		initialTab={composerTab}
		{config}
		onclose={() => (composerOpen = false)}
		onsent={onSent}
	/>
{/if}

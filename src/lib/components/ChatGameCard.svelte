<script lang="ts">
	// Link card inside a Chat bubble for a mini-game challenge, switch-vote or played-move notice.
	// It stores no board state: the wording is viewer-aware (sender vs recipient) and opening it
	// goes through Home + the server-redacted game snapshot, so each person only ever sees their own
	// board.
	import { getGameModule } from '#lib/shared/games/index.ts';
	import type { ChatGameLink } from '#lib/shared/chat.ts';
	import type { Role } from '#lib/shared/types.ts';
	import Icon from './Icon.svelte';

	interface Props {
		game: ChatGameLink;
		sender: Role;
		viewerRole: Role;
		otherName: string;
		onopen: () => void;
	}

	let { game, sender, viewerRole, otherName, onopen }: Props = $props();

	let mine = $derived(sender === viewerRole);
	// Reminders may be resent by the other person: move wording follows who actually moved.
	let moveIsMine = $derived((game.action === 'move' ? (game.moveRole ?? sender) : sender) === viewerRole);
	let gameModule = $derived(getGameModule(game.gameType));
	let targetModule = $derived(game.targetGameType ? getGameModule(game.targetGameType) : null);
	let icon = $derived(
		game.action === 'vote' && targetModule ? targetModule.icon : (gameModule?.icon ?? 'gamepad')
	);
	let tone = $derived(
		game.action === 'vote' && targetModule
			? targetModule.tone
			: (gameModule?.tone ?? 'bg-[var(--sunken)] text-[var(--ink)]')
	);
	let title = $derived.by(() => {
		if (game.action === 'challenge') {
			return mine
				? `You challenged ${otherName} to ${game.gameTitle}`
				: `${otherName} has challenged you to a game of ${game.gameTitle}`;
		}
		if (game.action === 'move') {
			const summary = game.moveSummary ?? '';
			if (game.moveKind === 'claim') {
				return moveIsMine ? 'You placed your fleet' : `${otherName} placed their fleet`;
			}
			if (game.moveKind === 'shot') {
				return moveIsMine ? `You fired at ${summary}` : `${otherName} fired at ${summary}`;
			}
			if (game.moveKind === 'jump') {
				return moveIsMine ? `You jumped ${summary}` : `${otherName} jumped ${summary}`;
			}
			return moveIsMine ? `You played ${summary}` : `${otherName} played ${summary}`;
		}
		const target = game.targetTitle ?? 'a new game';
		return mine
			? `You offered to switch game to ${target}`
			: `${otherName} has offered to switch game to ${target}`;
	});
	let subtitle = $derived.by(() => {
		if (game.action === 'move') return `${game.gameTitle} · Tap to open the game`;
		if (game.action === 'challenge') return 'Tap to open the game';
		return mine
			? 'Tap to open the game and see the vote'
			: 'Tap to open the game and answer the vote';
	});
	let actionLabel = $derived(game.action === 'vote' ? 'Open vote' : 'Open game');
</script>

<button
	type="button"
	class="chat-game-card mb-1.5"
	data-chat-game-card
	data-chat-game-action={game.action}
	data-chat-game-type={game.gameType}
	aria-label="{title}. {subtitle}."
	onclick={onopen}
>
	<span class="chat-game-icon {tone}" aria-hidden="true">
		<Icon name={icon} size={18} />
	</span>
	<span class="min-w-0 flex-1 text-left">
		<span class="block font-display text-[13.5px] font-semibold leading-snug text-[var(--ink)]">
			{title}
		</span>
		<span class="mt-0.5 block text-[11px] leading-snug text-[var(--ink-soft)]">{subtitle}</span>
	</span>
	<span class="chat-game-open" aria-hidden="true">
		{actionLabel}
		<Icon name="chevron-right" size={13} />
	</span>
</button>

<style>
	.chat-game-card {
		display: flex;
		width: 100%;
		min-width: min(228px, 100%);
		align-items: center;
		gap: 9px;
		padding: 8px 9px;
		border: 2px solid var(--pop-border);
		border-radius: 14px;
		background: color-mix(in srgb, var(--butter) 20%, var(--paper));
		color: var(--ink);
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
		transition:
			transform 90ms ease-out,
			background 120ms ease-out;
	}

	.chat-game-card:hover {
		background: color-mix(in srgb, var(--butter) 32%, var(--paper));
	}

	.chat-game-card:active {
		transform: scale(0.985);
	}

	.chat-game-icon {
		display: inline-flex;
		flex: 0 0 auto;
		width: 34px;
		height: 34px;
		align-items: center;
		justify-content: center;
		border: 2px solid var(--pop-border);
		border-radius: 11px;
		box-shadow: 1px 1px 0 0 var(--pop-shadow);
	}

	.chat-game-open {
		display: inline-flex;
		flex: 0 0 auto;
		align-items: center;
		gap: 2px;
		padding: 4px 7px;
		border: 2px solid var(--pop-border);
		border-radius: 999px;
		background: var(--card);
		box-shadow: 1px 1px 0 0 var(--pop-shadow);
		font-family: var(--font-display);
		font-size: 10.5px;
		font-weight: 600;
		line-height: 1;
		white-space: nowrap;
	}
</style>

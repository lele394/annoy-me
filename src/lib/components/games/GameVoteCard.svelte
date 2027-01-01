<script lang="ts">
	// Open switch-vote card: shown in the Home mini-game widget, the game sheet and the library.
	// The proposer sees "waiting + Cancel offer"; the other person sees Accept / Decline.
	import { getGameModule, type GameVote, type MiniGameSnapshot } from '#lib/shared/games/index.ts';
	import type { Role } from '#lib/shared/types.ts';
	import Icon from '../Icon.svelte';

	interface Props {
		vote: GameVote;
		activeGame: MiniGameSnapshot | null;
		myRole: Role;
		otherName: string;
		busy: boolean;
		offline: boolean;
		onaccept: () => void | Promise<void>;
		ondecline: () => void | Promise<void>;
		oncancel: () => void | Promise<void>;
	}

	let { vote, activeGame, myRole, otherName, busy, offline, onaccept, ondecline, oncancel }: Props =
		$props();

	let mine = $derived(vote.proposer === myRole);
	let activeTitle = $derived(
		activeGame ? (getGameModule(activeGame.gameId)?.title ?? 'the current game') : 'the current game'
	);
	let disabled = $derived(busy || offline);
</script>

<div
	class="game-vote-card{mine ? ' is-mine' : ''}"
	data-vote-card
	data-vote-proposer={vote.proposer}
	data-vote-target={vote.targetGameId}
	role="group"
	aria-label="Switch game vote"
>
	<span class="game-vote-icon" aria-hidden="true">
		<Icon name="rotate" size={17} />
	</span>
	<div class="min-w-0 flex-1">
		{#if mine}
			<p class="font-display text-[15px] leading-tight">
				You offered to switch to <span class="font-semibold">{vote.targetTitle}</span>
			</p>
			<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]" data-vote-status>
				Waiting for {otherName} to accept. {activeTitle} keeps going until then.
			</p>
		{:else}
			<p class="font-display text-[15px] leading-tight">
				{otherName} has offered to switch game to
				<span class="font-semibold">{vote.targetTitle}</span>
			</p>
			<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]" data-vote-status>
				Accept to stop {activeTitle} and start a new {vote.targetTitle} game.
			</p>
		{/if}
		<div class="mt-2 flex flex-wrap gap-2">
			{#if mine}
				<button
					type="button"
					class="btn btn-sm btn-quiet"
					disabled={disabled}
					data-vote-cancel
					onclick={() => void oncancel()}
				>
					Cancel offer
				</button>
			{:else}
				<button
					type="button"
					class="btn btn-sm btn-primary"
					disabled={disabled}
					data-vote-accept
					onclick={() => void onaccept()}
				>
					<Icon name="check" size={15} /> Accept
				</button>
				<button
					type="button"
					class="btn btn-sm btn-quiet"
					disabled={disabled}
					data-vote-decline
					onclick={() => void ondecline()}
				>
					Decline
				</button>
			{/if}
		</div>
		{#if offline}
			<p class="mt-1.5 text-[11px] leading-snug text-[var(--ink-soft)]">
				Voting needs a connection.
			</p>
		{/if}
	</div>
</div>

<style>
	.game-vote-card {
		display: flex;
		align-items: flex-start;
		gap: 10px;
		padding: 11px 12px;
		border: 2px solid var(--pop-border);
		border-radius: 16px;
		background: color-mix(in srgb, var(--butter) 24%, var(--card));
		box-shadow: 2px 2px 0 0 var(--pop-shadow);
	}

	.game-vote-card.is-mine {
		background: var(--sunken);
		border-style: dashed;
		box-shadow: none;
	}

	.game-vote-icon {
		display: inline-flex;
		flex: 0 0 auto;
		width: 34px;
		height: 34px;
		align-items: center;
		justify-content: center;
		border: 2px solid var(--pop-border);
		border-radius: 12px;
		background: var(--butter);
		color: var(--on-accent);
		box-shadow: 1px 1px 0 0 var(--pop-shadow);
	}
</style>

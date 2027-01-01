<script lang="ts">
	// Body of the game sheet: status, always-visible last-move banner, the board, action hint,
	// error/offline notes and Resign / Game library / Done actions.
	import {
		getGameModule,
		otherRole,
		type GameMove,
		type LastMoveDisplay,
		type MiniGameSnapshot
	} from '#lib/shared/games/index.ts';
	import type { Role } from '#lib/shared/types.ts';
	import GameBoard from './GameBoard.svelte';
	import Icon from '../Icon.svelte';

	interface Props {
		game: MiniGameSnapshot;
		myRole: Role;
		otherName: string;
		colors: Record<Role, string>;
		offline: boolean;
		busy: boolean;
		error: string | null;
		onmove: (move: GameMove) => void;
		onresign: () => Promise<void> | void;
		onopenlibrary: () => void;
		onclose: () => void;
	}

	let {
		game,
		myRole,
		otherName,
		colors,
		offline,
		busy,
		error,
		onmove,
		onresign,
		onopenlibrary,
		onclose
	}: Props = $props();

	let other = $derived(otherRole(myRole));
	let module = $derived(getGameModule(game.gameId));
	let names = $derived<Record<Role, string>>({
		owner: myRole === 'owner' ? 'You' : otherName,
		partner: myRole === 'partner' ? 'You' : otherName
	});
	let active = $derived(game.status === 'active');
	let highlight = $derived<LastMoveDisplay>(
		module
			? module.display_last_move(game.state as never)
			: { hasMove: false, role: null, cells: [], description: '', kind: null }
	);
	let canMove = $derived(Boolean(active && module && !busy && module.acceptsMove(game.state as never, myRole)));
	let lastRoleName = $derived(
		highlight.role ? (highlight.role === myRole ? 'You' : otherName) : ''
	);
	let statusLine = $derived.by(() => {
		if (!module) return '';
		if (game.status !== 'active') {
			if (game.winner === null) return 'It’s a draw';
			return game.winner === myRole ? 'You won! 🎉' : `${otherName} won`;
		}
		if (module.statusText) return module.statusText(game.state as never, myRole, names);
		const turn = module.turn(game.state as never);
		if (turn === myRole) return 'Your turn';
		if (turn) return `${otherName}’s turn`;
		return 'Waiting…';
	});
	let actionHint = $derived(
		active && !busy && module?.actionHint ? module.actionHint(game.state as never, myRole, names) : null
	);

	let confirmResign = $state(false);
	let resigning = $state(false);

	$effect(() => {
		// A new game or a finished game resets the inline resign confirmation.
		game.id;
		game.status;
		confirmResign = false;
	});

	async function doResign(): Promise<void> {
		if (resigning || busy || offline) return;
		resigning = true;
		try {
			await onresign();
			confirmResign = false;
		} finally {
			resigning = false;
		}
	}
</script>

{#if module}
	<div class="game-sheet" data-game-sheet data-game-id={game.gameId} data-game-status={game.status}>
		<div class="game-status-row">
			<div class="flex min-w-0 items-center gap-2.5">
				<span
					class="game-status-dot{active ? ' is-active' : ''}"
					style="background: {active
						? canMove
							? colors[myRole]
							: colors[other]
						: 'var(--ink-soft)'};"
					aria-hidden="true"
				></span>
				<div class="min-w-0">
					<p class="font-display text-[17px] leading-tight" data-game-status-line>{statusLine}</p>
				</div>
			</div>
			<div class="flex shrink-0 items-center gap-1.5" aria-hidden="true">
				<span class="game-player-pill" style="background: {colors[myRole]};">You</span>
				<span class="text-[10px] font-semibold text-[var(--ink-soft)]">vs</span>
				<span class="game-player-pill" style="background: {colors[other]};">{otherName}</span>
			</div>
		</div>

		<div
			class="game-last-move{!highlight.hasMove ? ' is-empty' : ''}"
			data-last-move={highlight.hasMove ? highlight.description : ''}
			data-last-move-role={highlight.role ?? ''}
			aria-live="polite"
		>
			<span
				class="game-last-dot"
				style="background: {highlight.role ? colors[highlight.role] : 'var(--ink-soft)'};"
				aria-hidden="true"
			></span>
			<span class="eyebrow shrink-0 text-[10px]">Last move</span>
			{#if highlight.hasMove}
				<span class="min-w-0 truncate text-sm font-semibold" data-last-move-text>
					{lastRoleName} · {highlight.description}
				</span>
			{:else}
				<span class="text-sm text-[var(--ink-soft)]">No moves yet — you’re up first</span>
			{/if}
		</div>

		<div class="mt-3">
			{#key game.id}
				<GameBoard
					{game}
					{myRole}
					{otherName}
					{colors}
					{highlight}
					{canMove}
					{busy}
					{onmove}
				/>
			{/key}
		</div>

		{#if error}
			<p
				class="mt-3 rounded-[12px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3 py-2 text-xs font-medium"
				role="alert"
				data-game-error
			>
				{error}
			</p>
		{/if}

		{#if actionHint && active}
			<p class="mt-2 text-center text-xs leading-snug text-[var(--ink-soft)]" data-game-hint>
				{actionHint}
			</p>
		{/if}

		{#if offline && active}
			<p class="mt-2 text-center text-xs leading-snug text-[var(--ink-soft)]" data-game-offline>
				Games need a connection — your move will go through when you’re back online.
			</p>
		{/if}

		<p class="mt-3 text-[11px] leading-snug text-[var(--ink-soft)]">{module.howTo}</p>

		<div class="mt-3 flex flex-wrap items-center justify-between gap-2">
			{#if active}
				<div class="flex flex-wrap items-center gap-2">
					{#if confirmResign}
						<div class="flex flex-wrap items-center gap-2" data-game-resign-confirm>
							<span class="text-xs leading-snug text-[var(--ink-soft)]">
								End this game? {otherName} wins.
							</span>
							<button
								type="button"
								class="btn btn-sm btn-coral"
								disabled={busy || resigning || offline}
								data-game-resign-yes
								onclick={() => void doResign()}
							>
								{resigning ? 'Ending…' : 'Resign'}
							</button>
							<button
								type="button"
								class="btn btn-sm btn-quiet"
								disabled={resigning}
								onclick={() => (confirmResign = false)}
							>
								Keep playing
							</button>
						</div>
					{:else}
						<button
							type="button"
							class="btn btn-sm btn-quiet"
							disabled={busy || offline}
							data-game-resign
							onclick={() => (confirmResign = true)}
						>
							Resign
						</button>
					{/if}
					<button
						type="button"
						class="btn btn-sm"
						data-game-library-from-sheet
						disabled={busy || resigning}
						onclick={onopenlibrary}
					>
						<Icon name="gamepad" size={15} /> Game library
					</button>
				</div>
				{#if busy}
					<span class="inline-flex items-center gap-1.5 text-xs text-[var(--ink-soft)]" role="status">
						<span
							class="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
							aria-hidden="true"
						></span>
						Sending move…
					</span>
				{:else}
					<span class="text-[11px] text-[var(--ink-soft)]">One game at a time</span>
				{/if}
			{:else}
				<button type="button" class="btn btn-sm" data-game-library-from-sheet onclick={onopenlibrary}>
					<Icon name="gamepad" size={15} /> Game library
				</button>
				<button type="button" class="btn btn-sm btn-primary" data-game-done onclick={onclose}>
					<Icon name="check" size={15} /> Done
				</button>
			{/if}
		</div>
	</div>
{/if}

<style>
	.game-status-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}

	.game-status-dot {
		flex: 0 0 auto;
		width: 11px;
		height: 11px;
		border-radius: 999px;
		border: 2px solid var(--pop-border);
	}

	.game-status-dot.is-active {
		animation: game-pulse 1.8s ease-in-out infinite;
	}

	@keyframes game-pulse {
		0%,
		100% {
			transform: scale(1);
			opacity: 1;
		}
		50% {
			transform: scale(1.18);
			opacity: 0.7;
		}
	}

	.game-player-pill {
		display: inline-flex;
		align-items: center;
		max-width: 92px;
		padding: 3px 8px;
		overflow: hidden;
		border: 2px solid var(--pop-border);
		border-radius: 999px;
		box-shadow: 1px 1px 0 0 var(--pop-shadow);
		color: var(--on-accent);
		font-family: var(--font-display);
		font-size: 11px;
		font-weight: 600;
		line-height: 1.1;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.game-last-move {
		display: flex;
		align-items: center;
		gap: 7px;
		margin-top: 10px;
		padding: 8px 11px;
		border: 2px solid var(--pop-border);
		border-radius: 14px;
		background: var(--butter-soft, var(--sunken));
		box-shadow: 1px 1px 0 0 var(--pop-shadow);
	}

	.game-last-move.is-empty {
		border-style: dashed;
		background: var(--sunken);
		box-shadow: none;
	}

	.game-last-dot {
		flex: 0 0 auto;
		width: 9px;
		height: 9px;
		border-radius: 999px;
		border: 2px solid var(--pop-border);
	}

	.game-sheet {
		padding-bottom: 2px;
	}
</style>

<script lang="ts">
	import type { TicTacToeMove, TicTacToeState } from '#lib/shared/games/index.ts';
	import type { LastMoveDisplay } from '#lib/shared/games/types.ts';
	import type { Role } from '#lib/shared/types.ts';
	import { ticTacToeCellLabel } from '#lib/shared/games/tic-tac-toe.ts';

	interface Props {
		position: TicTacToeState;
		myRole: Role;
		colors: Record<Role, string>;
		highlight: LastMoveDisplay;
		canMove: boolean;
		busy: boolean;
		onmove: (move: TicTacToeMove) => void;
	}

	let { position, myRole, colors, highlight, canMove, busy, onmove }: Props = $props();

	const CELLS = [0, 1, 2, 3, 4, 5, 6, 7, 8];
	let lastSet = $derived(new Set(highlight.cells));
	let winSet = $derived(new Set((position.winning_line ?? []).map(String)));

	function play(cell: number): void {
		if (!canMove || busy || position.board[cell] !== null) return;
		onmove({ cell });
	}

	function cellLabel(cell: number): string {
		const value = position.board[cell];
		const mark = value === null ? 'empty' : value === 'owner' ? 'X' : 'O';
		return `${ticTacToeCellLabel(cell)}, ${mark}`;
	}
</script>

<div
	class="ttt-board"
	data-ttt-board
	data-my-role={myRole}
	style="--owner: {colors.owner}; --partner: {colors.partner}; --my: {colors[myRole]};"
>
	{#each CELLS as cell (cell)}
		{const value = $derived(position.board[cell])}
		{const key = $derived(String(cell))}
		<button
			type="button"
			class="ttt-cell{lastSet.has(key) ? ' is-last' : ''}{winSet.has(key) ? ' is-win' : ''}{value === null ? ' is-empty' : ''}"
			data-cell={key}
			data-last={lastSet.has(key) ? 'true' : undefined}
			data-mark={value ?? 'empty'}
			aria-label={cellLabel(cell)}
			disabled={!canMove || busy || value !== null}
			onclick={() => play(cell)}
		>
			{#if value !== null}
				<span class="ttt-mark" style="color: {colors[value]}" aria-hidden="true">
					{value === 'owner' ? 'X' : 'O'}
				</span>
			{/if}
		</button>
	{/each}
</div>

<style>
	.ttt-board {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 9px;
		width: min(100%, 310px);
		margin: 0 auto;
		padding: 10px;
		border: 2px solid var(--pop-border);
		border-radius: 22px;
		background: var(--sunken);
		box-shadow: 2px 2px 0 0 var(--pop-shadow);
	}

	.ttt-cell {
		display: flex;
		align-items: center;
		justify-content: center;
		aspect-ratio: 1;
		min-width: 0;
		padding: 0;
		border: 2px solid var(--pop-border);
		border-radius: 16px;
		background: var(--card);
		box-shadow: 2px 2px 0 0 var(--pop-shadow);
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
		transition:
			transform 90ms ease-out,
			box-shadow 90ms ease-out,
			background 120ms ease-out;
	}

	.ttt-cell:not(:disabled):hover {
		background: var(--butter-soft, var(--card));
	}

	.ttt-cell:not(:disabled):active {
		transform: translate(2px, 2px);
		box-shadow: 0 0 0 0 var(--pop-shadow);
	}

	.ttt-cell:disabled {
		opacity: 1;
		cursor: default;
	}

	.ttt-cell.is-empty:disabled {
		cursor: default;
	}

	.ttt-cell.is-win {
		background: color-mix(in srgb, var(--butter) 36%, var(--card));
	}

	.ttt-cell.is-last {
		outline: 3px solid var(--coral);
		outline-offset: 2px;
	}

	.ttt-mark {
		font-family: var(--font-display);
		font-size: clamp(34px, 10vw, 54px);
		font-weight: 700;
		line-height: 1;
	}
</style>

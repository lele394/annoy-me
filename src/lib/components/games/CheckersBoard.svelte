<script lang="ts">
	import type { CheckersMove, CheckersState } from '#lib/shared/games/index.ts';
	import {
		checkersCellLabel,
		checkersIsDark,
		checkersKey,
		checkersLegalTargets,
		checkersSelectablePieces
	} from '#lib/shared/games/checkers.ts';
	import type { LastMoveDisplay } from '#lib/shared/games/types.ts';
	import type { Role } from '#lib/shared/types.ts';
	import Icon from '../Icon.svelte';

	interface Props {
		position: CheckersState;
		myRole: Role;
		colors: Record<Role, string>;
		highlight: LastMoveDisplay;
		canMove: boolean;
		busy: boolean;
		onmove: (move: CheckersMove) => void;
	}

	let { position, myRole, colors, highlight, canMove, busy, onmove }: Props = $props();

	type Pos = [number, number];
	const SIZE = 8;
	const ROWS = [0, 1, 2, 3, 4, 5, 6, 7];
	const COLS = [0, 1, 2, 3, 4, 5, 6, 7];

	let selected = $state<Pos | null>(null);
	let lastSet = $derived(new Set(highlight.cells));
	let selectableSet = $derived(new Set(checkersSelectablePieces(position, myRole)));
	let targetSet = $derived(
		new Set(
			selected && canMove && !busy
				? checkersLegalTargets(position, myRole, selected).map(([r, c]) => checkersKey(r, c))
				: []
		)
	);

	// Drop a stale selection when the position changes; auto-select the piece that must keep jumping.
	$effect(() => {
		const must = position.must_continue;
		if (canMove && !busy && position.turn === myRole && must) {
			selected = [must[0], must[1]];
			return;
		}
		if (selected && (!canMove || !selectableSet.has(checkersKey(selected[0], selected[1])))) {
			selected = null;
		}
	});

	function clickSquare(row: number, col: number): void {
		if (!canMove || busy) return;
		const key = checkersKey(row, col);
		const piece = position.board[row][col];
		if (selected && targetSet.has(key)) {
			const from: Pos = [selected[0], selected[1]];
			selected = null;
			onmove({ from, to: [row, col] });
			return;
		}
		if (piece && piece.role === myRole && selectableSet.has(key)) {
			selected = selected && selected[0] === row && selected[1] === col ? null : [row, col];
			return;
		}
		selected = null;
	}

	function squareLabel(row: number, col: number): string {
		const piece = position.board[row][col];
		if (!piece) return `${checkersCellLabel(row, col)}, empty dark square`;
		const owner = piece.role === myRole ? 'your' : 'opponent’s';
		return `${checkersCellLabel(row, col)}, ${owner} ${piece.king ? 'king' : 'piece'}`;
	}
</script>

<div
	class="chk-board"
	data-checkers-board
	data-my-role={myRole}
	style="--owner: {colors.owner}; --partner: {colors.partner}; --my: {colors[myRole]};"
>
	{#each ROWS as row (row)}
		{#each COLS as col (col)}
			{const key = $derived(checkersKey(row, col))}
			{const dark = $derived(checkersIsDark(row, col))}
			{const piece = $derived(position.board[row][col])}
			{#if !dark}
				<div class="chk-square chk-light" aria-hidden="true"></div>
			{:else}
				{const isSelected = $derived(selected?.[0] === row && selected?.[1] === col)}
				{const isTarget = $derived(targetSet.has(key))}
				{const isOwn = $derived(Boolean(piece && piece.role === myRole))}
				<button
					type="button"
					class="chk-square chk-dark{isSelected ? ' is-selected' : ''}{isTarget ? ' is-target' : ''}{lastSet.has(key) ? ' is-last' : ''}"
					data-cell={key}
					data-last={lastSet.has(key) ? 'true' : undefined}
					data-piece={piece ? piece.role : undefined}
					data-king={piece?.king ? 'true' : undefined}
					aria-label={squareLabel(row, col)}
					aria-pressed={piece ? isSelected : undefined}
					disabled={!canMove || busy || (!isTarget && !(isOwn && selectableSet.has(key)))}
					onclick={() => clickSquare(row, col)}
				>
					{#if piece}
						<span
							class="chk-piece{piece.king ? ' is-king' : ''}"
							style="background: {colors[piece.role]};"
							aria-hidden="true"
						>
							{#if piece.king}<Icon name="crown" size={13} />{/if}
						</span>
					{/if}
					{#if isTarget}
						<span class="chk-target" aria-hidden="true"></span>
					{/if}
				</button>
			{/if}
		{/each}
	{/each}
</div>

<style>
	.chk-board {
		display: grid;
		grid-template-columns: repeat(8, minmax(0, 1fr));
		grid-template-rows: repeat(8, minmax(0, 1fr));
		width: min(100%, 384px);
		aspect-ratio: 1;
		margin: 0 auto;
		border: 2px solid var(--pop-border);
		border-radius: 20px;
		overflow: hidden;
		box-shadow: 2px 2px 0 0 var(--pop-shadow);
		background: var(--card);
	}

	.chk-square {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 0;
		min-height: 0;
		padding: 0;
		border: 0;
	}

	.chk-light {
		background: color-mix(in srgb, var(--butter) 22%, var(--card));
	}

	.chk-dark {
		background: color-mix(in srgb, var(--sky) 24%, var(--sunken));
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	.chk-dark:disabled {
		opacity: 1;
		cursor: default;
	}

	.chk-piece {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 72%;
		aspect-ratio: 1;
		border-radius: 50%;
		border: 2px solid var(--pop-border);
		box-shadow:
			1px 2px 0 0 var(--pop-shadow),
			inset 0 0 0 3px rgba(255, 255, 255, 0.3);
		color: var(--on-accent);
		transition: transform 90ms ease-out;
	}

	.chk-piece.is-king {
		box-shadow:
			1px 2px 0 0 var(--pop-shadow),
			inset 0 0 0 3px rgba(255, 255, 255, 0.42);
	}

	.chk-dark:not(:disabled):active .chk-piece {
		transform: translate(1px, 1px) scale(0.97);
	}

	.chk-square.is-last {
		box-shadow: inset 0 0 0 3px var(--coral);
	}

	.chk-square.is-selected {
		box-shadow: inset 0 0 0 3px var(--ink);
	}

	.chk-square.is-selected.is-last {
		box-shadow:
			inset 0 0 0 3px var(--coral),
			inset 0 0 0 6px var(--ink);
	}

	.chk-target {
		position: absolute;
		width: 30%;
		aspect-ratio: 1;
		border-radius: 999px;
		background: var(--coral);
		box-shadow: 0 0 0 3px color-mix(in srgb, var(--card) 80%, transparent);
		pointer-events: none;
	}
</style>

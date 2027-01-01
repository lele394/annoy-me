<script lang="ts">
	import type { Power4Move, Power4State } from '#lib/shared/games/index.ts';
	import { formatPower4Cell, power4ColumnLabel } from '#lib/shared/games/power4.ts';
	import type { LastMoveDisplay } from '#lib/shared/games/types.ts';
	import type { Role } from '#lib/shared/types.ts';

	interface Props {
		position: Power4State;
		myRole: Role;
		colors: Record<Role, string>;
		highlight: LastMoveDisplay;
		canMove: boolean;
		busy: boolean;
		onmove: (move: Power4Move) => void;
	}

	let { position, myRole, colors, highlight, canMove, busy, onmove }: Props = $props();

	const ROWS = [0, 1, 2, 3, 4, 5];
	const COLS = [0, 1, 2, 3, 4, 5, 6];
	let lastSet = $derived(new Set(highlight.cells));
	let winSet = $derived(new Set(position.winning_cells ?? []));

	function columnFull(col: number): boolean {
		return position.board[0][col] !== null;
	}

	function drop(col: number): void {
		if (!canMove || busy || columnFull(col)) return;
		onmove({ column: col });
	}
</script>

<div
	class="p4-board"
	data-p4-board
	data-my-role={myRole}
	style="--owner: {colors.owner}; --partner: {colors.partner}; --my: {colors[myRole]};"
>
	{#each COLS as col (col)}
		{const full = $derived(columnFull(col))}
		{const label = $derived(power4ColumnLabel(col))}
		<button
			type="button"
			class="p4-col"
			data-column={col}
			aria-label="Drop in column {label}{full ? ' (full)' : ''}"
			disabled={!canMove || busy || full}
			onclick={() => drop(col)}
		>
			{#each ROWS as row (row)}
				{const key = $derived(formatPower4Cell(row, col))}
				{const piece = $derived(position.board[row][col])}
				<span
					class="p4-slot{lastSet.has(key) ? ' is-last' : ''}{winSet.has(key) ? ' is-win' : ''}"
					data-cell={key}
					data-last={lastSet.has(key) ? 'true' : undefined}
				>
					{#if piece !== null}
						<span
							class="p4-disc"
							data-role={piece}
							style="background: {colors[piece]};"
							aria-hidden="true"
						></span>
					{/if}
				</span>
			{/each}
			<span class="p4-col-label" aria-hidden="true">{label}</span>
		</button>
	{/each}
</div>

<style>
	.p4-board {
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
		gap: 5px;
		width: min(100%, 376px);
		margin: 0 auto;
		padding: 10px 9px 7px;
		border: 2px solid var(--pop-border);
		border-radius: 24px;
		background: color-mix(in srgb, var(--sky) 22%, var(--sunken));
		box-shadow: 2px 2px 0 0 var(--pop-shadow);
	}

	.p4-col {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 5px;
		min-width: 0;
		padding: 0;
		border: 0;
		border-radius: 14px;
		background: transparent;
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	.p4-col:not(:disabled):hover {
		background: color-mix(in srgb, var(--card) 42%, transparent);
	}

	.p4-col:disabled {
		cursor: default;
	}

	.p4-slot {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		aspect-ratio: 1;
		border-radius: 999px;
		background: var(--card);
		box-shadow: inset 0 2px 3px rgba(0, 0, 0, 0.14);
	}

	.p4-slot.is-win {
		background: color-mix(in srgb, var(--butter) 55%, var(--card));
	}

	.p4-slot.is-last {
		box-shadow:
			0 0 0 3px var(--coral),
			inset 0 2px 3px rgba(0, 0, 0, 0.14);
	}

	.p4-disc {
		display: block;
		width: 86%;
		aspect-ratio: 1;
		border-radius: 50%;
		border: 2px solid var(--pop-border);
		box-shadow:
			inset 0 0 0 3px rgba(255, 255, 255, 0.28),
			1px 2px 0 0 var(--pop-shadow);
	}

	.p4-slot.is-win .p4-disc {
		outline: 3px solid var(--ink);
		outline-offset: 2px;
	}

	.p4-col-label {
		margin-top: 1px;
		font-family: var(--font-display);
		font-size: 11px;
		font-weight: 600;
		line-height: 1;
		color: var(--ink-soft);
	}
</style>

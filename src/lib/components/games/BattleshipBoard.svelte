<script lang="ts">
	import type { BattleshipFleet, BattleshipMove, BattleshipState } from '#lib/shared/games/index.ts';
	import {
		BATTLESHIP_FLEET,
		BATTLESHIP_SIZE,
		battleshipCellLabel,
		battleshipCellsInBounds,
		battleshipKey,
		battleshipShipCells,
		otherRole,
		randomBattleshipFleet
	} from '#lib/shared/games/index.ts';
	import type { LastMoveDisplay } from '#lib/shared/games/types.ts';
	import type { Role } from '#lib/shared/types.ts';
	import Icon from '../Icon.svelte';

	interface Props {
		position: BattleshipState;
		myRole: Role;
		otherName: string;
		colors: Record<Role, string>;
		highlight: LastMoveDisplay;
		/** The game snapshot is active (not finished/resigned). */
		active: boolean;
		/** It is this viewer's turn / they may fire (already includes active && !busy). */
		canMove: boolean;
		busy: boolean;
		onmove: (move: BattleshipMove) => void;
	}

	let { position, myRole, otherName, colors, highlight, active, canMove, busy, onmove }: Props = $props();

	const INDICES = Array.from({ length: BATTLESHIP_SIZE }, (_, index) => index);
	const LETTERS = 'ABCDEFGHIJ';
	let other = $derived(otherRole(myRole));
	let myFleet = $derived(position.fleets[myRole]);
	let otherFleet = $derived(position.fleets[other]);
	let placing = $derived(position.phase === 'placing' && !myFleet.placed);
	let waitingPlacement = $derived(position.phase === 'placing' && myFleet.placed);
	let battleOrOver = $derived(position.phase === 'battle' || position.phase === 'finished');

	let tab = $state<'target' | 'own'>('target');
	let lastPhase: string | null = null;
	$effect(() => {
		const phase = position.phase;
		if (lastPhase !== null && phase !== lastPhase) tab = 'target';
		lastPhase = phase;
	});

	// ---- placement editor position (local until the whole fleet is sent) ----
	interface ShipCells {
		cells: Array<[number, number]>;
	}
	let placedShips = $state<ShipCells[]>([]);
	let orientation = $state<'h' | 'v'>('h');
	let placeError = $state<string | null>(null);
	let currentIndex = $derived(placedShips.length);
	let currentShip = $derived(currentIndex < BATTLESHIP_FLEET.length ? BATTLESHIP_FLEET[currentIndex] : null);
	let occupied = $derived.by(() => {
		const set = new Set<string>();
		for (const ship of placedShips) for (const [r, c] of ship.cells) set.add(battleshipKey(r, c));
		return set;
	});

	// Once my fleet is placed on the server the local draft is no longer needed.
	$effect(() => {
		if (position.phase !== 'placing' || myFleet.placed) {
			placedShips = [];
			placeError = null;
		}
	});

	function rotate(): void {
		orientation = orientation === 'h' ? 'v' : 'h';
		placeError = null;
	}

	function undoPlacement(): void {
		if (placedShips.length === 0) return;
		placedShips = placedShips.slice(0, -1);
		placeError = null;
	}

	function autoPlace(): void {
		placedShips = randomBattleshipFleet();
		orientation = 'h';
		placeError = null;
	}

	function tryPlaceAt(row: number, col: number): void {
		if (!currentShip || busy) return;
		const cells = battleshipShipCells(row, col, currentShip.length, orientation);
		if (!battleshipCellsInBounds(cells)) {
			placeError = `${currentShip.name} doesn’t fit there — try another square or rotate it.`;
			return;
		}
		if (cells.some(([r, c]) => occupied.has(battleshipKey(r, c)))) {
			placeError = 'That would overlap another ship.';
			return;
		}
		placedShips = [...placedShips, { cells }];
		placeError = null;
	}

	function submitFleet(): void {
		if (busy || placedShips.length !== BATTLESHIP_FLEET.length) return;
		onmove({
			type: 'place',
			ships: placedShips.map((ship) => ({
				cells: ship.cells.map(([r, c]) => [r, c] as [number, number])
			}))
		});
	}

	// ---- battle views ----
	let shotsAtOther = $derived(position.shots[other] ?? {});
	let shotsAtMe = $derived(position.shots[myRole] ?? {});
	let ownShipCells = $derived.by(() => {
		const set = new Set<string>();
		for (const ship of myFleet.ships) {
			for (const [r, c] of ship.cells) set.add(battleshipKey(r, c));
		}
		return set;
	});
	let lastOnTarget = $derived(new Set(highlight.role === myRole ? highlight.cells : []));
	let lastOnOwn = $derived(new Set(highlight.role === other ? highlight.cells : []));

	function fireAt(row: number, col: number): void {
		if (!active || !canMove || busy) return;
		const key = battleshipKey(row, col);
		if (shotsAtOther[key]) return;
		onmove({ type: 'fire', cell: [row, col] });
	}

	function ownCellLabel(row: number, col: number): string {
		const key = battleshipKey(row, col);
		const shot = shotsAtMe[key];
		const ship = myFleet.ships.find((entry) => entry.cells.some(([r, c]) => r === row && c === col));
		const base = battleshipCellLabel(row, col);
		if (shot === 'hit') return `${base}, your fleet, hit${ship ? ` on ${ship.name}` : ''}`;
		if (shot === 'miss') return `${base}, your fleet, enemy miss`;
		return ship ? `${base}, your ${ship.name}` : `${base}, empty water`;
	}

	function targetCellLabel(row: number, col: number): string {
		const key = battleshipKey(row, col);
		const shot = shotsAtOther[key];
		const base = battleshipCellLabel(row, col);
		if (shot === 'hit') return `${base}, hit`;
		if (shot === 'miss') return `${base}, miss`;
		return `${base}, not fired at yet`;
	}
</script>

{#snippet fleetChips(fleet: BattleshipFleet)}
	<div class="bs-fleet-row">
		{#each fleet.ships as ship (ship.id)}
			<span
				class="bs-ship-chip{ship.sunk ? ' is-sunk' : ''}"
				data-ship={ship.id}
				data-sunk={ship.sunk ? 'true' : 'false'}
			>
				<span class="bs-ship-name">{ship.name}</span>
				<span class="bs-pips" aria-hidden="true">
					{#each Array.from({ length: ship.length }, (_, index) => index) as index (index)}
						<span class="bs-pip{Boolean(ship.sunk) ? ' is-hit' : ''}"></span>
					{/each}
				</span>
			</span>
		{/each}
	</div>
{/snippet}

{#snippet ownGrid(highlightCells: Set<string>)}
	<div class="bs-wrap">
		<div class="bs-col-labels" aria-hidden="true">
			<span></span>
			{#each LETTERS as letter (letter)}<span>{letter}</span>{/each}
		</div>
		{#each INDICES as row (row)}
			<div class="bs-row">
				<span class="bs-row-label" aria-hidden="true">{row + 1}</span>
				{#each INDICES as col (col)}
					{const key = $derived(battleshipKey(row, col))}
					{const shot = $derived(shotsAtMe[key])}
					{const ship = $derived(ownShipCells.has(key))}
					<div
						class="bs-cell bs-own-cell{ship ? ' is-ship' : ''}{shot === 'miss' ? ' is-miss' : ''}{shot === 'hit' ? ' is-hit' : ''}{highlightCells.has(key) ? ' is-last' : ''}"
						data-cell={key}
						data-shot={shot ?? 'none'}
						data-ship-cell={ship ? 'true' : undefined}
						data-last={highlightCells.has(key) ? 'true' : undefined}
						role="img"
						aria-label={ownCellLabel(row, col)}
					>
						{#if shot === 'hit'}
							<span class="bs-hit-mark" aria-hidden="true"><Icon name="sparkle" size={14} /></span>
						{:else if shot === 'miss'}
							<span class="bs-miss-dot" aria-hidden="true"></span>
						{/if}
					</div>
				{/each}
			</div>
		{/each}
	</div>
{/snippet}

<div
	class="bs-root"
	data-battleship-board
	data-bs-phase={position.phase}
	style="--owner: {colors.owner}; --partner: {colors.partner}; --my: {colors[myRole]};"
>
	{#if placing}
		<!-- Placement editor: tap a square to anchor the current ship (top-left), rotate or autoplace. -->
		<div class="bs-placement-head">
			{#if currentShip}
				<div>
					<p class="font-display text-[15px] leading-tight">
						Placing {currentShip.name}
						<span class="text-[var(--ink-soft)]">({currentShip.length} squares)</span>
					</p>
					<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
						Tap a square on your grid to place it {orientation === 'h' ? 'left → right' : 'top → bottom'}.
					</p>
				</div>
				<div class="flex flex-wrap items-center justify-end gap-2">
					<button
						type="button"
						class="btn btn-sm"
						aria-label="Rotate ship (currently {orientation === 'h' ? 'horizontal' : 'vertical'})"
						data-bs-rotate
						onclick={rotate}
					>
						<Icon name="rotate" size={15} /> {orientation === 'h' ? 'Horizontal' : 'Vertical'}
					</button>
					<button
						type="button"
						class="btn btn-sm btn-quiet"
						disabled={placedShips.length === 0 || busy}
						data-bs-undo
						onclick={undoPlacement}
					>
						<Icon name="undo" size={15} /> Undo
					</button>
					<button
						type="button"
						class="btn btn-sm btn-quiet"
						disabled={busy}
						data-bs-autoplace
						onclick={autoPlace}
					>
						<Icon name="sparkle" size={15} /> Auto-place
					</button>
				</div>
			{:else}
				<div>
					<p class="font-display text-[15px] leading-tight">Fleet ready</p>
					<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
						Check your ships below, then start the battle.
					</p>
				</div>
				<button type="button" class="btn btn-sm btn-quiet" disabled={busy} onclick={undoPlacement}>
					<Icon name="undo" size={15} /> Back
				</button>
			{/if}
		</div>

		{#if placeError}
			<p
				class="mt-2 rounded-[12px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3 py-2 text-xs font-medium"
				role="alert"
				data-bs-place-error
			>
				{placeError}
			</p>
		{/if}

		<div class="bs-wrap mt-3">
			<div class="bs-col-labels" aria-hidden="true">
				<span></span>
				{#each LETTERS as letter (letter)}<span>{letter}</span>{/each}
			</div>
			{#each INDICES as row (row)}
				<div class="bs-row">
					<span class="bs-row-label" aria-hidden="true">{row + 1}</span>
					{#each INDICES as col (col)}
						{const key = $derived(battleshipKey(row, col))}
						{const filled = $derived(occupied.has(key))}
						<button
							type="button"
							class="bs-cell bs-place-cell{filled ? ' is-ship' : ''}"
							data-cell={key}
							aria-label="{battleshipCellLabel(row, col)}, {filled ? 'ship placed' : 'empty'}"
							disabled={busy}
							onclick={() => tryPlaceAt(row, col)}
						></button>
					{/each}
				</div>
			{/each}
		</div>

		{#if currentShip}
			<p class="mt-2 text-center text-xs text-[var(--ink-soft)]" data-bs-placed-count>
				{placedShips.length} of {BATTLESHIP_FLEET.length} ships placed
			</p>
		{:else}
			<button
				type="button"
				class="btn btn-primary btn-block mt-3"
				disabled={busy}
				data-bs-ready
				onclick={submitFleet}
			>
				{#if busy}
					<span
						class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
						aria-hidden="true"
					></span>
					Saving fleet…
				{:else}
					<Icon name="anchor" size={17} /> Ready — start the battle
				{/if}
			</button>
		{/if}
		<p class="mt-2 text-center text-[11px] leading-snug text-[var(--ink-soft)]">
			Your ships stay hidden from {otherName} until they sink one.
		</p>
	{:else if waitingPlacement}
		<div class="bs-wait card-pop-sm p-4 text-center" data-bs-waiting>
			<span class="bs-wait-chip" style="background: {colors[myRole]};">
				<Icon name="anchor" size={17} />
			</span>
			<p class="mt-1 font-display text-[16px] leading-tight">Fleet ready</p>
			<p class="mt-1 text-xs leading-snug text-[var(--ink-soft)]">
				Waiting for {otherName} to place their fleet. The battle starts automatically when they’re ready.
			</p>
		</div>
		<div class="mt-3">{@render ownGrid(new Set<string>())}</div>
		<p class="mt-2 text-center text-[11px] text-[var(--ink-soft)]">Your fleet — hidden from {otherName}.</p>
	{:else if battleOrOver}
		<div class="bs-tabs" role="tablist" aria-label="Battleship boards">
			<button
				type="button"
				role="tab"
				class="bs-tab{tab === 'target' ? ' is-active' : ''}"
				aria-selected={tab === 'target'}
				data-bs-tab="target"
				onclick={() => (tab = 'target')}
			>
				Fire at {otherName}
			</button>
			<button
				type="button"
				role="tab"
				class="bs-tab{tab === 'own' ? ' is-active' : ''}"
				aria-selected={tab === 'own'}
				data-bs-tab="own"
				onclick={() => (tab = 'own')}
			>
				Your fleet
			</button>
		</div>

		{#if tab === 'target'}
			<div class="bs-wrap mt-3">
				<div class="bs-col-labels" aria-hidden="true">
					<span></span>
					{#each LETTERS as letter (letter)}<span>{letter}</span>{/each}
				</div>
				{#each INDICES as row (row)}
					<div class="bs-row">
						<span class="bs-row-label" aria-hidden="true">{row + 1}</span>
						{#each INDICES as col (col)}
							{const key = $derived(battleshipKey(row, col))}
							{const shot = $derived(shotsAtOther[key])}
							<button
								type="button"
								class="bs-cell bs-target-cell{shot === 'miss' ? ' is-miss' : ''}{shot === 'hit' ? ' is-hit' : ''}{lastOnTarget.has(key) ? ' is-last' : ''}"
								data-cell={key}
								data-shot={shot ?? 'none'}
								data-last={lastOnTarget.has(key) ? 'true' : undefined}
								aria-label={targetCellLabel(row, col)}
								disabled={!active || !canMove || busy || Boolean(shot)}
								onclick={() => fireAt(row, col)}
							>
								{#if shot === 'hit'}
									<span class="bs-hit-mark" aria-hidden="true"><Icon name="sparkle" size={14} /></span>
								{:else if shot === 'miss'}
									<span class="bs-miss-dot" aria-hidden="true"></span>
								{/if}
							</button>
						{/each}
					</div>
				{/each}
			</div>
			{@render fleetChips(otherFleet)}
			<p class="mt-2 text-center text-[11px] leading-snug text-[var(--ink-soft)]">
				{#if active && canMove}
					Tap a square on {otherName}’s grid to fire.
				{:else}
					{otherName}’s fleet — hits and misses show here.
				{/if}
			</p>
		{:else}
			<div class="mt-3">{@render ownGrid(lastOnOwn)}</div>
			{@render fleetChips(myFleet)}
			<p class="mt-2 text-center text-[11px] leading-snug text-[var(--ink-soft)]">
				Your ships and where {otherName} has fired at you.
			</p>
		{/if}
	{/if}
</div>

<style>
	.bs-root {
		width: 100%;
	}

	.bs-placement-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 10px;
		flex-wrap: wrap;
	}

	.bs-wrap {
		display: flex;
		flex-direction: column;
		gap: 2px;
		width: min(100%, 394px);
		margin: 0 auto;
	}

	.bs-col-labels,
	.bs-row {
		display: grid;
		grid-template-columns: 13px repeat(10, minmax(0, 1fr));
		gap: 2px;
		align-items: center;
	}

	.bs-col-labels {
		margin-bottom: 1px;
	}

	.bs-col-labels span {
		text-align: center;
		font-size: 9px;
		font-weight: 700;
		line-height: 1;
		color: var(--ink-soft);
	}

	.bs-row-label {
		font-size: 9px;
		font-weight: 700;
		line-height: 1;
		text-align: center;
		color: var(--ink-soft);
		font-variant-numeric: tabular-nums;
	}

	.bs-cell {
		position: relative;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		aspect-ratio: 1;
		min-width: 0;
		padding: 0;
		border: 2px solid var(--hairline);
		border-radius: 8px;
		background: var(--card);
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
		transition:
			background 100ms ease-out,
			border-color 100ms ease-out,
			transform 80ms ease-out;
	}

	button.bs-cell:not(:disabled):hover {
		border-color: var(--pop-border);
		background: color-mix(in srgb, var(--sunken) 55%, var(--card));
	}

	button.bs-cell:not(:disabled):active {
		transform: scale(0.94);
	}

	.bs-cell:disabled {
		opacity: 1;
		cursor: default;
	}

	.bs-own-cell {
		cursor: default;
	}

	.bs-cell.is-ship {
		border-color: var(--pop-border);
		background: color-mix(in srgb, var(--my) 68%, var(--card));
	}

	.bs-cell.is-miss {
		background: var(--sunken);
	}

	.bs-cell.is-hit {
		border-color: var(--cherry);
		background: color-mix(in srgb, var(--cherry) 24%, var(--card));
	}

	.bs-cell.is-last {
		z-index: 1;
		box-shadow:
			0 0 0 2px var(--coral),
			inset 0 0 0 2px var(--coral);
		border-color: var(--coral);
	}

	.bs-miss-dot {
		display: block;
		width: 30%;
		aspect-ratio: 1;
		border-radius: 999px;
		background: var(--ink-soft);
		opacity: 0.55;
	}

	.bs-hit-mark {
		display: inline-flex;
		color: var(--cherry);
	}

	.bs-tabs {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 4px;
		padding: 4px;
		border: 2px solid var(--pop-border);
		border-radius: 16px;
		background: var(--sunken);
		box-shadow: 2px 2px 0 0 var(--pop-shadow);
	}

	.bs-tab {
		min-height: 38px;
		padding: 6px 10px;
		border: 0;
		border-radius: 11px;
		background: transparent;
		color: var(--ink-soft);
		font-family: var(--font-display);
		font-size: 14px;
		font-weight: 600;
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	.bs-tab.is-active {
		background: var(--card);
		color: var(--ink);
		box-shadow: 1px 1px 0 0 var(--pop-shadow);
	}

	.bs-fleet-row {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 6px;
		margin-top: 11px;
	}

	.bs-ship-chip {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 4px 8px;
		border: 2px solid var(--hairline);
		border-radius: 999px;
		background: var(--card);
		font-size: 11px;
		font-weight: 600;
		line-height: 1;
		color: var(--ink);
	}

	.bs-ship-chip.is-sunk {
		border-color: var(--cherry);
		background: color-mix(in srgb, var(--cherry) 16%, var(--card));
		color: var(--ink-soft);
		text-decoration: line-through;
	}

	.bs-pips {
		display: inline-flex;
		gap: 2px;
	}

	.bs-pip {
		display: inline-block;
		width: 6px;
		height: 6px;
		border-radius: 999px;
		background: color-mix(in srgb, var(--ink-soft) 45%, var(--card));
	}

	.bs-pip.is-hit {
		background: var(--cherry);
	}

	.bs-wait {
		text-align: center;
	}

	.bs-wait-chip {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 36px;
		height: 36px;
		border: 2px solid var(--pop-border);
		border-radius: 12px;
		box-shadow: 1px 1px 0 0 var(--pop-shadow);
		color: var(--on-accent);
	}
</style>

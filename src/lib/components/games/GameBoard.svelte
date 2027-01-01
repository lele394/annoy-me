<script lang="ts">
	// Dispatches a mini-game snapshot to the board component for its game type.
	import type {
		BattleshipMove,
		BattleshipState,
		CheckersMove,
		CheckersState,
		GameMove,
		LastMoveDisplay,
		MiniGameSnapshot,
		Power4Move,
		Power4State,
		TicTacToeMove,
		TicTacToeState
	} from '#lib/shared/games/index.ts';
	import type { Role } from '#lib/shared/types.ts';
	import TicTacToeBoard from './TicTacToeBoard.svelte';
	import Power4Board from './Power4Board.svelte';
	import CheckersBoard from './CheckersBoard.svelte';
	import BattleshipBoard from './BattleshipBoard.svelte';

	interface Props {
		game: MiniGameSnapshot;
		myRole: Role;
		otherName: string;
		colors: Record<Role, string>;
		highlight: LastMoveDisplay;
		canMove: boolean;
		busy: boolean;
		onmove: (move: GameMove) => void;
	}

	let { game, myRole, otherName, colors, highlight, canMove, busy, onmove }: Props = $props();
	let active = $derived(game.status === 'active');
</script>

{#if game.gameId === 'tic-tac-toe'}
	<TicTacToeBoard
		position={game.state as TicTacToeState}
		{myRole}
		{colors}
		{highlight}
		{canMove}
		{busy}
		onmove={(move: TicTacToeMove) => onmove(move)}
	/>
{:else if game.gameId === 'power-4'}
	<Power4Board
		position={game.state as Power4State}
		{myRole}
		{colors}
		{highlight}
		{canMove}
		{busy}
		onmove={(move: Power4Move) => onmove(move)}
	/>
{:else if game.gameId === 'checkers'}
	<CheckersBoard
		position={game.state as CheckersState}
		{myRole}
		{colors}
		{highlight}
		{canMove}
		{busy}
		onmove={(move: CheckersMove) => onmove(move)}
	/>
{:else if game.gameId === 'battleship'}
	<BattleshipBoard
		position={game.state as BattleshipState}
		{myRole}
		{otherName}
		{colors}
		{highlight}
		{active}
		{canMove}
		{busy}
		onmove={(move: BattleshipMove) => onmove(move)}
	/>
{/if}

// Tic-Tac-Toe: 3×3, owner (X) moves first. Cell keys are the square index "0".."8" (row-major).
import type { Role } from '../types.ts';
import {
	GameRuleError,
	lastMoveDisplayOf,
	otherRole,
	type GameLastMove,
	type GameModule,
	type GameMoveResult,
	type GameStateBase
} from './types.ts';

export interface TicTacToeState extends GameStateBase {
	v: 1;
	/** 9 cells, row-major: 0 1 2 / 3 4 5 / 6 7 8. */
	board: Array<Role | null>;
	turn: Role | null;
	status: 'playing' | 'won' | 'draw';
	winner: Role | null;
	winning_line: number[] | null;
	last_move: GameLastMove | null;
}

export interface TicTacToeMove {
	cell: number;
}

const LINES: ReadonlyArray<readonly [number, number, number]> = [
	[0, 1, 2],
	[3, 4, 5],
	[6, 7, 8],
	[0, 3, 6],
	[1, 4, 7],
	[2, 5, 8],
	[0, 4, 8],
	[2, 4, 6]
];

/** Human cell label: A1..C3 (columns A–C left→right, rows 1–3 top→bottom). */
export function ticTacToeCellLabel(index: number): string {
	const row = Math.floor(index / 3);
	const col = index % 3;
	return `${'ABC'[col]}${row + 1}`;
}

export const ticTacToe: GameModule<TicTacToeState, TicTacToeMove> = {
	id: 'tic-tac-toe',
	title: 'Tic-Tac-Toe',
	tagline: 'Three in a row wins',
	icon: 'grid',
	tone: 'bg-[var(--sky)] text-[var(--on-accent)]',
	howTo: 'Take turns marking an empty square. Get three of your marks in a row, column or diagonal.',

	createInitialState(): TicTacToeState {
		return {
			v: 1,
			board: Array<Role | null>(9).fill(null),
			turn: 'owner',
			status: 'playing',
			winner: null,
			winning_line: null,
			last_move: null
		};
	},

	acceptsMove(state, role) {
		return state.status === 'playing' && state.turn === role;
	},

	turn(state) {
		return state.status === 'playing' ? state.turn : null;
	},

	applyMove(state, role, move): GameMoveResult<TicTacToeState> {
		if (state.status !== 'playing') throw new GameRuleError('This game is already over.');
		if (state.turn !== role) throw new GameRuleError('It’s not your turn yet.');
		const cell = (move as { cell?: unknown } | null)?.cell;
		if (typeof cell !== 'number' || !Number.isInteger(cell) || cell < 0 || cell > 8) {
			throw new GameRuleError('Pick one of the nine squares.');
		}
		if (state.board[cell] !== null) throw new GameRuleError('That square is already taken.');

		const board = [...state.board];
		board[cell] = role;
		const line = LINES.find(([a, b, c]) => board[a] === role && board[b] === role && board[c] === role);
		const winning_line = line ? [...line] : null;
		const isDraw = !winning_line && board.every((entry) => entry !== null);
		const status: TicTacToeState['status'] = winning_line ? 'won' : isDraw ? 'draw' : 'playing';
		const last_move: GameLastMove = {
			role,
			kind: 'place',
			cells: [String(cell)],
			description: ticTacToeCellLabel(cell)
		};
		const next: TicTacToeState = {
			...state,
			board,
			status,
			winner: winning_line ? role : null,
			winning_line,
			turn: status === 'playing' ? otherRole(role) : null,
			last_move
		};
		return { state: next, last_move };
	},

	outcome(state) {
		return { status: state.status, winner: state.winner };
	},

	display_last_move(state) {
		return lastMoveDisplayOf(state);
	},

	actionHint(state, viewer) {
		if (state.status !== 'playing') return null;
		return state.turn === viewer ? 'Tap an empty square to place your mark.' : null;
	}
};

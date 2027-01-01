// Power 4 (Connect Four): 7 columns × 6 rows, owner starts. Discs drop to the lowest empty row;
// four in a row (horizontal, vertical or diagonal) wins. Cell keys are "row,col" with row 0 at
// the top and row 5 at the bottom.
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

export const POWER4_ROWS = 6;
export const POWER4_COLS = 7;

export type Power4Cell = Role | null;
export type Power4Board = Power4Cell[][];

export interface Power4State extends GameStateBase {
	v: 1;
	/** 6 rows (top → bottom) × 7 columns (left → right). */
	board: Power4Board;
	turn: Role | null;
	status: 'playing' | 'won' | 'draw';
	winner: Role | null;
	/** Keys ("row,col") of the four+ discs that made the winning line. */
	winning_cells: string[] | null;
	last_move: GameLastMove | null;
}

export interface Power4Move {
	/** 0..6 (left → right). */
	column: number;
}

export function formatPower4Cell(row: number, col: number): string {
	return `${row},${col}`;
}

/** Human label: column letter A–G + row number counted from the bottom (1 = bottom). */
export function power4ColumnLabel(col: number): string {
	return 'ABCDEFG'[col] ?? String(col + 1);
}

function power4DropLabel(row: number, col: number): string {
	return `${power4ColumnLabel(col)}${POWER4_ROWS - row}`;
}

const DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
	[0, 1],
	[1, 0],
	[1, 1],
	[1, -1]
];

function winningLine(board: Power4Board, row: number, col: number, role: Role): string[] | null {
	for (const [dr, dc] of DIRECTIONS) {
		const cells: string[] = [formatPower4Cell(row, col)];
		for (const sign of [1, -1]) {
			let r = row + dr * sign;
			let c = col + dc * sign;
			while (r >= 0 && r < POWER4_ROWS && c >= 0 && c < POWER4_COLS && board[r][c] === role) {
				cells.push(formatPower4Cell(r, c));
				r += dr * sign;
				c += dc * sign;
			}
		}
		if (cells.length >= 4) return cells;
	}
	return null;
}

export const power4: GameModule<Power4State, Power4Move> = {
	id: 'power-4',
	title: 'Power 4',
	tagline: 'Drop four in a row',
	icon: 'four',
	tone: 'bg-[var(--butter)] text-[var(--on-accent)]',
	howTo: 'Pick a column to drop your disc. Line up four of your discs in a row, column or diagonal.',

	createInitialState(): Power4State {
		return {
			v: 1,
			board: Array.from({ length: POWER4_ROWS }, () => Array<Role | null>(POWER4_COLS).fill(null)),
			turn: 'owner',
			status: 'playing',
			winner: null,
			winning_cells: null,
			last_move: null
		};
	},

	acceptsMove(state, role) {
		return state.status === 'playing' && state.turn === role;
	},

	turn(state) {
		return state.status === 'playing' ? state.turn : null;
	},

	applyMove(state, role, move): GameMoveResult<Power4State> {
		if (state.status !== 'playing') throw new GameRuleError('This game is already over.');
		if (state.turn !== role) throw new GameRuleError('It’s not your turn yet.');
		const column = (move as { column?: unknown } | null)?.column;
		if (typeof column !== 'number' || !Number.isInteger(column) || column < 0 || column >= POWER4_COLS) {
			throw new GameRuleError('Pick a column from A to G.');
		}
		let row = -1;
		for (let r = POWER4_ROWS - 1; r >= 0; r -= 1) {
			if (state.board[r][column] === null) {
				row = r;
				break;
			}
		}
		if (row === -1) throw new GameRuleError('That column is full — pick another one.');

		const board = state.board.map((line) => [...line]);
		board[row][column] = role;
		const winning = winningLine(board, row, column, role);
		const isDraw = !winning && board[0].every((entry) => entry !== null);
		const status: Power4State['status'] = winning ? 'won' : isDraw ? 'draw' : 'playing';
		const last_move: GameLastMove = {
			role,
			kind: 'place',
			cells: [formatPower4Cell(row, column)],
			description: power4DropLabel(row, column)
		};
		const next: Power4State = {
			...state,
			board,
			status,
			winner: winning ? role : null,
			winning_cells: winning,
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
		return state.turn === viewer ? 'Tap a column to drop your disc.' : null;
	}
};

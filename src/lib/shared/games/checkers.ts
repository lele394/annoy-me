// Checkers (8×8 draughts): owner starts at the bottom and moves up (toward row 0); partner starts
// at the top and moves down (toward row 7). Pieces sit on dark squares ((row + col) % 2 === 1).
// Men move one square forward; kings move both ways. Captures are mandatory and may be taken in
// any diagonal direction by men and kings; multi-jumps continue with the same piece. Reaching the
// far row crowns a king and ends that turn. A player with no legal move loses; 80 quiet plies
// (40 moves each without a capture) is a draw. Cell keys are "row,col" (row 0 = top).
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

export const CHECKERS_SIZE = 8;
export const CHECKERS_DRAW_PLIES = 80;

export interface CheckersPiece {
	role: Role;
	king: boolean;
}

export type CheckersBoard = Array<Array<CheckersPiece | null>>;

export interface CheckersState extends GameStateBase {
	v: 1;
	/** 8 rows (top → bottom) × 8 columns (left → right); only dark squares hold pieces. */
	board: CheckersBoard;
	turn: Role | null;
	status: 'playing' | 'won' | 'draw';
	winner: Role | null;
	/** When a jump must continue with the same piece: its [row, col]; null otherwise. */
	must_continue: [number, number] | null;
	/** Non-capture plies since the last capture (CHECKERS_DRAW_PLIES → draw). */
	quiet_plies: number;
	last_move: GameLastMove | null;
}

export interface CheckersMove {
	from: [number, number];
	to: [number, number];
}

type Pos = [number, number];

const DIAGONALS: ReadonlyArray<readonly [number, number]> = [
	[-1, -1],
	[-1, 1],
	[1, -1],
	[1, 1]
];

function inBounds(row: number, col: number): boolean {
	return row >= 0 && row < CHECKERS_SIZE && col >= 0 && col < CHECKERS_SIZE;
}

function forwardDir(role: Role): number {
	return role === 'owner' ? -1 : 1;
}

function backRank(role: Role): number {
	return role === 'owner' ? 0 : 7;
}

/** Board cell key ("row,col") used for last-move highlighting and DOM data attributes. */
export function checkersKey(row: number, col: number): string {
	return `${row},${col}`;
}

/** Human square label: columns A–H left→right, ranks 8→1 top→bottom (A8 is the top-left). */
export function checkersCellLabel(row: number, col: number): string {
	return `${'ABCDEFGH'[col]}${CHECKERS_SIZE - row}`;
}

export function checkersIsDark(row: number, col: number): boolean {
	return (row + col) % 2 === 1;
}

function isPos(value: unknown): value is Pos {
	return (
		Array.isArray(value) &&
		value.length === 2 &&
		typeof value[0] === 'number' &&
		typeof value[1] === 'number' &&
		Number.isInteger(value[0]) &&
		Number.isInteger(value[1]) &&
		inBounds(value[0], value[1])
	);
}

function cloneBoard(board: CheckersBoard): CheckersBoard {
	return board.map((row) => row.map((piece) => (piece ? { ...piece } : null)));
}

function samePos(a: Pos | null, b: Pos): boolean {
	return Boolean(a && a[0] === b[0] && a[1] === b[1]);
}

interface Jump {
	to: Pos;
	captured: Pos;
}

/** All jumps available to the piece at (row, col) (men and kings may capture in any direction). */
function jumpsFrom(board: CheckersBoard, row: number, col: number): Jump[] {
	const piece = board[row]?.[col];
	if (!piece) return [];
	const jumps: Jump[] = [];
	for (const [dr, dc] of DIAGONALS) {
		const mr = row + dr;
		const mc = col + dc;
		const lr = row + 2 * dr;
		const lc = col + 2 * dc;
		if (!inBounds(lr, lc)) continue;
		const middle = board[mr]?.[mc];
		if (!middle || middle.role === piece.role) continue;
		if (board[lr]?.[lc] !== null) continue;
		jumps.push({ to: [lr, lc], captured: [mr, mc] });
	}
	return jumps;
}

/** Quiet one-square moves for the piece at (row, col): men forward only, kings both ways. */
function stepsFrom(board: CheckersBoard, row: number, col: number): Pos[] {
	const piece = board[row]?.[col];
	if (!piece) return [];
	const steps: Pos[] = [];
	for (const [dr, dc] of DIAGONALS) {
		if (!piece.king && dr !== forwardDir(piece.role)) continue;
		const nr = row + dr;
		const nc = col + dc;
		if (!inBounds(nr, nc)) continue;
		if (board[nr]?.[nc] !== null) continue;
		steps.push([nr, nc]);
	}
	return steps;
}

function piecesOf(board: CheckersBoard, role: Role): Pos[] {
	const out: Pos[] = [];
	for (let r = 0; r < CHECKERS_SIZE; r += 1) {
		for (let c = 0; c < CHECKERS_SIZE; c += 1) {
			const piece = board[r]?.[c];
			if (piece && piece.role === role) out.push([r, c]);
		}
	}
	return out;
}

function hasAnyCapture(board: CheckersBoard, role: Role): boolean {
	for (const [r, c] of piecesOf(board, role)) {
		if (jumpsFrom(board, r, c).length > 0) return true;
	}
	return false;
}

function hasAnyLegalMove(board: CheckersBoard, role: Role): boolean {
	for (const [r, c] of piecesOf(board, role)) {
		if (jumpsFrom(board, r, c).length > 0) return true;
	}
	for (const [r, c] of piecesOf(board, role)) {
		if (stepsFrom(board, r, c).length > 0) return true;
	}
	return false;
}

/**
 * Legal destinations for the piece at `from` for `role` right now (respects turn, mandatory
 * capture and an in-progress multi-jump). Used by the board to highlight tappable squares.
 */
export function checkersLegalTargets(state: CheckersState, role: Role, from: Pos): Pos[] {
	if (state.status !== 'playing' || state.turn !== role) return [];
	if (!isPos(from)) return [];
	const piece = state.board[from[0]]?.[from[1]];
	if (!piece || piece.role !== role) return [];
	if (state.must_continue && !samePos(state.must_continue, from)) return [];
	const jumps = jumpsFrom(state.board, from[0], from[1]);
	if (jumps.length > 0) return jumps.map((jump) => jump.to);
	if (state.must_continue) return [];
	if (hasAnyCapture(state.board, role)) return [];
	return stepsFrom(state.board, from[0], from[1]);
}

/** Keys ("row,col") of the viewer's pieces that currently have at least one legal move. */
export function checkersSelectablePieces(state: CheckersState, role: Role): string[] {
	if (state.status !== 'playing' || state.turn !== role) return [];
	if (state.must_continue) {
		const [r, c] = state.must_continue;
		return jumpsFrom(state.board, r, c).length > 0 ? [checkersKey(r, c)] : [];
	}
	const capturesExist = hasAnyCapture(state.board, role);
	const selectable: string[] = [];
	for (const [r, c] of piecesOf(state.board, role)) {
		const canMove = capturesExist
			? jumpsFrom(state.board, r, c).length > 0
			: stepsFrom(state.board, r, c).length > 0;
		if (canMove) selectable.push(checkersKey(r, c));
	}
	return selectable;
}

function initialBoard(): CheckersBoard {
	const board: CheckersBoard = Array.from({ length: CHECKERS_SIZE }, () =>
		Array<CheckersPiece | null>(CHECKERS_SIZE).fill(null)
	);
	for (let r = 0; r < CHECKERS_SIZE; r += 1) {
		for (let c = 0; c < CHECKERS_SIZE; c += 1) {
			if (!checkersIsDark(r, c)) continue;
			if (r <= 2) board[r][c] = { role: 'partner', king: false };
			else if (r >= 5) board[r][c] = { role: 'owner', king: false };
		}
	}
	return board;
}

export const checkers: GameModule<CheckersState, CheckersMove> = {
	id: 'checkers',
	title: 'Checkers',
	tagline: 'Jump and crown a king',
	icon: 'crown',
	tone: 'bg-[var(--coral)] text-[var(--on-accent)]',
	howTo:
		'Move one square diagonally forward, or jump an adjacent opponent piece to an empty square. Jumps are mandatory; multi-jumps continue with the same piece. Reach the far row to become a king (kings move and jump both ways).',

	createInitialState(): CheckersState {
		return {
			v: 1,
			board: initialBoard(),
			turn: 'owner',
			status: 'playing',
			winner: null,
			must_continue: null,
			quiet_plies: 0,
			last_move: null
		};
	},

	acceptsMove(state, role) {
		return state.status === 'playing' && state.turn === role;
	},

	turn(state) {
		return state.status === 'playing' ? state.turn : null;
	},

	applyMove(state, role, move): GameMoveResult<CheckersState> {
		if (state.status !== 'playing') throw new GameRuleError('This game is already over.');
		if (state.turn !== role) throw new GameRuleError('It’s not your turn yet.');
		const raw = move as { from?: unknown; to?: unknown } | null;
		if (!raw || !isPos(raw.from) || !isPos(raw.to)) {
			throw new GameRuleError('Pick a piece and a valid destination square.');
		}
		const from: Pos = [raw.from[0], raw.from[1]];
		const to: Pos = [raw.to[0], raw.to[1]];
		const piece = state.board[from[0]][from[1]];
		if (!piece || piece.role !== role) throw new GameRuleError('Pick one of your own pieces.');
		if (state.board[to[0]][to[1]] !== null) throw new GameRuleError('That square is not empty.');
		const dr = to[0] - from[0];
		const dc = to[1] - from[1];
		const dist = Math.abs(dr);
		if (Math.abs(dc) !== dist || dist === 0) throw new GameRuleError('Pieces move diagonally.');
		if (dist > 2) throw new GameRuleError('A piece moves one square, or jumps to the square beyond an opponent.');

		if (state.must_continue && !samePos(state.must_continue, from)) {
			throw new GameRuleError('Keep jumping with the same piece.');
		}
		const isJump = dist === 2;
		let captured: Pos | null = null;
		if (isJump) {
			const mr = from[0] + dr / 2;
			const mc = from[1] + dc / 2;
			const middle = state.board[mr]?.[mc];
			if (!middle || middle.role === role) throw new GameRuleError('There is nothing to jump over.');
			captured = [mr, mc];
		} else {
			if (state.must_continue) throw new GameRuleError('Keep jumping with the same piece.');
			if (hasAnyCapture(state.board, role)) {
				throw new GameRuleError('A jump is available — you must take it.');
			}
			if (!piece.king && dr !== forwardDir(role)) {
				throw new GameRuleError('That piece can only move forward.');
			}
		}

		const board = cloneBoard(state.board);
		board[from[0]][from[1]] = null;
		if (captured) board[captured[0]][captured[1]] = null;
		const moved: CheckersPiece = { role, king: piece.king };
		let promoted = false;
		if (!moved.king && to[0] === backRank(role)) {
			moved.king = true;
			promoted = true;
		}
		board[to[0]][to[1]] = moved;

		let nextTurn: Role | null = role;
		let mustContinue: Pos | null = null;
		let status: CheckersState['status'] = 'playing';
		let winner: Role | null = null;
		let quietPlies = isJump ? 0 : state.quiet_plies + 1;

		const canJumpAgain = isJump && !promoted && jumpsFrom(board, to[0], to[1]).length > 0;
		if (canJumpAgain) {
			mustContinue = [to[0], to[1]];
		} else {
			nextTurn = otherRole(role);
			if (!hasAnyLegalMove(board, nextTurn)) {
				status = 'won';
				winner = role;
				nextTurn = null;
			} else if (quietPlies >= CHECKERS_DRAW_PLIES) {
				status = 'draw';
				winner = null;
				nextTurn = null;
			}
		}
		if (status !== 'playing') {
			mustContinue = null;
			quietPlies = status === 'draw' ? quietPlies : 0;
		}

		const last_move: GameLastMove = {
			role,
			kind: isJump ? 'jump' : 'move',
			cells: [checkersKey(from[0], from[1]), checkersKey(to[0], to[1])],
			description: isJump
				? `${checkersCellLabel(from[0], from[1])} × ${checkersCellLabel(to[0], to[1])}`
				: `${checkersCellLabel(from[0], from[1])} → ${checkersCellLabel(to[0], to[1])}`,
			...(captured ? { captured: checkersKey(captured[0], captured[1]) } : {}),
			...(promoted ? { promoted: true } : {})
		};
		const next: CheckersState = {
			...state,
			board,
			turn: nextTurn,
			status,
			winner,
			must_continue: mustContinue,
			quiet_plies: quietPlies,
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
		if (state.turn !== viewer) return null;
		if (state.must_continue) return 'Jump again with the same piece!';
		if (hasAnyCapture(state.board, viewer)) return 'A jump is available — tap a glowing piece.';
		return 'Tap one of your pieces, then a highlighted square.';
	}
};

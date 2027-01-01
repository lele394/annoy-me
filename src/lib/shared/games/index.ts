// Mini-game registry: the single list of games the app knows about. Library order follows
// GAME_IDS. To add a game: create `games/<name>.ts` exporting a GameModule, add its id to
// `GameId`/`GAME_IDS` in types.ts, then register it here (and add a board component branch).
import type { Role } from '../types.ts';
import { checkers, type CheckersMove, type CheckersState } from './checkers.ts';
import { battleship, type BattleshipMove, type BattleshipState } from './battleship.ts';
import { power4, type Power4Move, type Power4State } from './power4.ts';
import { ticTacToe, type TicTacToeMove, type TicTacToeState } from './tic-tac-toe.ts';
import { GAME_IDS, type AnyGameModule, type GameId, type GameLastMove } from './types.ts';

export * from './types.ts';
export {
	ticTacToe,
	power4,
	checkers,
	battleship,
	type TicTacToeState,
	type TicTacToeMove,
	type Power4State,
	type Power4Move,
	type CheckersState,
	type CheckersMove,
	type BattleshipState,
	type BattleshipMove
};
export { POWER4_ROWS, POWER4_COLS, formatPower4Cell, power4ColumnLabel } from './power4.ts';
export {
	CHECKERS_SIZE,
	CHECKERS_DRAW_PLIES,
	checkersKey,
	checkersCellLabel,
	checkersIsDark,
	checkersLegalTargets,
	checkersSelectablePieces
} from './checkers.ts';
export {
	BATTLESHIP_SIZE,
	BATTLESHIP_FLEET,
	battleshipKey,
	battleshipCellLabel,
	battleshipShipCells,
	battleshipCellsInBounds,
	randomBattleshipFleet,
	type BattleshipShip
} from './battleship.ts';

export type {
	BattleshipFleet,
	BattleshipShipSpec,
	BattleshipShot,
	BattleshipOrientation
} from './battleship.ts';

/** Union of every concrete game state (each includes the required `last_move` field). */
export type GameState = TicTacToeState | CheckersState | BattleshipState | Power4State;
export type GameMove = TicTacToeMove | CheckersMove | BattleshipMove | Power4Move;

/** All game modules keyed by id. */
export const GAME_MODULES: Record<GameId, AnyGameModule> = {
	'tic-tac-toe': ticTacToe,
	checkers,
	battleship,
	'power-4': power4
};

/** Library order (metadata + logic for the whole game library). */
export const GAME_LIST: readonly AnyGameModule[] = GAME_IDS.map((id) => GAME_MODULES[id]);

/** Resolve a game module by id; returns null for unknown ids (never throws). */
export function getGameModule(id: string | null | undefined): AnyGameModule | null {
	if (!id || !(GAME_IDS as readonly string[]).includes(id)) return null;
	return GAME_MODULES[id as GameId];
}

/**
 * Wire snapshot of one game, always redacted for the requesting viewer (`viewFor`) and always
 * carrying the required `last_move` field (top-level copy of `state.last_move`; null before the
 * first move; never omitted).
 */
export interface MiniGameSnapshot<TState extends GameState = GameState> {
	id: string;
	gameId: GameId;
	status: 'active' | 'finished';
	state: TState;
	last_move: GameLastMove | null;
	turn: Role | null;
	winner: Role | null;
	createdBy: Role;
	createdAt: string;
	updatedAt: string;
	finishedAt: string | null;
}

/**
 * Open vote to stop the active game and start another one (must be accepted by the other person).
 * `targetTitle` is the human game title for display/notifications.
 */
export interface GameVote {
	id: string;
	gameId: string;
	proposer: Role;
	targetGameId: GameId;
	targetTitle: string;
	createdAt: string;
}

/** Response shape for every game endpoint: latest snapshot (active or finished) + open vote. */
export interface GameStateResponse {
	game: MiniGameSnapshot | null;
	vote: GameVote | null;
}

/** Alias kept for the GET current endpoint typing. */
export type CurrentGameResponse = GameStateResponse;

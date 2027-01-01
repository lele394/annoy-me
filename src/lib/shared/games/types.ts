// Mini-game framework contract (framework-free; shared by server validation, snapshot redaction,
// client boards and unit tests). Adding a new game = implement `GameModule` in its own file and
// register it in `games/index.ts` — nothing else needs to change.
//
// REQUIRED last-move contract (enforced by the type system + `applyGameMove()` runtime guard):
//  - every game state carries `last_move` (null before the first move; NEVER omitted),
//  - every `applyMove()` returns a non-null `last_move` and puts the same object on `state.last_move`,
//  - every module implements `display_last_move(state)` returning the cells to highlight + label.
import type { Role } from '../types.ts';

export type GameId = 'tic-tac-toe' | 'checkers' | 'battleship' | 'power-4';

/** Games in library order; keep in sync with `GameId` (satisfies check below). */
export const GAME_IDS = ['tic-tac-toe', 'checkers', 'battleship', 'power-4'] as const satisfies readonly GameId[];

export type GameLastMoveKind = 'place' | 'move' | 'jump' | 'shot' | 'claim';

/**
 * REQUIRED last-move record. Every applied move must produce one; the service persists it in the
 * `games.last_move_json` column (NOT NULL) and clients read it from `state.last_move` / snapshot
 * `last_move` so the board can highlight what just happened even hours later.
 */
export interface GameLastMove {
	/** The player who made the move. */
	role: Role;
	/**
	 * Board cell keys affected by the move, in the module's own key format (e.g. "4" for the
	 * centre Tic-Tac-Toe square, "3,2" for a checkers/power-4/battleship square). The board
	 * highlights exactly these cells.
	 */
	cells: string[];
	/** Short human description of the move, e.g. "B2", "e2 → e4" or "D4 — hit!". */
	description: string;
	/** Kind of move (for styling / UI behaviour). */
	kind: GameLastMoveKind;
	/** Optional game-specific public payload (never hidden information for the opponent). */
	[key: string]: unknown;
}

/** Return type of each game's required `display_last_move(state)` function. */
export interface LastMoveDisplay {
	hasMove: boolean;
	role: Role | null;
	/** Cells to highlight as the last move (must match the board's own cell keys). */
	cells: string[];
	description: string;
	kind: GameLastMoveKind | null;
}

/** Base state every game state extends: `last_move` is a required property. */
export interface GameStateBase {
	last_move: GameLastMove | null;
}

export interface GameOutcome {
	status: 'playing' | 'won' | 'draw';
	winner: Role | null;
}

/** Result of applying one move: `last_move` is required and non-null. */
export interface GameMoveResult<TState extends GameStateBase> {
	state: TState;
	last_move: GameLastMove;
}

/** Thrown by game modules for illegal moves / rule violations (turned into 400 invalid_move). */
export class GameRuleError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'GameRuleError';
	}
}

export interface GameModule<TState extends GameStateBase = GameStateBase, TMove = unknown> {
	id: GameId;
	title: string;
	tagline: string;
	/** Icon.svelte icon name used in the Home widget, library cards and game sheet. */
	icon: string;
	/** Tailwind background/text classes for the icon chip (same tokens as Home widgets). */
	tone: string;
	/** Short rules / how-to-play sentence shown in the library and game sheet. */
	howTo: string;
	/** Fresh game state; MUST include `last_move: null`. */
	createInitialState(): TState;
	/**
	 * True when `role` may make a move right now. Turn-based games check the turn; games with a
	 * simultaneous setup phase (Battleship fleet placement) may accept moves from either player.
	 */
	acceptsMove(state: TState, role: Role): boolean;
	/** Whose turn it is for display, or null when the game is over (or nobody's turn yet). */
	turn(state: TState): Role | null;
	/**
	 * Validate and apply one move. Must throw `GameRuleError` with a friendly message for illegal
	 * input and MUST return a result with a non-null `last_move` (also stored on `state.last_move`).
	 */
	applyMove(state: TState, role: Role, move: TMove): GameMoveResult<TState>;
	/** Outcome of the current state (win/draw/playing). */
	outcome(state: TState): GameOutcome;
	/**
	 * REQUIRED: display information for the last move. Every game must highlight the last move's
	 * cells and describe it (the game sheet shows this and the board rings these cells).
	 */
	display_last_move(state: TState): LastMoveDisplay;
	/** Optional viewer-specific status sentence (e.g. Battleship placement/battle wording). */
	statusText?(state: TState, viewer: Role, names: Record<Role, string>): string;
	/** Optional action hint for the viewer (what tapping does right now). */
	actionHint?(state: TState, viewer: Role, names: Record<Role, string>): string | null;
	/** Optional redaction of hidden information before a state is sent to `viewer`. */
	viewFor?(state: TState, viewer: Role): TState;
}

/** Heterogeneous registry entry type (each module keeps its own concrete state/move types). */
// biome-ignore lint/suspicious/noExplicitAny: each game module keeps its own concrete state/move types
export type AnyGameModule = GameModule<any, any>;

export function otherRole(role: Role): Role {
	return role === 'owner' ? 'partner' : 'owner';
}

/** Build the standard last-move display from a state's required `last_move` field. */
export function lastMoveDisplayOf(state: GameStateBase): LastMoveDisplay {
	const move = state.last_move;
	if (!move) return { hasMove: false, role: null, cells: [], description: '', kind: null };
	return {
		hasMove: true,
		role: move.role,
		cells: [...move.cells],
		description: move.description,
		kind: move.kind
	};
}

export interface AppliedGameMove<TState extends GameStateBase = GameStateBase> {
	state: TState;
	last_move: GameLastMove;
}

/**
 * Server-side guard around `module.applyMove`: checks the turn and enforces the required
 * `last_move` field at runtime (so a new game module can never silently omit it). Throws
 * `GameRuleError` for rule violations and a plain Error (500) for a broken module.
 */
export function applyGameMove<TState extends GameStateBase>(
	module: AnyGameModule,
	state: TState,
	role: Role,
	move: unknown
): AppliedGameMove<TState> {
	if (!module.acceptsMove(state, role)) {
		throw new GameRuleError(
			module.turn(state) === role ? 'You can’t move right now.' : 'It’s not your turn yet.'
		);
	}
	const result = module.applyMove(state, role, move) as GameMoveResult<TState> | null;
	if (!result || typeof result !== 'object') {
		throw new Error(`Game module ${module.id} returned no move result`);
	}
	const lastMove = result.last_move;
	if (
		!lastMove ||
		typeof lastMove !== 'object' ||
		lastMove.role !== role ||
		!Array.isArray(lastMove.cells) ||
		typeof lastMove.description !== 'string' ||
		!lastMove.description.length
	) {
		throw new Error(`Game module ${module.id} did not return a required last_move`);
	}
	if (
		!result.state ||
		typeof result.state !== 'object' ||
		!Object.hasOwn(result.state, 'last_move') ||
		!result.state.last_move ||
		result.state.last_move.role !== role ||
		result.state.last_move.description !== lastMove.description
	) {
		throw new Error(`Game module ${module.id} state is missing the required last_move field`);
	}
	return { state: result.state, last_move: lastMove };
}

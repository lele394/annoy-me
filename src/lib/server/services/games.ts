import { db, tx } from '../db';
import { ApiError } from '../http';
import { newId } from '../ids';
import {
	applyGameMove,
	getGameModule,
	GameRuleError,
	otherRole,
	type GameId,
	type GameLastMove,
	type GameState,
	type MiniGameSnapshot
} from '#lib/shared/games/index.ts';
import type { Role } from '#lib/shared/types.ts';
import type { AuthContext } from './auth.ts';
import { publishLiveEvent } from './live-events.ts';

interface GameRow {
	id: string;
	game_type: string;
	status: 'active' | 'finished' | 'abandoned';
	state_json: string;
	last_move_json: string;
	turn_role: Role | null;
	winner_role: Role | null;
	created_by: Role;
	created_at: number;
	updated_at: number;
	finished_at: number | null;
}

function iso(ms: number): string {
	return new Date(ms).toISOString();
}

function getRow(id: string): GameRow | undefined {
	return db().prepare('SELECT * FROM games WHERE id = ?').get(id) as GameRow | undefined;
}

function moduleForRow(row: GameRow) {
	const module = getGameModule(row.game_type);
	if (!module) throw new ApiError(500, 'internal_error', 'Saved game type is not supported.');
	return module;
}

function parseState(row: GameRow): GameState {
	let parsed: unknown;
	try {
		parsed = JSON.parse(row.state_json);
	} catch {
		throw new ApiError(500, 'internal_error', 'Saved game state is unreadable.');
	}
	if (!parsed || typeof parsed !== 'object' || !Object.prototype.hasOwnProperty.call(parsed, 'last_move')) {
		throw new ApiError(500, 'internal_error', 'Saved game state is missing its last_move field.');
	}
	return parsed as GameState;
}

/** Build the viewer-specific wire snapshot (hidden information redacted through the game module). */
function toSnapshot(row: GameRow, viewer: Role): MiniGameSnapshot {
	const module = moduleForRow(row);
	const fullState = parseState(row);
	const state = (module.viewFor ? module.viewFor(fullState, viewer) : fullState) as GameState;
	const active = row.status === 'active';
	return {
		id: row.id,
		gameId: row.game_type as GameId,
		status: active ? 'active' : 'finished',
		state,
		// Required field: always present on the snapshot and mirrored in state.last_move.
		last_move: state.last_move ?? null,
		turn: active ? (module.turn(state) ?? null) : null,
		winner: row.winner_role,
		createdBy: row.created_by,
		createdAt: iso(row.created_at),
		updatedAt: iso(row.updated_at),
		finishedAt: row.finished_at ? iso(row.finished_at) : null
	};
}

function publishGameChanged(auth: AuthContext): void {
	publishLiveEvent({ v: 1, type: 'game' }, { sourceDeviceId: auth.device.id });
}

/**
 * The pair's current game, redacted for the caller: the active game if there is one, otherwise the
 * most recently finished game (so an open game sheet on the other device can show the result).
 */
export function getCurrentGame(auth: AuthContext): MiniGameSnapshot | null {
	const database = db();
	const active = database
		.prepare("SELECT * FROM games WHERE status = 'active' LIMIT 1")
		.get() as GameRow | undefined;
	if (active) return toSnapshot(active, auth.user.role);
	const finished = database
		.prepare(
			"SELECT * FROM games WHERE status = 'finished' ORDER BY finished_at DESC, updated_at DESC LIMIT 1"
		)
		.get() as GameRow | undefined;
	return finished ? toSnapshot(finished, auth.user.role) : null;
}

/**
 * Start a new game from the library. Only one game may be active at a time: any existing active
 * game is marked 'abandoned' in the same transaction before the new row is inserted (the partial
 * unique index `games_single_active` enforces it in the database too).
 */
export function createGame(auth: AuthContext, gameId: GameId): MiniGameSnapshot {
	const module = getGameModule(gameId);
	if (!module) throw new ApiError(400, 'validation_error', 'That game is not in the library.');
	const state = module.createInitialState() as GameState;
	if (!state || typeof state !== 'object' || !Object.prototype.hasOwnProperty.call(state, 'last_move')) {
		throw new Error(`Game module ${gameId} initial state is missing the required last_move field`);
	}
	if (state.last_move !== null) {
		throw new Error(`Game module ${gameId} initial state must have last_move: null`);
	}
	const id = newId('gam', 16);
	const now = Date.now();
	tx((database) => {
		database
			.prepare(
				"UPDATE games SET status = 'abandoned', finished_at = ?, updated_at = ? WHERE status = 'active'"
			)
			.run(now, now);
		database
			.prepare(
				`INSERT INTO games
				   (id, game_type, status, state_json, last_move_json, turn_role, winner_role, created_by, created_at, updated_at, finished_at)
				 VALUES (?, ?, 'active', ?, ?, ?, NULL, ?, ?, ?, NULL)`
			)
			.run(
				id,
				gameId,
				JSON.stringify(state),
				JSON.stringify(state.last_move ?? null),
				module.turn(state) ?? null,
				auth.user.role,
				now,
				now
			);
	});
	publishGameChanged(auth);
	const row = getRow(id);
	if (!row) throw new ApiError(500, 'internal_error', 'Could not save the new game.');
	return toSnapshot(row, auth.user.role);
}

/**
 * Apply one move to the active game. Turn / rules are validated by the shared game module via
 * `applyGameMove()` (which also enforces the required non-null `last_move` result and state field);
 * rule violations become `400 invalid_move`. A winning/drawing move finishes the game.
 */
export function submitGameMove(auth: AuthContext, gameId: string, move: unknown): MiniGameSnapshot {
	const row = getRow(gameId);
	if (!row) throw new ApiError(404, 'not_found', 'That game could not be found.');
	if (row.status !== 'active') throw new ApiError(409, 'game_over', 'That game is already over.');
	const module = moduleForRow(row);
	const state = parseState(row);
	let applied: { state: GameState; last_move: GameLastMove };
	try {
		applied = applyGameMove(module, state, auth.user.role, move);
	} catch (err) {
		if (err instanceof GameRuleError) throw new ApiError(400, 'invalid_move', err.message);
		throw err;
	}
	const outcome = module.outcome(applied.state);
	const finished = outcome.status !== 'playing';
	const now = Date.now();
	tx((database) => {
		database
			.prepare(
				`UPDATE games
				 SET state_json = ?, last_move_json = ?, turn_role = ?, winner_role = ?, status = ?,
				     updated_at = ?, finished_at = ?
				 WHERE id = ? AND status = 'active'`
			)
			.run(
				JSON.stringify(applied.state),
				JSON.stringify(applied.last_move),
				finished ? null : (module.turn(applied.state) ?? null),
				finished ? outcome.winner : null,
				finished ? 'finished' : 'active',
				now,
				finished ? now : null,
				row.id
			);
	});
	publishGameChanged(auth);
	const saved = getRow(row.id);
	if (!saved) throw new ApiError(500, 'internal_error', 'Could not save that move.');
	return toSnapshot(saved, auth.user.role);
}

/** End the active game early: the other person wins. */
export function resignGame(auth: AuthContext, gameId: string): MiniGameSnapshot {
	const row = getRow(gameId);
	if (!row) throw new ApiError(404, 'not_found', 'That game could not be found.');
	if (row.status !== 'active') throw new ApiError(409, 'game_over', 'That game is already over.');
	const winner = otherRole(auth.user.role);
	const now = Date.now();
	tx((database) => {
		database
			.prepare(
				`UPDATE games
				 SET status = 'finished', winner_role = ?, turn_role = NULL, updated_at = ?, finished_at = ?
				 WHERE id = ? AND status = 'active'`
			)
			.run(winner, now, now, row.id);
	});
	publishGameChanged(auth);
	const saved = getRow(row.id);
	if (!saved) throw new ApiError(500, 'internal_error', 'Could not end that game.');
	return toSnapshot(saved, auth.user.role);
}

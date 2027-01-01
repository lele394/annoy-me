import type { DatabaseSync } from 'node:sqlite';
import { db, tx } from '../db';
import { ApiError } from '../http';
import { newId } from '../ids';
import {
	applyGameMove,
	getGameModule,
	GameRuleError,
	otherRole,
	type AnyGameModule,
	type GameId,
	type GameLastMove,
	type GameState,
	type GameStateResponse,
	type GameVote,
	type MiniGameSnapshot
} from '#lib/shared/games/index.ts';
import type { Role } from '#lib/shared/types.ts';
import type { AuthContext } from './auth.ts';
import { publishLiveEvent } from './live-events.ts';
import { enqueueGamePush, notifyPushQueued } from './push.ts';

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

interface GameVoteRow {
	id: string;
	game_id: string;
	proposer: Role;
	target_game_type: string;
	status: 'pending' | 'accepted' | 'declined' | 'cancelled';
	created_at: number;
	resolved_at: number | null;
	resolved_by: Role | null;
}

function iso(ms: number): string {
	return new Date(ms).toISOString();
}

function getRow(id: string): GameRow | undefined {
	return db().prepare('SELECT * FROM games WHERE id = ?').get(id) as GameRow | undefined;
}

function getActiveRow(): GameRow | undefined {
	return db().prepare("SELECT * FROM games WHERE status = 'active' LIMIT 1").get() as GameRow | undefined;
}

function moduleForRow(row: GameRow): AnyGameModule {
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

/** Validated fresh state + module for a game id (throws 400 for unknown ids). */
function freshGame(gameId: GameId): { module: AnyGameModule; state: GameState } {
	const module = getGameModule(gameId);
	if (!module) throw new ApiError(400, 'validation_error', 'That game is not in the library.');
	const state = module.createInitialState() as GameState;
	if (!state || typeof state !== 'object' || !Object.prototype.hasOwnProperty.call(state, 'last_move')) {
		throw new Error(`Game module ${gameId} initial state is missing the required last_move field`);
	}
	if (state.last_move !== null) {
		throw new Error(`Game module ${gameId} initial state must have last_move: null`);
	}
	return { module, state };
}

function insertActiveGame(
	database: DatabaseSync,
	input: {
		id: string;
		gameId: GameId;
		module: AnyGameModule;
		state: GameState;
		createdBy: Role;
		now: number;
	}
): void {
	database
		.prepare(
			`INSERT INTO games
			   (id, game_type, status, state_json, last_move_json, turn_role, winner_role, created_by, created_at, updated_at, finished_at)
			 VALUES (?, ?, 'active', ?, ?, ?, NULL, ?, ?, ?, NULL)`
		)
		.run(
			input.id,
			input.gameId,
			JSON.stringify(input.state),
			JSON.stringify(input.state.last_move ?? null),
			input.module.turn(input.state) ?? null,
			input.createdBy,
			input.now,
			input.now
		);
}

/** Cancel the (at most one) open switch vote — e.g. when a game ends or is resigned. */
function cancelPendingVotes(database: DatabaseSync, now: number, gameId?: string): void {
	if (gameId) {
		database
			.prepare(
				"UPDATE game_votes SET status = 'cancelled', resolved_at = ? WHERE game_id = ? AND status = 'pending'"
			)
			.run(now, gameId);
	} else {
		database
			.prepare("UPDATE game_votes SET status = 'cancelled', resolved_at = ? WHERE status = 'pending'")
			.run(now);
	}
}

function pendingVoteRow(gameId?: string): GameVoteRow | undefined {
	const row = db()
		.prepare("SELECT * FROM game_votes WHERE status = 'pending' LIMIT 1")
		.get() as GameVoteRow | undefined;
	if (!row) return undefined;
	if (gameId && row.game_id !== gameId) return undefined;
	return row;
}

function voteToApi(row: GameVoteRow): GameVote {
	const module = getGameModule(row.target_game_type);
	return {
		id: row.id,
		gameId: row.game_id,
		proposer: row.proposer,
		targetGameId: row.target_game_type as GameId,
		targetTitle: module?.title ?? row.target_game_type,
		createdAt: iso(row.created_at)
	};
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
	const active = getActiveRow();
	if (active) return toSnapshot(active, auth.user.role);
	const finished = db()
		.prepare(
			"SELECT * FROM games WHERE status = 'finished' ORDER BY finished_at DESC, updated_at DESC LIMIT 1"
		)
		.get() as GameRow | undefined;
	return finished ? toSnapshot(finished, auth.user.role) : null;
}

/** Latest game snapshot + any open switch vote for the viewer (every game endpoint returns this). */
export function getGameState(auth: AuthContext): GameStateResponse {
	const game = getCurrentGame(auth);
	const row = pendingVoteRow();
	const vote = row && game && game.status === 'active' && row.game_id === game.id ? voteToApi(row) : null;
	return { game, vote };
}

/**
 * Start a new game from the library — only possible when no game is active. While a game is
 * running, starting another one needs the other person's agreement (`createGameVote`). Sends the
 * "A has challenged you to a game of …" push to the other person.
 */
export function createGame(auth: AuthContext, gameId: GameId): MiniGameSnapshot {
	if (getActiveRow()) {
		throw new ApiError(409, 'vote_required', 'A game is already running — offer a switch vote first.');
	}
	const { module, state } = freshGame(gameId);
	const id = newId('gam', 16);
	const now = Date.now();
	let created = false;
	tx((database) => {
		// Re-check inside the transaction (single writer): never create a second active game.
		if (
			database.prepare("SELECT 1 FROM games WHERE status = 'active' LIMIT 1").get() !== undefined
		) {
			throw new ApiError(409, 'vote_required', 'A game is already running — offer a switch vote first.');
		}
		cancelPendingVotes(database, now);
		insertActiveGame(database, { id, gameId, module, state, createdBy: auth.user.role, now });
		enqueueGamePush(
			database,
			{
				senderId: auth.user.id,
				senderName: auth.user.displayName,
				action: 'challenge',
				gameTitle: module.title
			},
			now
		);
		created = true;
	});
	if (!created) throw new ApiError(500, 'internal_error', 'Could not save the new game.');
	notifyPushQueued();
	publishGameChanged(auth);
	const row = getRow(id);
	if (!row) throw new ApiError(500, 'internal_error', 'Could not save the new game.');
	return toSnapshot(row, auth.user.role);
}

/**
 * Apply one move to the active game. Turn / rules are validated by the shared game module via
 * `applyGameMove()` (which also enforces the required non-null `last_move` result and state field);
 * rule violations become `400 invalid_move`. A winning/drawing move finishes the game and cancels
 * any open switch vote.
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
		if (finished) cancelPendingVotes(database, now, row.id);
	});
	publishGameChanged(auth);
	const saved = getRow(row.id);
	if (!saved) throw new ApiError(500, 'internal_error', 'Could not save that move.');
	return toSnapshot(saved, auth.user.role);
}

/** End the active game early: the other person wins (and any open switch vote is cancelled). */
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
		cancelPendingVotes(database, now, row.id);
	});
	publishGameChanged(auth);
	const saved = getRow(row.id);
	if (!saved) throw new ApiError(500, 'internal_error', 'Could not end that game.');
	return toSnapshot(saved, auth.user.role);
}

/**
 * Offer to stop the running game and start another one. Only one vote is open at a time (a new
 * offer replaces the previous one); the other person must accept it. Sends the
 * "{name} has offered to switch game to …" push to the other person.
 */
export function createGameVote(
	auth: AuthContext,
	gameId: string,
	targetGameId: GameId
): GameStateResponse {
	const row = getRow(gameId);
	if (!row) throw new ApiError(404, 'not_found', 'That game could not be found.');
	if (row.status !== 'active') throw new ApiError(409, 'game_over', 'That game is already over.');
	const targetModule = getGameModule(targetGameId);
	if (!targetModule) throw new ApiError(400, 'validation_error', 'That game is not in the library.');

	const existing = pendingVoteRow();
	if (
		existing &&
		existing.game_id === row.id &&
		existing.proposer === auth.user.role &&
		existing.target_game_type === targetGameId
	) {
		// Same offer again: idempotent, no duplicate push/live event.
		return getGameState(auth);
	}
	const id = newId('gvt', 12);
	const now = Date.now();
	tx((database) => {
		cancelPendingVotes(database, now);
		database
			.prepare(
				`INSERT INTO game_votes (id, game_id, proposer, target_game_type, status, created_at)
				 VALUES (?, ?, ?, ?, 'pending', ?)`
			)
			.run(id, row.id, auth.user.role, targetGameId, now);
		enqueueGamePush(
			database,
			{
				senderId: auth.user.id,
				senderName: auth.user.displayName,
				action: 'vote',
				gameTitle: targetModule.title
			},
			now
		);
	});
	notifyPushQueued();
	publishGameChanged(auth);
	return getGameState(auth);
}

/**
 * Accept the open switch vote (only the other person, never the proposer): the current game is
 * marked abandoned and the target game becomes the new active game in one transaction. Sends the
 * challenge push to the proposer and wakes both apps.
 */
export function acceptGameVote(auth: AuthContext, gameId: string): GameStateResponse {
	const vote = pendingVoteRow(gameId);
	if (!vote) throw new ApiError(404, 'not_found', 'There is no open switch vote for this game.');
	if (vote.proposer === auth.user.role) {
		throw new ApiError(400, 'invalid_vote', 'Only the other person can accept your offer.');
	}
	const oldGame = getRow(gameId);
	if (!oldGame) throw new ApiError(404, 'not_found', 'That game could not be found.');
	if (oldGame.status !== 'active') throw new ApiError(409, 'game_over', 'That game is already over.');
	const targetGameId = vote.target_game_type as GameId;
	const { module, state } = freshGame(targetGameId);
	const newGameId = newId('gam', 16);
	const now = Date.now();
	tx((database) => {
		database
			.prepare(
				"UPDATE game_votes SET status = 'accepted', resolved_at = ?, resolved_by = ? WHERE id = ? AND status = 'pending'"
			)
			.run(now, auth.user.role, vote.id);
		database
			.prepare("UPDATE games SET status = 'abandoned', finished_at = ?, updated_at = ? WHERE id = ? AND status = 'active'")
			.run(now, now, oldGame.id);
		insertActiveGame(database, {
			id: newGameId,
			gameId: targetGameId,
			module,
			state,
			createdBy: auth.user.role,
			now
		});
		enqueueGamePush(
			database,
			{
				senderId: auth.user.id,
				senderName: auth.user.displayName,
				action: 'challenge',
				gameTitle: module.title
			},
			now
		);
	});
	notifyPushQueued();
	publishGameChanged(auth);
	return getGameState(auth);
}

/** Decline someone else's offer, or cancel your own open offer. The active game stays untouched. */
export function declineGameVote(auth: AuthContext, gameId: string): GameStateResponse {
	const vote = pendingVoteRow(gameId);
	if (!vote) throw new ApiError(404, 'not_found', 'There is no open switch vote for this game.');
	const now = Date.now();
	const status = vote.proposer === auth.user.role ? 'cancelled' : 'declined';
	tx((database) => {
		database
			.prepare(
				"UPDATE game_votes SET status = ?, resolved_at = ?, resolved_by = ? WHERE id = ? AND status = 'pending'"
			)
			.run(status, now, auth.user.role, vote.id);
	});
	publishGameChanged(auth);
	return getGameState(auth);
}

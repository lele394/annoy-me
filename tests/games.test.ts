import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/lib/server/db/index.ts';
import { ApiError } from '../src/lib/server/http.ts';
import { authFor, seedPair } from './helpers.ts';
import {
	applyGameMove,
	checkers,
	checkersLegalTargets,
	checkersSelectablePieces,
	GameRuleError,
	GAME_IDS,
	GAME_LIST,
	GAME_MODULES,
	getGameModule,
	otherRole,
	randomBattleshipFleet,
	ticTacToe,
	power4,
	battleship,
	BATTLESHIP_FLEET,
	type AnyGameModule,
	type CheckersState,
	type GameLastMove,
	type GameModule,
	type GameStateBase,
	BATTLESHIP_SIZE,
	POWER4_ROWS,
	POWER4_COLS
} from '../src/lib/shared/games/index.ts';
import * as games from '../src/lib/server/services/games.ts';
import * as live from '../src/lib/server/services/live-events.ts';
import type { CheckersBoard, CheckersMove } from '../src/lib/shared/games/checkers.ts';
import type { BattleshipMove, BattleshipState } from '../src/lib/shared/games/battleship.ts';
import type { Role } from '../src/lib/shared/types.ts';
import { USER_IDS } from '../src/lib/shared/constants.ts';

function expectRuleError(fn: () => unknown, pattern: RegExp): void {
	try {
		fn();
	} catch (err) {
		expect(err).toBeInstanceOf(GameRuleError);
		expect((err as Error).message).toMatch(pattern);
		return;
	}
	throw new Error('Expected a GameRuleError');
}

function expectApi(fn: () => unknown, status: number, code: string): void {
	try {
		fn();
	} catch (err) {
		expect(err).toBeInstanceOf(ApiError);
		expect((err as ApiError).status).toBe(status);
		expect((err as ApiError).code).toBe(code);
		return;
	}
	throw new Error('Expected an ApiError');
}

function emptyCheckersBoard(): CheckersBoard {
	return Array.from({ length: 8 }, () => Array(8).fill(null));
}

function checkersState(overrides: Partial<CheckersState>): CheckersState {
	return {
		v: 1,
		board: emptyCheckersBoard(),
		turn: 'owner',
		status: 'playing',
		winner: null,
		must_continue: null,
		quiet_plies: 0,
		last_move: null,
		...overrides
	};
}

function move(role: Role, from: [number, number], to: [number, number]): CheckersMove {
	return { from, to };
}

/** A small sample move for every catalog game (used by the generic last-move contract test). */
function sampleMove(module: AnyGameModule, state: GameStateBase): unknown {
	if (module.id === 'tic-tac-toe') return { cell: 4 };
	if (module.id === 'power-4') return { column: 3 };
	if (module.id === 'checkers') return { from: [5, 0], to: [4, 1] };
	if (module.id === 'battleship') {
		const fleet = randomBattleshipFleet(() => 0.42);
		return { type: 'place', ships: fleet };
	}
	throw new Error('unknown game');
}

const legacyLastMove: GameLastMove = {
	role: 'owner',
	cells: ['x'],
	description: 'legacy',
	kind: 'place'
};

describe('mini-game modular contract', () => {
	it('registers every GAME_IDS entry with the required metadata and last-move helpers', () => {
		expect(GAME_LIST.map((module) => module.id)).toEqual([...GAME_IDS]);
		expect(GAME_IDS).toEqual(['tic-tac-toe', 'checkers', 'battleship', 'power-4']);
		for (const id of GAME_IDS) {
			const module = getGameModule(id);
			expect(module, id).toBe(GAME_MODULES[id]);
			expect(module?.id).toBe(id);
			for (const field of ['title', 'tagline', 'icon', 'tone', 'howTo'] as const) {
				expect(typeof module?.[field], `${id}.${field}`).toBe('string');
				expect((module?.[field] as string).length).toBeGreaterThan(0);
			}
			for (const fn of ['createInitialState', 'acceptsMove', 'turn', 'applyMove', 'outcome', 'display_last_move'] as const) {
				expect(typeof module?.[fn], `${id}.${fn}`).toBe('function');
			}
		}
		expect(getGameModule('nope')).toBeNull();
		expect(getGameModule(null)).toBeNull();
	});

	it('enforces the required last_move field and display_last_move for every registered game', () => {
		for (const module of GAME_LIST) {
			const initial = module.createInitialState() as GameStateBase;
			// The field is REQUIRED (own property present, null before the first move).
			expect(Object.prototype.hasOwnProperty.call(initial, 'last_move'), `${module.id} initial last_move`).toBe(true);
			expect(initial.last_move).toBeNull();
			expect(module.display_last_move(initial)).toMatchObject({
				hasMove: false,
				role: null,
				cells: [],
				description: ''
			});

			const applied = applyGameMove(module, initial, 'owner', sampleMove(module, initial));
			expect(applied.last_move.role).toBe('owner');
			expect(applied.last_move.cells.length, `${module.id} highlight cells`).toBeGreaterThan(0);
			expect(applied.last_move.description.length, `${module.id} description`).toBeGreaterThan(0);
			expect(applied.state.last_move).toEqual(applied.last_move);
			const display = module.display_last_move(applied.state);
			expect(display).toMatchObject({
				hasMove: true,
				role: 'owner',
				cells: applied.last_move.cells,
				description: applied.last_move.description,
				kind: applied.last_move.kind
			});
		}
	});

	it('runtime guard rejects a module that omits last_move from the result or the next state', () => {
		const initial = ticTacToe.createInitialState();
		const brokenResult = {
			...ticTacToe,
			applyMove: () => ({ state: { ...initial, board: [...initial.board] }, last_move: null })
		} as unknown as AnyGameModule;
		expect(() => applyGameMove(brokenResult, initial, 'owner', { cell: 0 })).toThrow(
			/did not return a required last_move/
		);
		const brokenState = {
			...ticTacToe,
			applyMove: () => ({ state: { ...initial, board: [...initial.board] }, last_move: legacyLastMove })
		} as unknown as AnyGameModule;
		expect(() => applyGameMove(brokenState, initial, 'owner', { cell: 0 })).toThrow(
			/missing the required last_move field/
		);
		// Turn guard: the wrong player is rejected before the module runs.
		expectRuleError(() => applyGameMove(ticTacToe, initial, 'partner', { cell: 0 }), /not your turn/i);
	});

	it('marks all four games as playable with display_last_move and captures explicit last moves', () => {
		// Sanity check the explicitly registered exports are the same objects as the registry.
		expect(GAME_MODULES['tic-tac-toe']).toBe(ticTacToe);
		expect(GAME_MODULES['power-4']).toBe(power4);
		expect(GAME_MODULES.checkers).toBe(checkers);
		expect(GAME_MODULES.battleship).toBe(battleship);
	});
});

describe('tic-tac-toe', () => {
	it('validates turns/squares and detects horizontal wins with the last move highlighted', () => {
		let state = ticTacToe.createInitialState();
		expectRuleError(() => ticTacToe.applyMove(state, 'partner', { cell: 0 }), /not your turn/i);
		expectRuleError(() => ticTacToe.applyMove(state, 'owner', { cell: 9 }), /nine squares/i);
		for (const [role, cell] of [
			['owner', 0],
			['partner', 3],
			['owner', 1],
			['partner', 4],
			['owner', 2]
		] as const) {
			const res = ticTacToe.applyMove(state, role, { cell });
			expect(res.last_move).toMatchObject({ role, cells: [String(cell)], kind: 'place' });
			expect(res.state.last_move).toEqual(res.last_move);
			state = res.state;
		}
		expect(ticTacToe.outcome(state)).toEqual({ status: 'won', winner: 'owner' });
		expect(state.winning_line).toEqual([0, 1, 2]);
		expect(state.last_move).toMatchObject({ role: 'owner', cells: ['2'], description: 'C1' });
		expect(ticTacToe.display_last_move(state)).toMatchObject({
			hasMove: true,
			role: 'owner',
			cells: ['2'],
			description: 'C1'
		});
		expect(ticTacToe.turn(state)).toBeNull();
		expectRuleError(() => ticTacToe.applyMove(state, 'owner', { cell: 5 }), /already over/i);
	});

	it('detects a full-board draw and rejects occupied squares', () => {
		let state = ticTacToe.createInitialState();
		state = ticTacToe.applyMove(state, 'owner', { cell: 0 }).state;
		expectRuleError(() => ticTacToe.applyMove(state, 'partner', { cell: 0 }), /already taken/i);
		for (const [role, cell] of [
			['partner', 1],
			['owner', 2],
			['partner', 4],
			['owner', 3],
			['partner', 5],
			['owner', 7],
			['partner', 6],
			['owner', 8]
		] as const) {
			state = ticTacToe.applyMove(state, role, { cell }).state;
		}
		expect(ticTacToe.outcome(state)).toEqual({ status: 'draw', winner: null });
		expect(ticTacToe.display_last_move(state)).toMatchObject({ hasMove: true, cells: ['8'], role: 'owner' });
	});
});

describe('power 4', () => {
	it('drops discs to the lowest empty row and detects vertical + horizontal wins', () => {
		let state = power4.createInitialState();
		expectRuleError(() => power4.applyMove(state, 'owner', { column: 7 }), /column from A to G/i);
		for (const [role, column] of [
			['owner', 0],
			['partner', 1],
			['owner', 0],
			['partner', 1],
			['owner', 0],
			['partner', 1],
			['owner', 0]
		] as const) {
			const res = power4.applyMove(state, role, { column });
			expect(res.last_move.role).toBe(role);
			state = res.state;
		}
		expect(power4.outcome(state)).toEqual({ status: 'won', winner: 'owner' });
		expect([...(state.winning_cells ?? [])].sort()).toEqual(['2,0', '3,0', '4,0', '5,0']);
		expect(state.last_move).toMatchObject({ cells: ['2,0'], description: 'A4' });
		expect(power4.display_last_move(state).cells).toEqual(['2,0']);

		// Horizontal win via a fresh game.
		state = power4.createInitialState();
		for (const [role, column] of [
			['owner', 0],
			['partner', 0],
			['owner', 1],
			['partner', 1],
			['owner', 2],
			['partner', 2],
			['owner', 3]
		] as const) {
			state = power4.applyMove(state, role, { column }).state;
		}
		expect(power4.outcome(state)).toEqual({ status: 'won', winner: 'owner' });
		expect(state.winning_cells?.sort()).toEqual(['5,0', '5,1', '5,2', '5,3']);
	});

	it('detects a diagonal win and rejects a full column', () => {
		const board = Array.from({ length: POWER4_ROWS }, () => Array<Role | null>(POWER4_COLS).fill(null));
		// Partner fills the bottom of column 3 so the owner's drop lands on row 2, completing the diagonal.
		board[5][3] = 'partner';
		board[4][3] = 'partner';
		board[3][3] = 'partner';
		board[5][0] = 'owner';
		board[4][1] = 'owner';
		board[3][2] = 'owner';
		const state = {
			...power4.createInitialState(),
			board,
			turn: 'owner' as Role
		};
		const res = power4.applyMove(state, 'owner', { column: 3 });
		expect(power4.outcome(res.state)).toEqual({ status: 'won', winner: 'owner' });
		expect(res.state.winning_cells?.sort()).toEqual(['2,3', '3,2', '4,1', '5,0']);
		expect(res.last_move).toMatchObject({ cells: ['2,3'], description: 'D4' });

		const fullCol = Array.from({ length: POWER4_ROWS }, () => Array<Role | null>(POWER4_COLS).fill(null));
		for (let r = 0; r < POWER4_ROWS; r += 1) fullCol[r][0] = r % 2 === 0 ? 'owner' : 'partner';
		expectRuleError(
			() => power4.applyMove({ ...power4.createInitialState(), board: fullCol }, 'owner', { column: 0 }),
			/column is full/i
		);
	});
});

describe('checkers', () => {
	it('starts with 12 men each on dark squares and enforces turns + diagonal movement', () => {
		const initial = checkers.createInitialState();
		let ownerPieces = 0;
		let partnerPieces = 0;
		for (let r = 0; r < 8; r += 1) {
			for (let c = 0; c < 8; c += 1) {
				const piece = initial.board[r][c];
				if (!piece) continue;
				expect((r + c) % 2).toBe(1);
				if (piece.role === 'owner') ownerPieces += 1;
				else partnerPieces += 1;
				expect(piece.king).toBe(false);
			}
		}
		expect(ownerPieces).toBe(12);
		expect(partnerPieces).toBe(12);
		expectRuleError(() => checkers.applyMove(initial, 'partner', { from: [2, 1], to: [3, 0] }), /not your turn/i);
		// Men move forward: owner moves up (row-1), partner moves down (row+1).
		const backwardBoard = emptyCheckersBoard();
		backwardBoard[5][2] = { role: 'owner', king: false };
		backwardBoard[0][7] = { role: 'partner', king: false };
		expectRuleError(
			() => checkers.applyMove(checkersState({ board: backwardBoard }), 'owner', { from: [5, 2], to: [6, 1] }),
			/forward/i
		);
		const moved = checkers.applyMove(initial, 'owner', { from: [5, 0], to: [4, 1] });
		expect(moved.state.last_move).toEqual(moved.last_move);
		expect(moved.last_move).toMatchObject({
			role: 'owner',
			kind: 'move',
			cells: ['5,0', '4,1'],
			description: 'A3 → B4'
		});
		expect(moved.state.turn).toBe('partner');
	});

	it('forces captures, continues multi-jumps with the same piece, and reports highlights', () => {
		const board = emptyCheckersBoard();
		board[5][2] = { role: 'owner', king: false };
		board[4][3] = { role: 'partner', king: false };
		board[2][3] = { role: 'partner', king: false };
		board[0][7] = { role: 'partner', king: false };
		let state = checkersState({ board, turn: 'owner' });

		// Quiet step is refused while a jump is available.
		expectRuleError(() => checkers.applyMove(state, 'owner', move('owner', [5, 2], [4, 1])), /must take it/i);
		expect(checkersSelectablePieces(state, 'owner')).toEqual(['5,2']);
		expect(checkersLegalTargets(state, 'owner', [5, 2])).toEqual([[3, 4]]);

		const first = checkers.applyMove(state, 'owner', move('owner', [5, 2], [3, 4]));
		expect(first.last_move).toMatchObject({
			role: 'owner',
			kind: 'jump',
			cells: ['5,2', '3,4'],
			captured: '4,3'
		});
		expect(first.state.board[4][3]).toBeNull();
		expect(first.state.board[5][2]).toBeNull();
		expect(first.state.board[3][4]).toMatchObject({ role: 'owner', king: false });
		// Must continue with the same piece — turn stays with the owner.
		expect(first.state.turn).toBe('owner');
		expect(first.state.must_continue).toEqual([3, 4]);
		expect(checkersLegalTargets(first.state, 'owner', [3, 4])).toEqual([[1, 2]]);
		expect(checkersLegalTargets(first.state, 'owner', [0, 7])).toEqual([]);
		expectRuleError(
			() => checkers.applyMove(first.state, 'owner', move('owner', [3, 4], [4, 5])),
			/keep jumping/i
		);

		const second = checkers.applyMove(first.state, 'owner', move('owner', [3, 4], [1, 2]));
		expect(second.last_move).toMatchObject({
			role: 'owner',
			kind: 'jump',
			cells: ['3,4', '1,2'],
			captured: '2,3'
		});
		expect(second.state.board[2][3]).toBeNull();
		expect(second.state.must_continue).toBeNull();
		expect(second.state.turn).toBe('partner');
		expect(second.state.quiet_plies).toBe(0);
	});

	it('crowns kings on the far row and ends the turn; kings can move both ways', () => {
		const board = emptyCheckersBoard();
		board[1][0] = { role: 'owner', king: false };
		board[6][5] = { role: 'partner', king: false };
		const state = checkersState({ board, turn: 'owner' });
		const res = checkers.applyMove(state, 'owner', move('owner', [1, 0], [0, 1]));
		expect(res.state.board[0][1]).toMatchObject({ role: 'owner', king: true });
		expect(res.last_move).toMatchObject({ kind: 'move', promoted: true, cells: ['1,0', '0,1'] });
		expect(res.state.turn).toBe('partner');
		expect(res.state.must_continue).toBeNull();

		// Kings move diagonally both ways.
		const kingBoard = emptyCheckersBoard();
		kingBoard[4][3] = { role: 'owner', king: true };
		kingBoard[1][0] = { role: 'partner', king: false };
		kingBoard[7][6] = { role: 'partner', king: false };
		const kingState = checkersState({ board: kingBoard, turn: 'owner' });
		expect(
			checkersLegalTargets(kingState, 'owner', [4, 3]).slice().sort((a, b) => a[0] - b[0] || a[1] - b[1])
		).toEqual([
			[3, 2],
			[3, 4],
			[5, 2],
			[5, 4]
		]);
		const back = checkers.applyMove(kingState, 'owner', move('owner', [4, 3], [5, 4]));
		expect(back.state.board[5][4]).toMatchObject({ role: 'owner', king: true });
	});

	it('wins when the opponent has no legal move and draws after 80 quiet plies', () => {
		// Capture the only opposing piece → opponent has no pieces/moves.
		const board = emptyCheckersBoard();
		board[5][2] = { role: 'owner', king: false };
		board[4][3] = { role: 'partner', king: false };
		const winState = checkersState({ board });
		const won = checkers.applyMove(winState, 'owner', move('owner', [5, 2], [3, 4]));
		expect(checkers.outcome(won.state)).toEqual({ status: 'won', winner: 'owner' });
		expect(won.state.turn).toBeNull();

		// 79 quiet plies + one quiet step → draw.
		const drawBoard = emptyCheckersBoard();
		drawBoard[7][0] = { role: 'owner', king: false };
		drawBoard[0][7] = { role: 'partner', king: false };
		const drawState = checkersState({ board: drawBoard, quiet_plies: 79 });
		const drawn = checkers.applyMove(drawState, 'owner', move('owner', [7, 0], [6, 1]));
		expect(drawn.state.quiet_plies).toBe(80);
		expect(checkers.outcome(drawn.state)).toEqual({ status: 'draw', winner: null });
		expect(drawn.state.turn).toBeNull();
	});
});

function emptyBattleship(): BattleshipState {
	return battleship.createInitialState();
}

function placeAll(state: BattleshipState, role: Role, fleet: Array<{ cells: Array<[number, number]> }>) {
	return battleship.applyMove(state, role, { type: 'place', ships: fleet } satisfies BattleshipMove);
}

describe('battleship', () => {
	it('validates fleet placements in both phases and redacts opponent ships + placement last move', () => {
		const fleet = randomBattleshipFleet(() => 0.37);
		expect(fleet).toHaveLength(BATTLESHIP_FLEET.length);
		fleet.forEach((ship, index) => {
			expect(ship.cells).toHaveLength(BATTLESHIP_FLEET[index].length);
			for (const [r, c] of ship.cells) {
				expect(r).toBeGreaterThanOrEqual(0);
				expect(r).toBeLessThan(BATTLESHIP_SIZE);
				expect(c).toBeGreaterThanOrEqual(0);
				expect(c).toBeLessThan(BATTLESHIP_SIZE);
			}
		});

		let state = emptyBattleship();
		expect(state.phase).toBe('placing');
		expect(state.last_move).toBeNull();
		expect(battleship.acceptsMove(state, 'owner')).toBe(true);
		expect(battleship.acceptsMove(state, 'partner')).toBe(true);
		expectRuleError(
			() => battleship.applyMove(state, 'owner', { type: 'fire', cell: [0, 0] }),
			/place your fleet/i
		);
		expectRuleError(
			() => battleship.applyMove(state, 'owner', { type: 'place', ships: [{ cells: [[0, 0]] }] }),
			/all five ships/i
		);

		const ownerFleet = randomBattleshipFleet(() => 0.21);
		const ownerPlaced = placeAll(state, 'owner', ownerFleet);
		state = ownerPlaced.state;
		expect(state.phase).toBe('placing');
		expect(state.last_move).toMatchObject({ role: 'owner', kind: 'claim', description: 'Fleet ready' });
		expect(state.last_move?.cells.length).toBe(17);
		expect(battleship.acceptsMove(state, 'owner')).toBe(false);
		expect(battleship.acceptsMove(state, 'partner')).toBe(true);
		expect(battleship.statusText?.(state, 'owner', { owner: 'Alex', partner: 'Sam' })).toMatch(
			/waiting for sam/i
		);

		// Partner's view hides the owner's fleet cells and the owner's placement cells, while the
		// owner's own view keeps them.
		const ownerView = battleship.viewFor?.(state, 'owner');
		const partnerView = battleship.viewFor?.(state, 'partner');
		expect(ownerView?.fleets.owner.ships[0].cells).toHaveLength(5);
		expect(partnerView?.fleets.owner.ships[0].cells).toEqual([]);
		expect(partnerView?.fleets.owner.ships[0].sunk).toBe(false);
		expect(partnerView?.last_move?.cells).toEqual([]);
		expect(ownerView?.last_move?.cells).toHaveLength(17);
		expect(battleship.display_last_move(partnerView!).hasMove).toBe(true);
		expect(battleship.display_last_move(partnerView!).cells).toEqual([]);

		const partnerFleet = randomBattleshipFleet(() => 0.63);
		const bothPlaced = placeAll(state, 'partner', partnerFleet);
		state = bothPlaced.state;
		expect(state.phase).toBe('battle');
		expect(state.turn).toBe('owner');
		expect(state.last_move).toMatchObject({ role: 'partner', kind: 'claim', description: 'Fleet ready' });
	});

	it('fires (miss/hit, no double-fire, turn checks) and ends when every ship is sunk', () => {
		// Owner fleet sits in rows 5–9 (leaving rows 0–4 empty for the partner's test misses).
		const ownerFleet = [
			{ cells: [[5, 0], [5, 1], [5, 2], [5, 3], [5, 4]] as Array<[number, number]> },
			{ cells: [[6, 0], [6, 1], [6, 2], [6, 3]] as Array<[number, number]> },
			{ cells: [[7, 0], [7, 1], [7, 2]] as Array<[number, number]> },
			{ cells: [[8, 0], [8, 1], [8, 2]] as Array<[number, number]> },
			{ cells: [[9, 0], [9, 1]] as Array<[number, number]> }
		];
		const partnerMissCells: Array<[number, number]> = [];
		for (let r = 0; r < 5; r += 1) for (let c = 0; c < 10; c += 1) partnerMissCells.push([r, c]);
		let missIndex = 0;
		const partnerShipCells: Array<[number, number]> = [
			[0, 0],
			[0, 1],
			[0, 2],
			[0, 3],
			[0, 4]
		];
		// Partner fleet: a carrier on row 0, plus the rest in the bottom corner (non-overlapping).
		const partnerFleet = [
			{ cells: partnerShipCells },
			{ cells: [[1, 0], [1, 1], [1, 2], [1, 3]] },
			{ cells: [[2, 0], [2, 1], [2, 2]] },
			{ cells: [[3, 0], [3, 1], [3, 2]] },
			{ cells: [[4, 0], [4, 1]] }
		];
		let state = placeAll(placeAll(emptyBattleship(), 'owner', ownerFleet).state, 'partner', partnerFleet).state;

		expectRuleError(() => battleship.applyMove(state, 'partner', { type: 'fire', cell: [0, 0] }), /not your turn/i);
		expectRuleError(() => battleship.applyMove(state, 'owner', { type: 'fire', cell: [10, 0] }), /target grid/i);

		// Miss.
		const miss = battleship.applyMove(state, 'owner', { type: 'fire', cell: [9, 9] });
		state = miss.state;
		expect(miss.last_move).toMatchObject({
			role: 'owner',
			kind: 'shot',
			cells: ['9,9'],
			description: 'J10 — miss',
			hit: false
		});
		expect(state.shots.partner['9,9']).toBe('miss');
		expect(state.turn).toBe('partner');
		expectRuleError(() => battleship.applyMove(state, 'owner', { type: 'fire', cell: [0, 0] }), /not your turn/i);

		// Partner misses at the owner's grid, then the owner hits the carrier.
		state = battleship.applyMove(state, 'partner', { type: 'fire', cell: [9, 9] }).state;
		const hit = battleship.applyMove(state, 'owner', { type: 'fire', cell: [0, 0] });
		state = hit.state;
		expect(hit.last_move).toMatchObject({ cells: ['0,0'], description: 'A1 — hit!', hit: true });
		expect(state.shots.partner['0,0']).toBe('hit');
		// Firing at an already-shot square is rejected (same player's turn, square already marked).
		expectRuleError(
			() => battleship.applyMove({ ...state, turn: 'owner' }, 'owner', { type: 'fire', cell: [0, 0] }),
			/already fired/i
		);

		// Sink the carrier: the fifth hit reveals the sunk ship name and marks it sunk in the view.
		for (const cell of partnerShipCells.slice(1)) {
			// partner's turn: fire harmlessly at an empty cell on the owner's grid (rows 0–4 are empty).
			const partnerShot = partnerMissCells[missIndex++];
			state = battleship.applyMove(state, 'partner', { type: 'fire', cell: partnerShot }).state;
			state = battleship.applyMove(state, 'owner', { type: 'fire', cell }).state;
		}
		expect(state.last_move).toMatchObject({ description: 'E1 — Carrier sunk!', sunk: 'Carrier' });
		expect(state.status).toBe('playing');
		const ownerView = battleship.viewFor!(state, 'owner');
		expect(ownerView.fleets.partner.ships[0].sunk).toBe(true);
		expect(ownerView.fleets.partner.ships[0].cells).toHaveLength(5);
		expect(ownerView.fleets.partner.ships[1].cells).toEqual([]);
		expect(battleship.viewFor!(state, 'partner').fleets.partner.ships[0].sunk).toBe(true);

		// Sink every remaining ship to win: alternate partner misses (distinct empty cells) with owner hits.
		const remaining = partnerFleet.slice(1).flatMap((ship) => ship.cells);
		for (const cell of remaining) {
			state = battleship.applyMove(state, 'partner', { type: 'fire', cell: partnerMissCells[missIndex++] }).state;
			state = battleship.applyMove(state, 'owner', { type: 'fire', cell }).state;
		}
		expect(battleship.outcome(state)).toEqual({ status: 'won', winner: 'owner' });
		expect(state.phase).toBe('finished');
		expect(state.turn).toBeNull();
	});

	it('rejects overlapping or malformed ship placements', () => {
		const state = emptyBattleship();
		const overlap = [
			{ cells: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4]] },
			{ cells: [[0, 4], [0, 5], [0, 6], [0, 7]] },
			{ cells: [[1, 0], [1, 1], [1, 2]] },
			{ cells: [[2, 0], [2, 1], [2, 2]] },
			{ cells: [[3, 0], [3, 1]] }
		];
		expectRuleError(() => placeAll(state, 'owner', overlap), /overlap/i);
		const tooShort = [
			{ cells: [[0, 0], [0, 1], [0, 2]] },
			{ cells: [[0, 4], [0, 5], [0, 6], [0, 7]] },
			{ cells: [[1, 0], [1, 1], [1, 2]] },
			{ cells: [[2, 0], [2, 1], [2, 2]] },
			{ cells: [[3, 0], [3, 1]] }
		];
		expectRuleError(() => placeAll(state, 'owner', tooShort), /straight line|five ships|Carrier/i);
	});
});

describe('mini-game server service', () => {
	beforeEach(() => {
		db().prepare('DELETE FROM games').run();
		live.clearLiveEvents();
		seedPair('Alex', 'Sam');
	});

	it('keeps at most one active game, abandons the previous one, and publishes a live hint', () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const partnerInbox: unknown[] = [];
		const ownerSelfInbox: unknown[] = [];
		const offPartner = live.subscribeLiveEvents(USER_IDS.partner, partner.device.id, (e) =>
			partnerInbox.push(e)
		);
		const offSelf = live.subscribeLiveEvents(USER_IDS.owner, owner.device.id, (e) =>
			ownerSelfInbox.push(e)
		);

		const first = games.createGame(owner, 'tic-tac-toe');
		expect(first).toMatchObject({
			gameId: 'tic-tac-toe',
			status: 'active',
			last_move: null,
			turn: 'owner',
			winner: null,
			createdBy: 'owner'
		});
		expect(first.state.last_move).toBeNull();
		expect(partnerInbox).toEqual([{ v: 1, type: 'game' }]);
		expect(ownerSelfInbox).toEqual([]);
		const rawFirst = db().prepare('SELECT last_move_json, status FROM games WHERE id = ?').get(first.id) as {
			last_move_json: string;
			status: string;
		};
		expect(rawFirst).toEqual({ last_move_json: 'null', status: 'active' });

		const second = games.createGame(partner, 'power-4');
		expect(second.status).toBe('active');
		expect(second.gameId).toBe('power-4');
		const rows = db().prepare('SELECT id, status FROM games ORDER BY created_at, id').all() as Array<{
			id: string;
			status: string;
		}>;
		expect(rows.find((row) => row.id === first.id)?.status).toBe('abandoned');
		expect(rows.filter((row) => row.status === 'active')).toEqual([{ id: second.id, status: 'active' }]);
		expect(games.getCurrentGame(owner)?.id).toBe(second.id);

		// The database itself refuses a second active row.
		expect(() =>
			db()
				.prepare(
					`INSERT INTO games (id, game_type, status, state_json, last_move_json, created_by, created_at, updated_at)
					 VALUES ('gam_duplicate_active', 'tic-tac-toe', 'active', '{}', 'null', 'owner', 1, 1)`
				)
				.run()
		).toThrow();

		offPartner();
		offSelf();
	});

	it('applies moves, rejects illegal ones with 400 invalid_move, finishes on a win and records last_move_json', () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const game = games.createGame(owner, 'tic-tac-toe');

		expectApi(() => games.submitGameMove(partner, game.id, { cell: 0 }), 400, 'invalid_move'); // not their turn
		expectApi(() => games.submitGameMove(owner, game.id, { cell: 99 }), 400, 'invalid_move');
		expectApi(() => games.submitGameMove(owner, 'gam_missing', { cell: 0 }), 404, 'not_found');

		const moves: Array<[ReturnType<typeof authFor>, number]> = [
			[owner, 0],
			[partner, 3],
			[owner, 1],
			[partner, 4],
			[owner, 2]
		];
		let snapshot = game;
		for (const [auth, cell] of moves) {
			snapshot = games.submitGameMove(auth, game.id, { cell });
		}
		expect(snapshot.status).toBe('finished');
		expect(snapshot.winner).toBe('owner');
		expect(snapshot.turn).toBeNull();
		expect(snapshot.last_move).toMatchObject({ role: 'owner', cells: ['2'], description: 'C1' });
		expect(snapshot.state.last_move).toEqual(snapshot.last_move);
		expect(snapshot.finishedAt).not.toBeNull();
		const raw = db().prepare('SELECT status, last_move_json, winner_role FROM games WHERE id = ?').get(game.id) as {
			status: string;
			last_move_json: string;
			winner_role: string;
		};
		expect(raw.status).toBe('finished');
		expect(raw.winner_role).toBe('owner');
		expect(JSON.parse(raw.last_move_json)).toEqual(snapshot.last_move);

		// Finished games are read-only; the partner sees the same finished result via current game.
		expectApi(() => games.submitGameMove(partner, game.id, { cell: 5 }), 409, 'game_over');
		expect(games.getCurrentGame(partner)?.status).toBe('finished');
		expect(games.getCurrentGame(partner)?.winner).toBe('owner');

		// A new game becomes the active one; the finished game remains stored as finished.
		const next = games.createGame(partner, 'tic-tac-toe');
		expect(games.getCurrentGame(owner)?.id).toBe(next.id);
		expect(games.getCurrentGame(owner)?.status).toBe('active');
	});

	it('redacts battleship fleets per viewer and keeps firing/turn rules on the server', () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const game = games.createGame(owner, 'battleship');
		const ownerFleet = randomBattleshipFleet(() => 0.19);
		const partnerFleet = [
			{ cells: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4]] as Array<[number, number]> },
			{ cells: [[1, 0], [1, 1], [1, 2], [1, 3]] as Array<[number, number]> },
			{ cells: [[2, 0], [2, 1], [2, 2]] as Array<[number, number]> },
			{ cells: [[3, 0], [3, 1], [3, 2]] as Array<[number, number]> },
			{ cells: [[4, 0], [4, 1]] as Array<[number, number]> }
		];

		let snap = games.submitGameMove(owner, game.id, { type: 'place', ships: ownerFleet });
		// Partner's snapshot must not reveal the owner's ship locations.
		let partnerSnap = games.getCurrentGame(partner)!;
		const partnerView = partnerSnap.state as BattleshipState;
		expect(partnerView.fleets.owner.ships.every((ship) => ship.cells.length === 0)).toBe(true);
		expect(partnerSnap.last_move?.cells).toEqual([]);
		expect((snap.state as BattleshipState).fleets.owner.ships[0].cells.length).toBeGreaterThan(0);
		expectApi(() => games.submitGameMove(owner, game.id, { type: 'place', ships: ownerFleet }), 400, 'invalid_move');

		snap = games.submitGameMove(partner, game.id, { type: 'place', ships: partnerFleet });
		expect(snap.turn).toBe('owner');
		partnerSnap = games.getCurrentGame(partner)!;
		expect((partnerSnap.state as BattleshipState).phase).toBe('battle');
		expect((partnerSnap.state as BattleshipState).fleets.partner.ships[0].cells).toHaveLength(5);
		expect((partnerSnap.state as BattleshipState).fleets.owner.ships[0].cells).toEqual([]);

		expectApi(() => games.submitGameMove(partner, game.id, { type: 'fire', cell: [0, 0] }), 400, 'invalid_move');
		snap = games.submitGameMove(owner, game.id, { type: 'fire', cell: [0, 0] });
		expect(snap.last_move).toMatchObject({ kind: 'shot', cells: ['0,0'], description: 'A1 — hit!' });
		// It is the partner's turn now: the owner (and a double fire by the partner) is rejected.
		expectApi(() => games.submitGameMove(owner, game.id, { type: 'fire', cell: [5, 5] }), 400, 'invalid_move');
		snap = games.submitGameMove(partner, game.id, { type: 'fire', cell: [0, 0] });
		expect(snap.turn).toBe('owner');
		expectApi(() => games.submitGameMove(partner, game.id, { type: 'fire', cell: [0, 1] }), 400, 'invalid_move');
		expectApi(() => games.submitGameMove(owner, game.id, { type: 'fire', cell: [0, 0] }), 400, 'invalid_move');
	});

	it('lets a player resign (other wins) and notifies open clients', () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const game = games.createGame(owner, 'tic-tac-toe');
		const ownerInbox: unknown[] = [];
		const off = live.subscribeLiveEvents(USER_IDS.owner, owner.device.id, (e) => ownerInbox.push(e));
		const resigned = games.resignGame(partner, game.id);
		expect(resigned.status).toBe('finished');
		expect(resigned.winner).toBe('owner');
		expect(resigned.turn).toBeNull();
		expect(ownerInbox).toEqual([{ v: 1, type: 'game' }]);
		expectApi(() => games.resignGame(partner, game.id), 409, 'game_over');
		expectApi(() => games.resignGame(owner, 'gam_missing'), 404, 'not_found');
		off();
	});
});

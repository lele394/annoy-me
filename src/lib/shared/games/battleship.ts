// Battleship: 10×10 grids, fleet [5,4,3,3,2]. Each player first places their whole fleet
// (`{ type: 'place', ships }` in BATTLESHIP_FLEET order), then both take turns firing at the
// other's grid (`{ type: 'fire', cell }`), owner first. Ships stay secret until sunk: the server
// serves every snapshot through `viewFor(state, viewer)` which hides the opponent's unsunk ships
// and strips placement coordinates from the opponent's last move. Cell keys are "row,col".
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

export const BATTLESHIP_SIZE = 10;

export interface BattleshipShipSpec {
	id: string;
	name: string;
	length: number;
}

export const BATTLESHIP_FLEET: readonly BattleshipShipSpec[] = [
	{ id: 'carrier', name: 'Carrier', length: 5 },
	{ id: 'battleship', name: 'Battleship', length: 4 },
	{ id: 'cruiser', name: 'Cruiser', length: 3 },
	{ id: 'submarine', name: 'Submarine', length: 3 },
	{ id: 'destroyer', name: 'Destroyer', length: 2 }
];

export interface BattleshipShip {
	id: string;
	name: string;
	length: number;
	/** Empty for the opponent's unsunk ships in a redacted view. */
	cells: Array<[number, number]>;
	sunk?: boolean;
}

export interface BattleshipFleet {
	placed: boolean;
	ships: BattleshipShip[];
}

export type BattleshipShot = 'miss' | 'hit';

export interface BattleshipState extends GameStateBase {
	v: 1;
	phase: 'placing' | 'battle' | 'finished';
	fleets: Record<Role, BattleshipFleet>;
	/** shots[target] = shots fired AT `target`'s grid, keyed "row,col". */
	shots: Record<Role, Record<string, BattleshipShot>>;
	turn: Role | null;
	status: 'playing' | 'won' | 'draw';
	winner: Role | null;
	last_move: GameLastMove | null;
}

export interface BattleshipPlaceMove {
	type: 'place';
	/** In BATTLESHIP_FLEET order; each ship's cells must form a straight contiguous line. */
	ships: Array<{ cells: Array<[number, number]> }>;
}

export interface BattleshipFireMove {
	type: 'fire';
	cell: [number, number];
}

export type BattleshipMove = BattleshipPlaceMove | BattleshipFireMove;
export type BattleshipOrientation = 'h' | 'v';

export function battleshipKey(row: number, col: number): string {
	return `${row},${col}`;
}

/** Human cell label: columns A–J left→right, rows 1–10 top→bottom. */
export function battleshipCellLabel(row: number, col: number): string {
	return `${'ABCDEFGHIJ'[col]}${row + 1}`;
}

function isCell(value: unknown): value is [number, number] {
	return (
		Array.isArray(value) &&
		value.length === 2 &&
		typeof value[0] === 'number' &&
		typeof value[1] === 'number' &&
		Number.isInteger(value[0]) &&
		Number.isInteger(value[1]) &&
		value[0] >= 0 &&
		value[0] < BATTLESHIP_SIZE &&
		value[1] >= 0 &&
		value[1] < BATTLESHIP_SIZE
	);
}

/** Cells a ship would occupy starting at (row, col) going right (h) or down (v); may overflow. */
export function battleshipShipCells(
	row: number,
	col: number,
	length: number,
	orientation: BattleshipOrientation
): Array<[number, number]> {
	const cells: Array<[number, number]> = [];
	for (let i = 0; i < length; i += 1) {
		cells.push(orientation === 'h' ? [row, col + i] : [row + i, col]);
	}
	return cells;
}

/** True when every cell is on the board (client placement helper). */
export function battleshipCellsInBounds(cells: Array<[number, number]>): boolean {
	return cells.every(([r, c]) => r >= 0 && r < BATTLESHIP_SIZE && c >= 0 && c < BATTLESHIP_SIZE);
}

function normalizeShipCells(raw: unknown): Array<[number, number]> | null {
	if (!Array.isArray(raw) || raw.length === 0) return null;
	const cells: Array<[number, number]> = [];
	const seen = new Set<string>();
	for (const entry of raw) {
		if (!isCell(entry)) return null;
		const cell: [number, number] = [entry[0], entry[1]];
		const k = battleshipKey(cell[0], cell[1]);
		if (seen.has(k)) return null;
		seen.add(k);
		cells.push(cell);
	}
	if (cells.length <= 1) return cells;
	const sameRow = cells.every(([r]) => r === cells[0][0]);
	const sameCol = cells.every(([, c]) => c === cells[0][1]);
	if (!sameRow && !sameCol) return null;
	if (sameRow) {
		const cols = cells.map(([, c]) => c).sort((a, b) => a - b);
		for (let i = 1; i < cols.length; i += 1) if (cols[i] !== cols[i - 1] + 1) return null;
	} else {
		const rows = cells.map(([r]) => r).sort((a, b) => a - b);
		for (let i = 1; i < rows.length; i += 1) if (rows[i] !== rows[i - 1] + 1) return null;
	}
	return cells;
}

function shipSunk(ship: BattleshipShip, shotsAtFleet: Record<string, BattleshipShot>): boolean {
	return (
		ship.cells.length > 0 &&
		ship.cells.every(([r, c]) => shotsAtFleet[battleshipKey(r, c)] === 'hit')
	);
}

function fleetSunk(fleet: BattleshipFleet, shotsAtFleet: Record<string, BattleshipShot>): boolean {
	return fleet.ships.length > 0 && fleet.ships.every((ship) => shipSunk(ship, shotsAtFleet));
}

function emptyShots(): Record<Role, Record<string, BattleshipShot>> {
	return { owner: {}, partner: {} };
}

function placementsOfLength(length: number): Array<Array<[number, number]>> {
	const placements: Array<Array<[number, number]>> = [];
	for (let r = 0; r < BATTLESHIP_SIZE; r += 1) {
		for (let c = 0; c < BATTLESHIP_SIZE; c += 1) {
			const horizontal = battleshipShipCells(r, c, length, 'h');
			if (battleshipCellsInBounds(horizontal)) placements.push(horizontal);
			const vertical = battleshipShipCells(r, c, length, 'v');
			if (battleshipCellsInBounds(vertical)) placements.push(vertical);
		}
	}
	return placements;
}

const PLACEMENTS_BY_LENGTH: ReadonlyMap<number, Array<Array<[number, number]>>> = new Map(
	[...new Set(BATTLESHIP_FLEET.map((ship) => ship.length))].map((length) => [
		length,
		placementsOfLength(length)
	])
);

/**
 * Generate a random valid whole-fleet placement in BATTLESHIP_FLEET order (used by the "Auto-place"
 * button and tests). `rand` can be injected for deterministic tests.
 */
export function randomBattleshipFleet(
	rand: () => number = Math.random
): Array<{ cells: Array<[number, number]> }> {
	for (let attempt = 0; attempt < 500; attempt += 1) {
		const occupied = new Set<string>();
		const ships: Array<{ cells: Array<[number, number]> }> = [];
		let ok = true;
		for (const spec of BATTLESHIP_FLEET) {
			const options = (PLACEMENTS_BY_LENGTH.get(spec.length) ?? []).filter((cells) =>
				cells.every(([r, c]) => !occupied.has(battleshipKey(r, c)))
			);
			if (options.length === 0) {
				ok = false;
				break;
			}
			const index = Math.min(options.length - 1, Math.floor(rand() * options.length));
			const cells = options[index];
			for (const [r, c] of cells) occupied.add(battleshipKey(r, c));
			ships.push({ cells: cells.map(([r, c]) => [r, c] as [number, number]) });
		}
		if (ok) return ships;
	}
	throw new Error('Could not generate a fleet placement');
}

export const battleship: GameModule<BattleshipState, BattleshipMove> = {
	id: 'battleship',
	title: 'Battleship',
	tagline: 'Hide your fleet, sink theirs',
	icon: 'anchor',
	tone: 'bg-[var(--mint)] text-[var(--on-accent)]',
	howTo:
		'Place your five ships on your grid, then take turns firing at the other fleet. A hit is marked with a burst, a miss with a dot — sink every ship to win.',

	createInitialState(): BattleshipState {
		return {
			v: 1,
			phase: 'placing',
			fleets: {
				owner: { placed: false, ships: [] },
				partner: { placed: false, ships: [] }
			},
			shots: emptyShots(),
			turn: 'owner',
			status: 'playing',
			winner: null,
			last_move: null
		};
	},

	acceptsMove(state, role) {
		if (state.status !== 'playing') return false;
		if (state.phase === 'placing') return !state.fleets[role].placed;
		if (state.phase === 'battle') return state.turn === role;
		return false;
	},

	turn(state) {
		if (state.status !== 'playing') return null;
		if (state.phase === 'placing') {
			if (!state.fleets.owner.placed) return 'owner';
			if (!state.fleets.partner.placed) return 'partner';
		}
		return state.turn;
	},

	applyMove(state, role, move): GameMoveResult<BattleshipState> {
		if (state.status !== 'playing') throw new GameRuleError('This game is already over.');
		const raw = move as { type?: unknown } | null;
		const type = raw?.type;

		if (state.phase === 'placing') {
			if (type !== 'place') throw new GameRuleError('Place your fleet before firing.');
			if (state.fleets[role].placed) throw new GameRuleError('Your fleet is already placed.');
			const rawShips = (raw as { ships?: unknown } | null)?.ships;
			if (!Array.isArray(rawShips) || rawShips.length !== BATTLESHIP_FLEET.length) {
				throw new GameRuleError('Place all five ships before you are ready.');
			}
			const occupied = new Set<string>();
			const ships: BattleshipShip[] = [];
			const allCells: string[] = [];
			for (let i = 0; i < BATTLESHIP_FLEET.length; i += 1) {
				const spec = BATTLESHIP_FLEET[i];
				const shipRaw = rawShips[i] as { cells?: unknown } | null;
				const cells = normalizeShipCells(shipRaw?.cells);
				if (!cells || cells.length !== spec.length) {
					throw new GameRuleError(`${spec.name} must be ${spec.length} squares in a straight line.`);
				}
				for (const [r, c] of cells) {
					const k = battleshipKey(r, c);
					if (occupied.has(k)) throw new GameRuleError('Ships cannot overlap each other.');
					occupied.add(k);
					allCells.push(k);
				}
				ships.push({ id: spec.id, name: spec.name, length: spec.length, cells });
			}
			const other = otherRole(role);
			const fleets = {
				...state.fleets,
				[role]: { placed: true, ships }
			} as Record<Role, BattleshipFleet>;
			const bothPlaced = fleets.owner.placed && fleets.partner.placed;
			const last_move: GameLastMove = {
				role,
				kind: 'claim',
				cells: allCells,
				description: 'Fleet ready'
			};
			const next: BattleshipState = {
				...state,
				fleets,
				phase: bothPlaced ? 'battle' : 'placing',
				turn: bothPlaced ? 'owner' : other,
				status: 'playing',
				winner: null,
				last_move
			};
			return { state: next, last_move };
		}

		if (state.phase === 'battle') {
			if (type !== 'fire') throw new GameRuleError('Fire at the other fleet.');
			if (state.turn !== role) throw new GameRuleError('It’s not your turn yet.');
			const rawCell = (raw as { cell?: unknown } | null)?.cell;
			if (!isCell(rawCell)) throw new GameRuleError('Pick a square on the target grid.');
			const cell: [number, number] = [rawCell[0], rawCell[1]];
			const target = otherRole(role);
			const targetShots = state.shots[target] ?? {};
			const k = battleshipKey(cell[0], cell[1]);
			if (targetShots[k]) throw new GameRuleError('You already fired at that square.');

			const fleet = state.fleets[target];
			const hitShip =
				fleet.ships.find((ship) => ship.cells.some(([r, c]) => r === cell[0] && c === cell[1])) ?? null;
			const hit = hitShip !== null;
			const shotsTarget: Record<string, BattleshipShot> = { ...targetShots, [k]: hit ? 'hit' : 'miss' };
			const shots = { ...state.shots, [target]: shotsTarget } as Record<
				Role,
				Record<string, BattleshipShot>
			>;
			const sunkShip = hit && hitShip && shipSunk(hitShip, shotsTarget) ? hitShip : null;
			const won = fleetSunk(fleet, shotsTarget);
			const description = `${battleshipCellLabel(cell[0], cell[1])} — ${
				hit ? (sunkShip ? `${sunkShip.name} sunk!` : 'hit!') : 'miss'
			}`;
			const last_move: GameLastMove = {
				role,
				kind: 'shot',
				cells: [k],
				description,
				hit,
				...(sunkShip ? { sunk: sunkShip.name } : {})
			};
			const next: BattleshipState = {
				...state,
				shots,
				phase: won ? 'finished' : 'battle',
				status: won ? 'won' : 'playing',
				winner: won ? role : null,
				turn: won ? null : target,
				last_move
			};
			return { state: next, last_move };
		}

		throw new GameRuleError('This game is already over.');
	},

	outcome(state) {
		return { status: state.status, winner: state.winner };
	},

	display_last_move(state) {
		return lastMoveDisplayOf(state);
	},

	statusText(state, viewer, names) {
		const other = otherRole(viewer);
		if (state.status === 'won') {
			return state.winner === viewer ? 'You won! 🎉' : `${names[other]} won`;
		}
		if (state.status === 'draw') return 'It’s a draw';
		if (state.phase === 'placing') {
			if (!state.fleets[viewer].placed) return 'Place your fleet';
			if (!state.fleets[other].placed) return `Waiting for ${names[other]} to place their fleet`;
			return 'Battle stations!';
		}
		return state.turn === viewer
			? `Your turn — fire at ${names[other]}’s fleet`
			: `${names[other]} is aiming at your fleet`;
	},

	actionHint(state, viewer) {
		if (state.phase !== 'battle' || state.status !== 'playing' || state.turn !== viewer) return null;
		return 'Tap a square on the target grid to fire.';
	},

	viewFor(state, viewer) {
		const other = otherRole(viewer);
		const redactFleet = (fleet: BattleshipFleet, at: Role): BattleshipFleet => ({
			placed: fleet.placed,
			ships: fleet.ships.map((ship) => {
				const sunk = shipSunk(ship, state.shots[at] ?? {});
				const revealCells = at === viewer || sunk;
				return {
					id: ship.id,
					name: ship.name,
					length: ship.length,
					cells: revealCells ? ship.cells.map(([r, c]) => [r, c] as [number, number]) : [],
					sunk
				};
			})
		});
		const lastMove: GameLastMove | null = state.last_move
			? {
					...state.last_move,
					cells:
						state.last_move.kind === 'claim' && state.last_move.role !== viewer
							? []
							: [...state.last_move.cells]
				}
			: null;
		return {
			...state,
			fleets: {
				owner: redactFleet(state.fleets.owner, 'owner'),
				partner: redactFleet(state.fleets.partner, 'partner')
			},
			shots: {
				owner: { ...(state.shots.owner ?? {}) },
				partner: { ...(state.shots.partner ?? {}) }
			},
			last_move: lastMove
		};
	}
};

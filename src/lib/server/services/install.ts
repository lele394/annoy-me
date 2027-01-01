import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { closeDb, db } from '../db';
import { ApiError } from '../http';
import { logger } from '../logger';
import { resetRateLimits } from '../rate-limit';
import { USER_IDS } from '#lib/shared/constants.ts';
import type { InstallState } from '#lib/shared/types.ts';

/** Neutral placeholder names until each person picks their own (first account / invite link). */
export const PLACEHOLDER_OWNER_NAME = 'Me';
export const PLACEHOLDER_PARTNER_NAME = 'Partner';

/** Tables counted in the reset manifest — same list as `scripts/backup.mjs` / `scripts/reset.mjs`. */
const COUNT_TABLES = [
	'users',
	'devices',
	'messages',
	'media',
	'location_samples',
	'heart_rate_samples',
	'countdown',
	'spicy_key',
	'spicy_items',
	'spicy_notes'
];

/**
 * Make sure the two fixed accounts and their sharing rows exist (idempotent). A fresh install
 * only needs the rows: both accounts stay unclaimed until someone creates the first account.
 */
export function ensureInstallRows(
	database = db(),
	opts: { ownerName?: string; partnerName?: string } = {}
): void {
	const now = Date.now();
	const insertUser = database.prepare(
		'INSERT OR IGNORE INTO users (id, role, display_name, created_at, include_trip_media) VALUES (?, ?, ?, ?, 1)'
	);
	insertUser.run(
		USER_IDS.owner,
		'owner',
		opts.ownerName?.trim() || PLACEHOLDER_OWNER_NAME,
		now
	);
	insertUser.run(
		USER_IDS.partner,
		'partner',
		opts.partnerName?.trim() || PLACEHOLDER_PARTNER_NAME,
		now
	);
	// Both people have their own sharing settings (symmetric location/battery sharing).
	const insertSharing = database.prepare(
		`INSERT OR IGNORE INTO sharing_settings
		   (user_id, location_enabled, share_history, history_hours, share_battery, share_heart_rate, telemetry_epoch, updated_at)
		 VALUES (?, 1, 1, 24, 1, 1, 0, ?)`
	);
	insertSharing.run(USER_IDS.owner, now);
	insertSharing.run(USER_IDS.partner, now);
}

/**
 * Fresh install = nobody has joined yet. The first account created becomes user one (`owner`) and
 * gets a 24-hour invite link for user two; after that, joining needs an invite link.
 */
export function getInstallState(): InstallState {
	ensureInstallRows();
	const rows = db().prepare('SELECT role, claimed_at FROM users').all() as Array<{
		role: string;
		claimed_at: number | null;
	}>;
	const owner = rows.find((row) => row.role === 'owner');
	const partner = rows.find((row) => row.role === 'partner');
	return {
		firstAccountAvailable: Boolean(
			owner && partner && owner.claimed_at === null && partner.claimed_at === null
		)
	};
}

export interface InstallResetResult {
	backupName: string;
	/** Backup folder relative to the working directory (e.g. `backups/reset-2026-12-26-012345`). */
	backupPath: string;
	/** Absolute path of the backup folder. */
	backupDir: string;
	counts: Record<string, number | null>;
	mediaFiles: number;
}

function backupStamp(date = new Date()): string {
	return date
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\..+$/, '')
		.replace('T', '-');
}

function allocateSetDir(backupRoot: string, prefix: string): { name: string; dir: string } {
	const stamp = backupStamp();
	for (let attempt = 1; attempt < 1000; attempt += 1) {
		const name = attempt === 1 ? `${prefix}-${stamp}` : `${prefix}-${stamp}-${attempt}`;
		const dir = path.join(backupRoot, name);
		if (!fs.existsSync(dir)) return { name, dir };
	}
	throw new Error('Could not allocate a backup folder');
}

function countFiles(dir: string): number {
	if (!fs.existsSync(dir)) return 0;
	let files = 0;
	const walk = (current: string) => {
		for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
			const full = path.join(current, entry.name);
			if (entry.isDirectory()) walk(full);
			else files += 1;
		}
	};
	walk(dir);
	return files;
}

/** Move a directory, falling back to copy + delete when the backup folder is on another volume. */
function moveDir(from: string, to: string): void {
	try {
		fs.renameSync(from, to);
		return;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
	}
	fs.cpSync(from, to, { recursive: true });
	fs.rmSync(from, { recursive: true, force: true });
}

function displayPath(dir: string): string {
	const rel = path.relative(process.cwd(), dir);
	return (rel || '.').split(path.sep).join('/');
}

/**
 * Reset the install: move the whole data directory (SQLite DB incl. WAL/SHM + uploads) into a
 * timestamped `reset-<stamp>/` set under BACKUP_DIR, then bootstrap a fresh install (migrations,
 * two unclaimed placeholder accounts, default sharing rows). `.env` is never touched.
 *
 * Safe to call from inside the running server: the DB is checkpointed and closed before the move,
 * and the original data is put back if starting fresh fails.
 */
export function resetInstall(): InstallResetResult {
	const database = db();
	try {
		database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
	} catch {
		// best effort — closing the handle checkpoints the WAL anyway
	}
	const counts: Record<string, number | null> = {};
	for (const table of COUNT_TABLES) {
		try {
			const row = database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
			counts[table] = row.n;
		} catch {
			counts[table] = null;
		}
	}

	let set: { name: string; dir: string };
	try {
		fs.mkdirSync(config.backupDir, { recursive: true });
		set = allocateSetDir(config.backupDir, 'reset');
		fs.mkdirSync(set.dir, { recursive: true });
	} catch (err) {
		throw new ApiError(
			500,
			'reset_failed',
			`Could not create the backup folder: ${(err as Error).message}`
		);
	}

	const dataDir = config.dataDir;
	const payloadDir = path.join(set.dir, 'data');
	const hadDataDir = fs.existsSync(dataDir);

	// No connection may stay open while the data directory moves.
	closeDb();
	let moved = false;
	try {
		if (hadDataDir) {
			moveDir(dataDir, payloadDir);
			moved = true;
		}
	} catch (err) {
		db(); // the original data directory is untouched — reopen it
		throw new ApiError(
			500,
			'reset_failed',
			`Could not move the data directory into the backup (is another process using it?): ${(err as Error).message}`
		);
	}

	let mediaFiles = 0;
	try {
		if (moved) {
			mediaFiles =
				countFiles(path.join(payloadDir, 'uploads')) + countFiles(path.join(payloadDir, 'trips'));
		}
		fs.mkdirSync(dataDir, { recursive: true });
		const fresh = db(); // runs migrations + creates uploads/ and trips/
		ensureInstallRows(fresh);
		fs.writeFileSync(
			path.join(set.dir, 'manifest.json'),
			JSON.stringify(
				{
					createdAt: new Date().toISOString(),
					reason: 'install-reset',
					appVersion: '0.1.0',
					counts,
					mediaFiles
				},
				null,
				2
			)
		);
	} catch (err) {
		// Roll back: put the original data back so a failed reset never loses anything.
		try {
			closeDb();
			if (moved) {
				if (fs.existsSync(dataDir)) fs.rmSync(dataDir, { recursive: true, force: true });
				moveDir(payloadDir, dataDir);
			}
			db();
		} catch (rollbackErr) {
			logger.error('reset_rollback_failed', {
				error: (rollbackErr as Error).message,
				backupDir: set.dir
			});
		}
		throw new ApiError(
			500,
			'reset_failed',
			`Could not start a fresh install: ${(err as Error).message}. Your old data is in ${set.name}.`
		);
	}

	resetRateLimits();
	return {
		backupName: set.name,
		backupPath: displayPath(set.dir),
		backupDir: set.dir,
		counts,
		mediaFiles
	};
}

// Shared helpers for standalone Node scripts (no Vite/SvelteKit imports here).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const MIGRATIONS_DIR = path.join(ROOT, 'src', 'lib', 'server', 'db', 'migrations');
export const ENV_FILE = path.join(ROOT, '.env');

export function readEnvFile(file = ENV_FILE) {
	const out = {};
	if (!fs.existsSync(file)) return out;
	const text = fs.readFileSync(file, 'utf8');
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith('#')) continue;
		const eq = line.indexOf('=');
		if (eq === -1) continue;
		const key = line.slice(0, eq).trim();
		let value = line.slice(eq + 1).trim();
		if (
			value.length >= 2 &&
			((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
		) {
			value = value.slice(1, -1);
		}
		out[key] = value;
	}
	return out;
}

/** Load `.env` into process.env (existing variables win), return the parsed file object. */
export function loadEnv() {
	const fileEnv = readEnvFile();
	for (const [key, value] of Object.entries(fileEnv)) {
		if (process.env[key] === undefined) process.env[key] = value;
	}
	return fileEnv;
}

export function dataDirFromEnv() {
	return path.resolve(ROOT, process.env.DATA_DIR || 'data');
}

export function originFromEnv() {
	return (process.env.ORIGIN || 'http://localhost:5173').replace(/\/+$/, '');
}

export function sha256hex(value) {
	return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function newToken() {
	return crypto.randomBytes(32).toString('base64url');
}

export function newId(prefix, bytes = 12) {
	return `${prefix}_${crypto.randomBytes(bytes).toString('base64url')}`;
}

export function runMigrations(db) {
	db.exec(
		'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)'
	);
	const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version));
	const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
	for (const file of files) {
		const version = Number.parseInt(file, 10);
		if (!Number.isFinite(version)) throw new Error(`Migration ${file} must start with a number`);
		if (applied.has(version)) continue;
		const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
		db.exec('BEGIN IMMEDIATE');
		try {
			db.exec(sql);
			db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
				version,
				file,
				Date.now()
			);
			db.exec('COMMIT');
		} catch (err) {
			db.exec('ROLLBACK');
			throw new Error(`Migration ${file} failed: ${err.message}`);
		}
	}
}

/**
 * Create the two fixed accounts + default sharing rows (idempotent). Both accounts start
 * unclaimed: the first person to open the app creates user one and gets user two's invite link.
 */
export function seedInstall(db, { ownerName = 'Me', partnerName = 'Partner' } = {}) {
	const now = Date.now();
	const insertUser = db.prepare(
		'INSERT OR IGNORE INTO users (id, role, display_name, created_at, include_trip_media) VALUES (?, ?, ?, ?, 1)'
	);
	insertUser.run('usr_owner', 'owner', String(ownerName ?? '').trim() || 'Me', now);
	insertUser.run('usr_partner', 'partner', String(partnerName ?? '').trim() || 'Partner', now);
	const insertSharing = db.prepare(
		`INSERT OR IGNORE INTO sharing_settings
		   (user_id, location_enabled, share_history, history_hours, share_battery, share_heart_rate, telemetry_epoch, updated_at)
		 VALUES (?, 1, 1, 24, 1, 1, 0, ?)`
	);
	insertSharing.run('usr_owner', now);
	insertSharing.run('usr_partner', now);
}

export function openAppDb(dataDir = dataDirFromEnv()) {
	fs.mkdirSync(dataDir, { recursive: true });
	fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
	fs.mkdirSync(path.join(dataDir, 'trips'), { recursive: true });
	const db = new DatabaseSync(path.join(dataDir, 'app.db'));
	db.exec('PRAGMA journal_mode = WAL');
	db.exec('PRAGMA synchronous = NORMAL');
	db.exec('PRAGMA foreign_keys = ON');
	db.exec('PRAGMA busy_timeout = 5000');
	runMigrations(db);
	return db;
}

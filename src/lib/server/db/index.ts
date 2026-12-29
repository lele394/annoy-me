import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config';
import { logger } from '../logger';
import { runDataMigrations } from './data-migrations.ts';

const migrationFiles = import.meta.glob('./migrations/*.sql', {
	eager: true,
	query: '?raw',
	import: 'default'
}) as Record<string, string>;

export type Db = DatabaseSync;

export function runMigrations(db: DatabaseSync): void {
	db.exec(
		'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)'
	);
	const applied = new Set(
		(db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map(
			(r) => r.version
		)
	);
	const sorted = Object.entries(migrationFiles).sort(([a], [b]) => a.localeCompare(b));
	for (const [file, sql] of sorted) {
		const base = file.split('/').pop() ?? file;
		const version = Number.parseInt(base, 10);
		if (!Number.isFinite(version)) {
			throw new Error(`Migration file ${base} must start with a number`);
		}
		if (applied.has(version)) continue;
		db.exec('BEGIN IMMEDIATE');
		try {
			db.exec(sql);
			db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
				version,
				base,
				Date.now()
			);
			db.exec('COMMIT');
		} catch (err) {
			db.exec('ROLLBACK');
			throw new Error(`Migration ${base} failed: ${(err as Error).message}`);
		}
	}
}

export function openDb(file: string): DatabaseSync {
	if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
	const db = new DatabaseSync(file);
	db.exec('PRAGMA journal_mode = WAL');
	db.exec('PRAGMA synchronous = NORMAL');
	db.exec('PRAGMA foreign_keys = ON');
	db.exec('PRAGMA busy_timeout = 5000');
	db.exec('PRAGMA trusted_schema = OFF');
	runMigrations(db);
	runDataMigrations(db, config, (entry) => {
		if (entry.result.moved || entry.result.missingFiles) {
			logger.info('data_migration', { name: entry.name, ...entry.result });
		}
	});
	return db;
}

let singleton: DatabaseSync | null = null;

/** Process-wide database handle (opened lazily). */
export function db(): DatabaseSync {
	if (!singleton) {
		fs.mkdirSync(config.dataDir, { recursive: true });
		fs.mkdirSync(config.uploadsDir, { recursive: true });
		fs.mkdirSync(config.tripsDir, { recursive: true });
		singleton = openDb(path.join(config.dataDir, 'app.db'));
	}
	return singleton;
}

/** Run `fn` inside an IMMEDIATE transaction. */
export function tx<T>(fn: (database: DatabaseSync) => T): T {
	const database = db();
	database.exec('BEGIN IMMEDIATE');
	try {
		const result = fn(database);
		database.exec('COMMIT');
		return result;
	} catch (err) {
		try {
			database.exec('ROLLBACK');
		} catch {
			// ignore rollback errors
		}
		throw err;
	}
}

/**
 * Close the singleton so the next `db()` call opens a fresh handle. Used by the install reset
 * (the data directory is moved while no connection is open) and by tests.
 */
export function closeDb(): void {
	if (singleton) {
		try {
			singleton.close();
		} catch {
			// ignore
		}
		singleton = null;
	}
}

/** Testing helper: close the singleton so a fresh DB is opened next time. */
export function closeDbForTests(): void {
	closeDb();
}

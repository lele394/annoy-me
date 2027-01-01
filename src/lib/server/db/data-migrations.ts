import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
	isTripStorageKey,
	mediaStoragePaths,
	pruneEmptyDirs,
	relocateStoredMedia,
	removeDerivativeCacheFiles,
	storageKeyBasePath,
	tripStorageKey,
	type MediaStorageDirs
} from '../media-paths.ts';

/**
 * One-time non-SQL data migrations, run automatically at boot after the numbered SQL migrations.
 * Each migration is recorded by name in `data_migrations` once it finishes; file moves are
 * idempotent so an interrupted migration is cleanly retried on the next boot.
 */

export const TRIP_MEDIA_FOLDERS_MIGRATION = '2026-12-29-trip-media-folders';
export const MEDIA_THUMB_SIZES_MIGRATION = '2027-01-01-media-thumb-sizes';

export interface TripMediaMigrationResult {
	/** Media rows whose files were moved into `DATA_DIR/trips/<tripId>/`. */
	moved: number;
	/** Trip media rows that already used the trip-folder storage key. */
	alreadyInPlace: number;
	/** Files expected on disk but missing both at the old and new location. */
	missingFiles: number;
}

export type DataMigrationResult = Record<string, number>;

interface DataMigration {
	name: string;
	run: (database: DatabaseSync, dirs: MediaStorageDirs) => DataMigrationResult;
}

interface TripMediaRow {
	id: string;
	mime: string;
	storage_key: string;
	trip_id: string | null;
}

/**
 * Move every existing trip upload from `DATA_DIR/uploads/YYYY/MM/<id>` into its trip's own folder
 * `DATA_DIR/trips/<tripId>/<id>`, update `media.storage_key` and drop stale cached derivatives.
 * Non-trip uploads (Chat, Send, drawings, voice) stay in `DATA_DIR/uploads/` untouched.
 */
function migrateTripMediaFolders(database: DatabaseSync, dirs: MediaStorageDirs): DataMigrationResult {
	const rows = database
		.prepare(
			`SELECT m.id, m.mime, m.storage_key,
			        (SELECT ti.trip_id FROM trip_images ti
			          WHERE ti.media_id = m.id
			          ORDER BY ti.created_at ASC, ti.rowid ASC LIMIT 1) AS trip_id
			 FROM media m
			 WHERE EXISTS (SELECT 1 FROM trip_images ti WHERE ti.media_id = m.id)
			 ORDER BY m.created_at ASC, m.id ASC`
		)
		.all() as unknown as TripMediaRow[];

	const updates: Array<{ id: string; oldKey: string; newKey: string; mime: string }> = [];
	let alreadyInPlace = 0;
	let missingFiles = 0;

	for (const row of rows) {
		if (!row.trip_id) continue;
		let targetKey: string;
		try {
			targetKey = tripStorageKey(row.trip_id, row.id);
		} catch {
			continue;
		}
		if (row.storage_key === targetKey) {
			alreadyInPlace += 1;
			continue;
		}
		const result = relocateStoredMedia(row.storage_key, targetKey, row.mime, dirs);
		const expectsThumb = row.mime.startsWith('image/') || row.mime.startsWith('video/');
		if (result.full === 'missing' || (expectsThumb && result.thumb === 'missing')) {
			missingFiles += 1;
		}
		// The derivative cache path includes the storage key; drop old cache files + bookkeeping
		// so the first request builds a fresh derivative in the trip's cache namespace.
		removeDerivativeCacheFiles(row.storage_key, dirs.cacheDir);
		updates.push({ id: row.id, oldKey: row.storage_key, newKey: targetKey, mime: row.mime });
	}

	if (updates.length > 0) {
		database.exec('BEGIN IMMEDIATE');
		try {
			const updateKey = database.prepare('UPDATE media SET storage_key = ? WHERE id = ?');
			const deleteCache = database.prepare('DELETE FROM media_cache WHERE media_id = ?');
			for (const update of updates) {
				updateKey.run(update.newKey, update.id);
				deleteCache.run(update.id);
			}
			database.exec('COMMIT');
		} catch (err) {
			database.exec('ROLLBACK');
			throw new Error(`Trip media folders migration failed: ${(err as Error).message}`);
		}
	}

	// Clean up now-empty old trip folders (e.g. if a row had been moved between trips before).
	const tripsRoot = path.join(dirs.dataDir, 'trips');
	for (const update of updates) {
		if (!isTripStorageKey(update.oldKey)) continue;
		try {
			pruneEmptyDirs(path.dirname(storageKeyBasePath(update.oldKey, dirs)), tripsRoot);
		} catch {
			// ignore cleanup errors
		}
	}

	return { moved: updates.length, alreadyInPlace, missingFiles };
}

/**
 * Backfill `media.thumb_size_bytes` for legacy rows (the column used to be NULL until first read).
 * Reads each stored thumbnail/poster size once (voice rows and missing files → 0) so that
 * serialising a media row never has to hit the filesystem or UPDATE during a GET. Idempotent:
 * only rows that are still NULL are touched.
 */
function migrateMediaThumbSizes(database: DatabaseSync, dirs: MediaStorageDirs): DataMigrationResult {
	const rows = database
		.prepare('SELECT id, mime, storage_key FROM media WHERE thumb_size_bytes IS NULL')
		.all() as Array<{ id: string; mime: string; storage_key: string }>;
	if (rows.length === 0) return { filled: 0, missing: 0 };
	let missing = 0;
	const update = database.prepare(
		'UPDATE media SET thumb_size_bytes = ? WHERE id = ? AND thumb_size_bytes IS NULL'
	);
	database.exec('BEGIN IMMEDIATE');
	try {
		for (const row of rows) {
			let bytes = 0;
			try {
				bytes = fs.statSync(mediaStoragePaths(row.storage_key, row.mime, dirs).thumb).size;
			} catch {
				bytes = 0;
				if (!row.mime.startsWith('audio/')) missing += 1;
			}
			update.run(bytes, row.id);
		}
		database.exec('COMMIT');
	} catch (err) {
		database.exec('ROLLBACK');
		throw new Error(`Media thumbnail size backfill failed: ${(err as Error).message}`);
	}
	return { filled: rows.length, missing };
}

const DATA_MIGRATIONS: DataMigration[] = [
	{ name: TRIP_MEDIA_FOLDERS_MIGRATION, run: migrateTripMediaFolders },
	{ name: MEDIA_THUMB_SIZES_MIGRATION, run: migrateMediaThumbSizes }
];

export interface AppliedDataMigration {
	name: string;
	result: DataMigrationResult;
}

/**
 * Run every pending data migration in order and record it in `data_migrations`. Safe to call on
 * every DB open; already-applied migrations are skipped and a failing migration is not recorded.
 */
export function runDataMigrations(
	database: DatabaseSync,
	dirs: MediaStorageDirs,
	onApplied?: (entry: AppliedDataMigration) => void
): AppliedDataMigration[] {
	database.exec(
		'CREATE TABLE IF NOT EXISTS data_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)'
	);
	const applied = new Set(
		(database.prepare('SELECT name FROM data_migrations').all() as Array<{ name: string }>).map(
			(row) => row.name
		)
	);
	const entries: AppliedDataMigration[] = [];
	for (const migration of DATA_MIGRATIONS) {
		if (applied.has(migration.name)) continue;
		const result = migration.run(database, dirs);
		database
			.prepare('INSERT OR REPLACE INTO data_migrations (name, applied_at) VALUES (?, ?)')
			.run(migration.name, Date.now());
		const entry = { name: migration.name, result };
		entries.push(entry);
		onApplied?.(entry);
	}
	return entries;
}

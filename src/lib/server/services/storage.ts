import type { Dirent } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config';
import { db } from '../db';
import type { StorageUsage } from '#lib/shared/types.ts';

export type StorageBreakdown = Omit<StorageUsage, 'computedAt'>;

interface StorageUsageRow {
	total_bytes: number;
	uploads_bytes: number;
	spicy_bytes: number;
	chat_bytes: number;
	stickers_bytes: number;
	cache_bytes: number;
	database_bytes: number;
	other_bytes: number;
	computed_at: number;
}

function rowToUsage(row: StorageUsageRow): StorageUsage {
	return {
		totalBytes: row.total_bytes,
		uploadsBytes: row.uploads_bytes,
		spicyBytes: row.spicy_bytes,
		chatBytes: row.chat_bytes ?? 0,
		stickersBytes: row.stickers_bytes ?? 0,
		cacheBytes: row.cache_bytes,
		databaseBytes: row.database_bytes,
		otherBytes: row.other_bytes,
		computedAt: new Date(row.computed_at).toISOString()
	};
}

/**
 * Recursively sum every file under `rootDir`, split into the buckets shown in Settings →
 * Data & backups:
 *  - uploads:  DATA_DIR/uploads + DATA_DIR/trips (regular and trip media + thumbnails)
 *  - spicy:    DATA_DIR/spicy (opaque Spicy ciphertext)
 *  - chat:     DATA_DIR/chat (temporary encrypted Chat relay blobs)
 *  - stickers: DATA_DIR/stickers (per-person sticker images)
 *  - cache:    DATA_DIR/cache (on-the-fly picture derivative cache)
 *  - database: DATA_DIR/app.db + its -wal / -shm files
 *  - other:    anything else under the data folder
 * Missing folders are treated as empty; symlinks and special files are ignored.
 */
export async function measureDataDir(rootDir: string = config.dataDir): Promise<StorageBreakdown> {
	const totals: StorageBreakdown = {
		totalBytes: 0,
		uploadsBytes: 0,
		spicyBytes: 0,
		chatBytes: 0,
		stickersBytes: 0,
		cacheBytes: 0,
		databaseBytes: 0,
		otherBytes: 0
	};
	const walk = async (dir: string, rel: string): Promise<void> => {
		let entries: Dirent[];
		try {
			entries = await fsp.readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			const relPath = rel ? `${rel}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				await walk(full, relPath);
				continue;
			}
			if (!entry.isFile()) continue;
			let size = 0;
			try {
				size = (await fsp.stat(full)).size;
			} catch {
				continue; // vanished while scanning — skip it
			}
			totals.totalBytes += size;
			const top = relPath.split('/')[0];
			if (top === 'uploads' || top === 'trips') totals.uploadsBytes += size;
			else if (top === 'spicy') totals.spicyBytes += size;
			else if (top === 'chat') totals.chatBytes += size;
			else if (top === 'stickers') totals.stickersBytes += size;
			else if (top === 'cache') totals.cacheBytes += size;
			else if (relPath.startsWith('app.db')) totals.databaseBytes += size;
			else totals.otherBytes += size;
		}
	};
	await walk(rootDir, '');
	return totals;
}

/** Last cached full data-folder scan (null before the first scan). */
export function getCachedStorageUsage(): StorageUsage | null {
	const row = db().prepare('SELECT * FROM storage_usage WHERE id = 1').get() as
		| StorageUsageRow
		| undefined;
	return row ? rowToUsage(row) : null;
}

let inFlight: Promise<StorageUsage> | null = null;

/**
 * Run a fresh scan of the data folder and replace the cached value. Concurrent callers share
 * the same scan. Returns the new cached usage (with `computedAt`).
 */
export async function recomputeStorageUsage(): Promise<StorageUsage> {
	if (inFlight) return inFlight;
	inFlight = (async () => {
		const measured = await measureDataDir(config.dataDir);
		const now = Date.now();
		db()
			.prepare(
				`INSERT INTO storage_usage
				   (id, total_bytes, uploads_bytes, spicy_bytes, chat_bytes, stickers_bytes, cache_bytes, database_bytes, other_bytes, computed_at)
				 VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT(id) DO UPDATE SET
				   total_bytes = excluded.total_bytes,
				   uploads_bytes = excluded.uploads_bytes,
				   spicy_bytes = excluded.spicy_bytes,
				   chat_bytes = excluded.chat_bytes,
				   stickers_bytes = excluded.stickers_bytes,
				   cache_bytes = excluded.cache_bytes,
				   database_bytes = excluded.database_bytes,
				   other_bytes = excluded.other_bytes,
				   computed_at = excluded.computed_at`
			)
			.run(
				measured.totalBytes,
				measured.uploadsBytes,
				measured.spicyBytes,
				measured.chatBytes,
				measured.stickersBytes,
				measured.cacheBytes,
				measured.databaseBytes,
				measured.otherBytes,
				now
			);
		return { ...measured, computedAt: new Date(now).toISOString() };
	})().finally(() => {
		inFlight = null;
	});
	return inFlight;
}

/** Cached usage, or compute it once if nothing has been cached yet. */
export async function getStorageUsage(): Promise<StorageUsage> {
	return getCachedStorageUsage() ?? (await recomputeStorageUsage());
}

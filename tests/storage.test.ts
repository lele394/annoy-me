import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/lib/server/config.ts';
import { db } from '../src/lib/server/db/index.ts';

let storage: typeof import('../src/lib/server/services/storage.ts');

beforeAll(async () => {
	storage = await import('../src/lib/server/services/storage.ts');
	// Open the DB so migrations (incl. storage_usage) are applied.
	db();
});

describe('data-folder storage usage', () => {
	it('measures every file under the folder and splits it into uploads (incl. trips), Spicy, Chat, stickers, cache, database and other', async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'annoy-storage-'));
		try {
			const write = (rel: string, bytes: number) => {
				const full = path.join(root, ...rel.split('/'));
				fs.mkdirSync(path.dirname(full), { recursive: true });
				fs.writeFileSync(full, Buffer.alloc(bytes, 7));
			};
			write('uploads/2026/12/a-full.jpg', 1000);
			write('uploads/2026/12/a-thumb.webp', 200);
			write('trips/trip_abc/b-full.jpg', 1500);
			write('trips/trip_abc/b-thumb.webp', 250);
			write('spicy/spi_x-full.bin', 5000);
			write('spicy/spi_x-thumb.bin', 300);
			write('spicy/spi_x-meta.bin', 40);
			write('chat/chb_x.bin', 700);
			write('stickers/owner/stk_x.webp', 300);
			write('cache/media/2026/12/a-w1200.webp', 800);
			write('app.db', 4096);
			write('app.db-wal', 512);
			write('notes/other.txt', 10);
			write('manifest.json', 5);

			const measured = await storage.measureDataDir(root);
			expect(measured).toEqual({
				totalBytes: 1000 + 200 + 1500 + 250 + 5000 + 300 + 40 + 700 + 300 + 800 + 4096 + 512 + 10 + 5,
				uploadsBytes: 1200 + 1500 + 250,
				spicyBytes: 5340,
				chatBytes: 700,
				stickersBytes: 300,
				cacheBytes: 800,
				databaseBytes: 4608,
				otherBytes: 15
			});
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	it('treats a missing folder as empty', async () => {
		const missing = path.join(os.tmpdir(), `annoy-missing-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		expect(await storage.measureDataDir(missing)).toEqual({
			totalBytes: 0,
			uploadsBytes: 0,
			spicyBytes: 0,
			chatBytes: 0,
			stickersBytes: 0,
			cacheBytes: 0,
			databaseBytes: 0,
			otherBytes: 0
		});
	});

	it('caches the scan in the DB, returns the cached value until recomputed, and updates it on demand', async () => {
		// The test data dir starts empty of storage_usage rows (fresh DB per test file).
		expect(storage.getCachedStorageUsage()).toBeNull();

		fs.mkdirSync(config.uploadsDir, { recursive: true });
		fs.mkdirSync(config.spicyDir, { recursive: true });
		fs.mkdirSync(config.stickersDir, { recursive: true });
		fs.mkdirSync(config.cacheDir, { recursive: true });
		fs.writeFileSync(path.join(config.uploadsDir, 'probe.jpg'), Buffer.alloc(1234, 1));
		fs.writeFileSync(path.join(config.spicyDir, 'probe-full.bin'), Buffer.alloc(432, 2));
		fs.writeFileSync(path.join(config.stickersDir, 'probe.webp'), Buffer.alloc(210, 5));
		fs.writeFileSync(path.join(config.cacheDir, 'probe-w1200.webp'), Buffer.alloc(64, 3));

		// First GET-like call has no cache yet → scans and caches.
		const first = await storage.getStorageUsage();
		expect(first.uploadsBytes).toBe(1234);
		expect(first.spicyBytes).toBe(432);
		expect(first.chatBytes).toBe(0);
		expect(first.stickersBytes).toBe(210);
		expect(first.cacheBytes).toBe(64);
		expect(first.databaseBytes).toBeGreaterThan(0);
		expect(first.totalBytes).toBe(
			first.uploadsBytes +
				first.spicyBytes +
				first.chatBytes +
				first.stickersBytes +
				first.cacheBytes +
				first.databaseBytes +
				first.otherBytes
		);
		expect(Date.parse(first.computedAt)).toBeGreaterThan(0);
		expect(storage.getCachedStorageUsage()).toEqual(first);

		// A new upload does not change the cached value until Recompute is asked for.
		fs.writeFileSync(path.join(config.uploadsDir, 'probe2.jpg'), Buffer.alloc(2000, 4));
		expect(await storage.getStorageUsage()).toEqual(first);

		const second = await storage.recomputeStorageUsage();
		expect(second.uploadsBytes).toBe(1234 + 2000);
		expect(second.spicyBytes).toBe(432);
		expect(second.stickersBytes).toBe(210);
		expect(second.cacheBytes).toBe(64);
		expect(Date.parse(second.computedAt)).toBeGreaterThanOrEqual(Date.parse(first.computedAt));
		expect(storage.getCachedStorageUsage()).toEqual(second);

		// Concurrent recomputes share one scan and leave one consistent cached row.
		const [a, b] = await Promise.all([storage.recomputeStorageUsage(), storage.recomputeStorageUsage()]);
		expect(a.totalBytes).toBe(b.totalBytes);
		const rows = db().prepare('SELECT COUNT(*) AS n FROM storage_usage').get() as { n: number };
		expect(rows.n).toBe(1);
	});
});

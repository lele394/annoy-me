import fs from 'node:fs';
import sharp from 'sharp';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { config } from '../src/lib/server/config.ts';
import { db } from '../src/lib/server/db/index.ts';
import {
	MEDIA_THUMB_SIZES_MIGRATION,
	runDataMigrations
} from '../src/lib/server/db/data-migrations.ts';
import { mediaStoragePaths } from '../src/lib/server/media-paths.ts';
import { authFor, makeClientId, seedPair } from './helpers.ts';

let messages: typeof import('../src/lib/server/services/messages.ts');
let media: typeof import('../src/lib/server/services/media.ts');

let pngSeed = 0;
async function tinyPng(): Promise<Buffer> {
	pngSeed += 1;
	return sharp({
		create: {
			width: 64 + (pngSeed % 7),
			height: 48,
			channels: 3,
			background: { r: pngSeed * 17 % 255, g: pngSeed * 31 % 255, b: pngSeed * 47 % 255 }
		}
	})
		.png()
		.toBuffer();
}

const PICTURE_COUNT = 12;
let owner: ReturnType<typeof authFor>;

beforeAll(async () => {
	seedPair();
	owner = authFor('owner');
	messages = await import('../src/lib/server/services/messages.ts');
	media = await import('../src/lib/server/services/media.ts');
	for (let i = 0; i < PICTURE_COUNT; i += 1) {
		const uploaded = await media.createMediaFromUpload(await tinyPng(), owner.user.id);
		messages.createMessage(owner, {
			clientId: makeClientId(),
			kind: 'picture',
			body: `Picture ${i}`,
			mediaId: uploaded.id
		});
	}
});

describe('message listing avoids N+1 media queries', () => {
	it('serialises a full page of picture messages with a bounded number of DB statements', () => {
		const database = db();
		const prepare = vi.spyOn(database, 'prepare');
		try {
			const page = messages.listMessages(owner, { limit: 50 });
			expect(page.messages).toHaveLength(PICTURE_COUNT);
			for (const message of page.messages) {
				expect(message.media?.thumbUrl).toMatch(/^\/api\/v1\/media\/med_/);
				expect(message.media?.fullUrl).toMatch(/^\/api\/v1\/media\/med_/);
				expect(message.media?.storageBytes).toBeGreaterThan(message.media!.sizeBytes);
			}
			// SELECT_MESSAGE (with the media join) + latestSeq + unreadCount — independent of page size.
			expect(prepare.mock.calls.length).toBeLessThanOrEqual(4);

			prepare.mockClear();
			const history = messages.listPhotoHistory({ limit: 50, viewerRole: 'owner' });
			expect(history.photos).toHaveLength(PICTURE_COUNT);
			expect(history.photos[0].media?.thumbUrl).toMatch(/^\/api\/v1\/media\/med_/);
			// One SELECT_MESSAGE (+ the lazy legacy fallback path only if a row had a NULL size).
			expect(prepare.mock.calls.length).toBeLessThanOrEqual(2);
		} finally {
			prepare.mockRestore();
		}
	});

	it('does not run a media SELECT or UPDATE per message on a plain text page', () => {
		const database = db();
		const prepare = vi.spyOn(database, 'prepare');
		try {
			const page = messages.listMessages(owner, { limit: 10 });
			expect(page.messages.length).toBeGreaterThan(0);
			expect(prepare.mock.calls.length).toBeLessThanOrEqual(4);
		} finally {
			prepare.mockRestore();
		}
	});
});

describe('legacy media thumb sizes are backfilled once, not on every read', () => {
	it('fills NULL thumb_size_bytes from the stored thumbnail at boot (idempotent)', () => {
		const database = db();
		const row = database
			.prepare("SELECT id, mime, storage_key, size_bytes FROM media WHERE mime LIKE 'image/%' LIMIT 1")
			.get() as { id: string; mime: string; storage_key: string; size_bytes: number };
		const expectedThumbBytes = fs.statSync(
			mediaStoragePaths(row.storage_key, row.mime, config).thumb
		).size;
		database.prepare('UPDATE media SET thumb_size_bytes = NULL WHERE id = ?').run(row.id);
		database.prepare('DELETE FROM data_migrations WHERE name = ?').run(MEDIA_THUMB_SIZES_MIGRATION);

		const applied = runDataMigrations(database, config);
		const entry = applied.find((migration) => migration.name === MEDIA_THUMB_SIZES_MIGRATION);
		expect(entry?.result.filled).toBe(1);
		const filled = database
			.prepare('SELECT thumb_size_bytes FROM media WHERE id = ?')
			.get(row.id) as { thumb_size_bytes: number | null };
		expect(filled.thumb_size_bytes).toBe(expectedThumbBytes);

		// Recorded now: the next boot skips it.
		const second = runDataMigrations(database, config);
		expect(second.map((migration) => migration.name)).not.toContain(MEDIA_THUMB_SIZES_MIGRATION);

		// And reading that media serialises its storage footprint without any further DB write.
		const prepare = vi.spyOn(database, 'prepare');
		const updateSpy = vi.spyOn(database, 'exec');
		try {
			const api = media.getMediaApi(row.id);
			expect(api?.storageBytes).toBe(row.size_bytes + expectedThumbBytes);
			// measure: no UPDATE statements issued during serialisation
			const updates = prepare.mock.calls.filter(([sql]) => /^\s*UPDATE/i.test(String(sql)));
			expect(updates).toHaveLength(0);
			expect(updateSpy).not.toHaveBeenCalled();
		} finally {
			prepare.mockRestore();
			updateSpy.mockRestore();
		}
	});

	it('still has a defensive lazy fallback if a row somehow stays NULL', () => {
		const database = db();
		const row = database
			.prepare("SELECT id, mime, storage_key, size_bytes FROM media WHERE mime LIKE 'image/%' LIMIT 1")
			.get() as { id: string; mime: string; storage_key: string; size_bytes: number };
		const expectedThumbBytes = fs.statSync(
			mediaStoragePaths(row.storage_key, row.mime, config).thumb
		).size;
		database.prepare('UPDATE media SET thumb_size_bytes = NULL WHERE id = ?').run(row.id);
		const api = media.getMediaApi(row.id);
		expect(api?.storageBytes).toBe(row.size_bytes + expectedThumbBytes);
		const after = database
			.prepare('SELECT thumb_size_bytes FROM media WHERE id = ?')
			.get(row.id) as { thumb_size_bytes: number | null };
		expect(after.thumb_size_bytes).toBe(expectedThumbBytes);
	});
});

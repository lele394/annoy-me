import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/lib/server/config.ts';
import { db } from '../src/lib/server/db/index.ts';
import {
	runDataMigrations,
	TRIP_MEDIA_FOLDERS_MIGRATION
} from '../src/lib/server/db/data-migrations.ts';
import { ApiError } from '../src/lib/server/http.ts';
import { newId } from '../src/lib/server/ids.ts';
import { derivativeCacheKey } from '../src/lib/shared/media-cache.ts';
import { authFor, OWNER, seedPair } from './helpers.ts';
import type { AuthContext } from '../src/lib/server/services/auth.ts';

let media: typeof import('../src/lib/server/services/media.ts');
let trips: typeof import('../src/lib/server/services/trips.ts');

let owner: AuthContext;
let partner: AuthContext;
let pngSeed = 0;

beforeAll(async () => {
	seedPair('Alex', 'Sam');
	media = await import('../src/lib/server/services/media.ts');
	trips = await import('../src/lib/server/services/trips.ts');
	owner = authFor('owner');
	partner = authFor('partner');
});

async function uniquePng(): Promise<Buffer> {
	pngSeed += 1;
	return sharp({
		create: {
			width: 48,
			height: 36,
			channels: 4,
			background: {
				r: (pngSeed * 53 + 17) % 256,
				g: (pngSeed * 97 + 41) % 256,
				b: (pngSeed * 31 + 90) % 256,
				alpha: 1
			}
		}
	})
		.png()
		.toBuffer();
}

async function uniqueJpeg(): Promise<Buffer> {
	pngSeed += 1;
	return sharp({
		create: {
			width: 64,
			height: 48,
			channels: 3,
			background: {
				r: (pngSeed * 43 + 11) % 256,
				g: (pngSeed * 71 + 23) % 256,
				b: (pngSeed * 29 + 67) % 256
			}
		}
	})
		.jpeg({ quality: 85 })
		.toBuffer();
}

function fakeMp4(extraBytes = 128): Buffer {
	const header = Buffer.alloc(24);
	header.writeUInt32BE(24, 0);
	header.write('ftyp', 4, 'latin1');
	header.write('isom', 8, 'latin1');
	header.write('isommp41', 16, 'latin1');
	return Buffer.concat([header, Buffer.alloc(extraBytes, 7)]);
}

describe('trip uploads live in data/trips/<tripId>/', () => {
	it('stores photos uploaded with a tripId straight into that trip folder', async () => {
		const trip = trips.createTrip(owner, { title: 'Direct folder trip', kind: 'personal' });
		const created = await media.createMediaFromUpload(await uniquePng(), owner.user.id, {
			tripId: trip.id
		});
		const row = media.getMediaRow(created.id)!;
		expect(row.storage_key).toBe(`trips/${trip.id}/${created.id}`);
		expect(media.mediaFilePath(row, 'full')).toBe(
			path.join(config.tripsDir, trip.id, `${created.id}-full.jpg`)
		);
		expect(media.mediaFilePath(row, 'thumb')).toBe(
			path.join(config.tripsDir, trip.id, `${created.id}-thumb.webp`)
		);
		expect(fs.existsSync(media.mediaFilePath(row, 'full'))).toBe(true);
		expect(fs.existsSync(media.mediaFilePath(row, 'thumb'))).toBe(true);
		// The app-facing derivative is built from the trip-folder copy and cached under its key.
		const cacheKey = derivativeCacheKey(config.mediaDerivativeMaxEdge);
		expect(media.mediaCacheFilePath(row, cacheKey)).toBe(
			path.join(config.cacheDir, 'trips', trip.id, `${created.id}-${cacheKey}.webp`)
		);
		const derivative = await media.getImageDerivative(row);
		expect(derivative.data.length).toBeGreaterThan(0);
		expect(derivative.fromCache).toBe(false);

		// Attaching it to the trip keeps it where it is (already in the trip folder).
		const image = trips.addTripImage(owner, trip.id, { mediaId: created.id, takenAt: null });
		expect(image.media.id).toBe(created.id);
		expect(media.getMediaRow(created.id)!.storage_key).toBe(`trips/${trip.id}/${created.id}`);
	});

	it('stores videos uploaded with a tripId (video + poster) in that trip folder', async () => {
		const trip = trips.createTrip(owner, { title: 'Video trip', kind: 'duo' });
		const created = await media.createVideoMediaFromUpload(
			fakeMp4(),
			await uniqueJpeg(),
			owner.user.id,
			{ tripId: trip.id }
		);
		const row = media.getMediaRow(created.id)!;
		expect(row.storage_key).toBe(`trips/${trip.id}/${created.id}`);
		const fullPath = media.mediaFilePath(row, 'full');
		const thumbPath = media.mediaFilePath(row, 'thumb');
		expect(fullPath).toBe(path.join(config.tripsDir, trip.id, `${created.id}-full.mp4`));
		expect(thumbPath).toBe(path.join(config.tripsDir, trip.id, `${created.id}-thumb.webp`));
		expect(fs.existsSync(fullPath)).toBe(true);
		expect(fs.existsSync(thumbPath)).toBe(true);
	});

	it('moves media uploaded without a tripId when it is attached to a trip', async () => {
		const trip = trips.createTrip(owner, { title: 'Moved trip', kind: 'personal' });
		const created = await media.createMediaFromUpload(await uniquePng(), owner.user.id);
		const before = media.getMediaRow(created.id)!;
		expect(before.storage_key).toMatch(/^\d{4}\/\d{2}\/med_/);
		const oldFull = media.mediaFilePath(before, 'full');
		const oldThumb = media.mediaFilePath(before, 'thumb');
		expect(fs.existsSync(oldFull)).toBe(true);
		expect(fs.existsSync(oldThumb)).toBe(true);

		trips.addTripImage(owner, trip.id, { mediaId: created.id, takenAt: null });
		const after = media.getMediaRow(created.id)!;
		expect(after.storage_key).toBe(`trips/${trip.id}/${created.id}`);
		expect(media.mediaFilePath(after, 'full')).toBe(
			path.join(config.tripsDir, trip.id, `${created.id}-full.jpg`)
		);
		expect(fs.existsSync(media.mediaFilePath(after, 'full'))).toBe(true);
		expect(fs.existsSync(media.mediaFilePath(after, 'thumb'))).toBe(true);
		expect(fs.existsSync(oldFull)).toBe(false);
		expect(fs.existsSync(oldThumb)).toBe(false);
	});

	it('only allows the trip owner(s) to upload into a trip folder', () => {
		const personal = trips.createTrip(owner, { title: 'Owner only', kind: 'personal' });
		expect(() => trips.assertCanUploadToTrip(owner, personal.id)).not.toThrow();
		try {
			trips.assertCanUploadToTrip(partner, personal.id);
			throw new Error('expected ApiError');
		} catch (err) {
			expect(err).toBeInstanceOf(ApiError);
			expect((err as ApiError).status).toBe(403);
			expect((err as ApiError).code).toBe('forbidden');
		}
		const duo = trips.createTrip(partner, { title: 'Duo trip', kind: 'duo' });
		expect(() => trips.assertCanUploadToTrip(owner, duo.id)).not.toThrow();
	});

	it('migrates existing trip uploads into data/trips/<tripId>/ on the next boot and is idempotent', async () => {
		const trip = trips.createTrip(owner, { title: 'Legacy trip', kind: 'personal' });
		// Simulate pre-migration production data: a media row + files under uploads/YYYY/MM and a
		// trip_images link without the storage_key having been moved yet.
		const created = await media.createMediaFromUpload(await uniquePng(), owner.user.id);
		const row = media.getMediaRow(created.id)!;
		expect(row.storage_key).toMatch(/^\d{4}\/\d{2}\/med_/);
		const oldFull = media.mediaFilePath(row, 'full');
		const oldThumb = media.mediaFilePath(row, 'thumb');
		const tripImageId = newId('timg', 12);
		const now = Date.now();
		db()
			.prepare(
				'INSERT INTO trip_images (id, trip_id, media_id, added_by, created_at) VALUES (?, ?, ?, ?, ?)'
			)
			.run(tripImageId, trip.id, created.id, OWNER, now);

		// A stale cached derivative for the old key should be cleaned with the move.
		const cacheKey = derivativeCacheKey(config.mediaDerivativeMaxEdge);
		const oldCachePath = media.mediaCacheFilePath(row, cacheKey);
		fs.mkdirSync(path.dirname(oldCachePath), { recursive: true });
		fs.writeFileSync(oldCachePath, Buffer.from('stale-derivative'));
		db()
			.prepare(
				`INSERT INTO media_cache (media_id, day, hits_today, cached_until, cache_key, last_hit_at, updated_at)
				 VALUES (?, '2026-12-29', 3, ?, ?, ?, ?)`
			)
			.run(created.id, now + 86_400_000, cacheKey, now, now);

		// A regular non-trip upload must stay exactly where it is.
		const regular = await media.createMediaFromUpload(await uniquePng(), owner.user.id);
		const regularRow = media.getMediaRow(regular.id)!;
		const regularKey = regularRow.storage_key;
		const regularFull = media.mediaFilePath(regularRow, 'full');

		// Remove the boot-time marker so the migration runs again for this old row.
		db().prepare('DELETE FROM data_migrations WHERE name = ?').run(TRIP_MEDIA_FOLDERS_MIGRATION);
		const applied = runDataMigrations(db(), config);
		const entry = applied.find((item) => item.name === TRIP_MEDIA_FOLDERS_MIGRATION);
		expect(entry).toBeTruthy();
		expect(entry!.result.moved).toBeGreaterThanOrEqual(1);

		const movedRow = media.getMediaRow(created.id)!;
		expect(movedRow.storage_key).toBe(`trips/${trip.id}/${created.id}`);
		expect(media.mediaFilePath(movedRow, 'full')).toBe(
			path.join(config.tripsDir, trip.id, `${created.id}-full.jpg`)
		);
		expect(fs.existsSync(media.mediaFilePath(movedRow, 'full'))).toBe(true);
		expect(fs.existsSync(media.mediaFilePath(movedRow, 'thumb'))).toBe(true);
		expect(fs.existsSync(oldFull)).toBe(false);
		expect(fs.existsSync(oldThumb)).toBe(false);
		expect(fs.existsSync(oldCachePath)).toBe(false);
		expect(db().prepare('SELECT 1 FROM media_cache WHERE media_id = ?').get(created.id)).toBeUndefined();
		expect(
			db()
				.prepare('SELECT 1 FROM data_migrations WHERE name = ?')
				.get(TRIP_MEDIA_FOLDERS_MIGRATION)
		).toBeTruthy();

		expect(media.getMediaRow(regular.id)!.storage_key).toBe(regularKey);
		expect(fs.existsSync(regularFull)).toBe(true);

		// Running again does nothing and keeps everything in place.
		expect(runDataMigrations(db(), config)).toEqual([]);
		expect(media.getMediaRow(created.id)!.storage_key).toBe(`trips/${trip.id}/${created.id}`);
	});
});

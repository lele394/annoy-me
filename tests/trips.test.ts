import fs from 'node:fs';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '../src/lib/server/http.ts';
import { authFor, makeClientId, seedPair, OWNER, PARTNER } from './helpers.ts';
import type { AuthContext } from '../src/lib/server/services/auth.ts';

let trips: typeof import('../src/lib/server/services/trips.ts');
let media: typeof import('../src/lib/server/services/media.ts');
let messages: typeof import('../src/lib/server/services/messages.ts');

let owner: AuthContext;
let partner: AuthContext;

beforeAll(async () => {
	seedPair('Alex', 'Sam');
	trips = await import('../src/lib/server/services/trips.ts');
	media = await import('../src/lib/server/services/media.ts');
	messages = await import('../src/lib/server/services/messages.ts');
	owner = authFor('owner');
	partner = authFor('partner');
});

let pngSeed = 0;
/** A fresh, unique PNG per call (upload dedup skips identical pictures). */
async function tinyPng(): Promise<Buffer> {
	pngSeed += 1;
	return sharp({
		create: {
			width: 64,
			height: 48,
			channels: 4,
			background: { r: (pngSeed * 47 + 20) % 256, g: (pngSeed * 83 + 60) % 256, b: (pngSeed * 29 + 100) % 256, alpha: 1 }
		}
	})
		.png()
		.toBuffer();
}

async function upload(userId: string): Promise<string> {
	const created = await media.createMediaFromUpload(await tinyPng(), userId);
	return created.id;
}

function expectApiError(fn: () => unknown, status: number, code?: string): void {
	try {
		fn();
	} catch (err) {
		expect(err).toBeInstanceOf(ApiError);
		expect((err as ApiError).status).toBe(status);
		if (code) expect((err as ApiError).code).toBe(code);
		return;
	}
	throw new Error('expected ApiError');
}

async function expectApiErrorAsync(fn: () => Promise<unknown>, status: number, code?: string): Promise<void> {
	try {
		await fn();
	} catch (err) {
		expect(err).toBeInstanceOf(ApiError);
		expect((err as ApiError).status).toBe(status);
		if (code) expect((err as ApiError).code).toBe(code);
		return;
	}
	throw new Error('expected ApiError');
}

describe('trips', () => {
	it('creates personal and duo trips with a trimmed name and defaults', () => {
		const personal = trips.createTrip(owner, { title: '  Solo hike  ', kind: 'personal' });
		expect(personal).toMatchObject({
			title: 'Solo hike',
			kind: 'personal',
			createdBy: 'owner',
			notes: '',
			notesPreview: '',
			imageCount: 0,
			locatedCount: 0,
			coverThumbUrl: null,
			coverFullUrl: null,
			canEdit: true,
			images: []
		});
		expect(personal.id).toMatch(/^trip_/);

		const duo = trips.createTrip(partner, { title: 'Lisbon weekend', kind: 'duo', notes: 'Pastéis!' });
		expect(duo).toMatchObject({ title: 'Lisbon weekend', kind: 'duo', createdBy: 'partner', notes: 'Pastéis!' });
		// A duo trip is owned by both people.
		expect(trips.getTrip(owner, duo.id).canEdit).toBe(true);
		expect(trips.getTrip(partner, duo.id).canEdit).toBe(true);
		// The other person can see a personal trip, but cannot edit it.
		const seenByPartner = trips.getTrip(partner, personal.id);
		expect(seenByPartner.canEdit).toBe(false);
		expect(seenByPartner.title).toBe('Solo hike');
	});

	it('validates the trip name and kind', () => {
		expectApiError(() => trips.createTrip(owner, { title: '   ', kind: 'duo' }), 400, 'validation_error');
		expectApiError(() => trips.createTrip(owner, { title: 'x'.repeat(81), kind: 'duo' }), 400, 'validation_error');
		expectApiError(
			() => trips.createTrip(owner, { title: 'Bad kind', kind: 'group' as never }),
			400,
			'validation_error'
		);
		expect(() => trips.createTrip(owner, { title: 'x'.repeat(80), kind: 'personal' })).not.toThrow();
	});

	it('lists trips newest first with counts, cover photo and notes preview', async () => {
		const older = trips.createTrip(owner, { title: 'Older trip', kind: 'personal' });
		const newer = trips.createTrip(owner, { title: 'Newer trip', kind: 'duo', notes: '  Line one\n\nline   two  ' });
		const ids = trips.listTrips(owner).map((trip) => trip.id);
		expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(older.id));

		const m1 = await upload(OWNER);
		trips.addTripImage(owner, newer.id, {
			mediaId: m1,
			location: { lat: 48.8584, lon: 2.2945, accuracyM: 12, source: 'exif' },
			takenAt: '2027-01-02T09:00:00.000Z'
		});
		const m2 = await upload(OWNER);
		trips.addTripImage(owner, newer.id, { mediaId: m2, takenAt: '2027-01-04T18:00:00.000Z' });

		const summary = trips.listTrips(owner).find((trip) => trip.id === newer.id)!;
		expect(summary.imageCount).toBe(2);
		expect(summary.videoCount).toBe(0);
		expect(summary.firstTakenAt).toBe('2027-01-02T09:00:00.000Z');
		expect(summary.lastTakenAt).toBe('2027-01-04T18:00:00.000Z');
		expect(summary.locatedCount).toBe(1);
		expect(summary.coverThumbUrl).toBe(`/api/v1/media/${m2}?variant=thumb`);
		expect(summary.coverFullUrl).toBe(`/api/v1/media/${m2}`);
		expect(summary.notesPreview).toBe('Line one line two');
		expect(summary.canEdit).toBe(true);
		// The partner sees the same list; duo trips are editable for them too.
		const asPartner = trips.listTrips(partner).find((trip) => trip.id === newer.id)!;
		expect(asPartner.canEdit).toBe(true);
		expect(asPartner.imageCount).toBe(2);
	});

	it('orders trips chronologically (newest taken item on top, oldest at the bottom) and exposes each time window', async () => {
		const tripOld = trips.createTrip(owner, { title: 'Old trip (2018)', kind: 'personal' });
		const tripMid = trips.createTrip(owner, { title: 'Mid trip (2025)', kind: 'duo' });
		const tripNew = trips.createTrip(partner, { title: 'New trip (2026)', kind: 'duo' });
		const tripUndated = trips.createTrip(owner, { title: 'Undated trip', kind: 'personal' });

		// Created first, taken long ago.
		trips.addTripImage(owner, tripOld.id, {
			mediaId: await upload(OWNER),
			takenAt: '2018-03-07T15:21:21.000Z'
		});
		trips.addTripImage(owner, tripMid.id, {
			mediaId: await upload(OWNER),
			takenAt: '2025-06-01T10:00:00.000Z'
		});
		trips.addTripImage(owner, tripMid.id, {
			mediaId: await upload(OWNER),
			takenAt: '2025-06-10T10:00:00.000Z'
		});
		// Added out of order, plus one undated item that must not widen the window.
		trips.addTripImage(partner, tripNew.id, {
			mediaId: await upload(PARTNER),
			takenAt: '2026-09-15T09:00:00.000Z'
		});
		trips.addTripImage(partner, tripNew.id, {
			mediaId: await upload(PARTNER),
			takenAt: '2026-07-01T09:00:00.000Z'
		});
		trips.addTripImage(partner, tripNew.id, { mediaId: await upload(PARTNER), takenAt: null });
		// Photos without a date only → falls back to when the trip was created.
		trips.addTripImage(owner, tripUndated.id, { mediaId: await upload(OWNER), takenAt: null });

		const list = trips.listTrips(owner);
		const index = (id: string) => list.findIndex((trip) => trip.id === id);
		// Newest taken on top … oldest taken at the bottom.
		expect(index(tripNew.id)).toBeLessThan(index(tripMid.id));
		expect(index(tripMid.id)).toBeLessThan(index(tripOld.id));
		// The undated trip (created just now) sorts by its creation date → above all dated ones.
		expect(index(tripUndated.id)).toBeLessThan(index(tripNew.id));

		const byId = (id: string) => list.find((trip) => trip.id === id)!;
		expect(byId(tripNew.id)).toMatchObject({
			firstTakenAt: '2026-07-01T09:00:00.000Z',
			lastTakenAt: '2026-09-15T09:00:00.000Z'
		});
		expect(byId(tripOld.id)).toMatchObject({
			firstTakenAt: '2018-03-07T15:21:21.000Z',
			lastTakenAt: '2018-03-07T15:21:21.000Z'
		});
		expect(byId(tripUndated.id)).toMatchObject({ firstTakenAt: null, lastTakenAt: null });
		// The detail payload carries the same window (undated items ignored).
		expect(trips.getTrip(owner, tripNew.id)).toMatchObject({
			firstTakenAt: '2026-07-01T09:00:00.000Z',
			lastTakenAt: '2026-09-15T09:00:00.000Z',
			imageCount: 3
		});
		expect(trips.getTrip(partner, tripNew.id)).toMatchObject({
			firstTakenAt: '2026-07-01T09:00:00.000Z',
			lastTakenAt: '2026-09-15T09:00:00.000Z'
		});
		expect(trips.getTrip(owner, tripUndated.id)).toMatchObject({ firstTakenAt: null, lastTakenAt: null });
	});

	it('personal trip: only the creator can add photos, edit or delete; the other person can still look', async () => {
		const trip = trips.createTrip(owner, { title: 'Personal one', kind: 'personal' });

		// Partner cannot add photos, edit name/notes or delete the trip.
		const partnerMedia = await upload(PARTNER);
		expectApiError(
			() => trips.addTripImage(partner, trip.id, { mediaId: partnerMedia }),
			403,
			'forbidden'
		);
		expectApiError(() => trips.updateTrip(partner, trip.id, { notes: 'hacked' }), 403, 'forbidden');
		expectApiError(() => trips.updateTrip(partner, trip.id, { title: 'Renamed' }), 403, 'forbidden');
		await expectApiErrorAsync(() => trips.deleteTrip(partner, trip.id), 403, 'forbidden');
		expect(trips.getTrip(partner, trip.id)).toMatchObject({ title: 'Personal one', notes: '', canEdit: false });

		// Owner adds a photo with its own EXIF location and capture date.
		const m1 = await upload(OWNER);
		const image = trips.addTripImage(owner, trip.id, {
			mediaId: m1,
			location: { lat: 45.764, lon: 4.8357, accuracyM: null, source: 'exif' },
			takenAt: '2026-08-01T10:15:00.000Z'
		});
		expect(image).toMatchObject({
			tripId: trip.id,
			addedBy: 'owner',
			location: { lat: 45.764, lon: 4.8357, accuracyM: null, source: 'exif' },
			takenAt: '2026-08-01T10:15:00.000Z'
		});
		expect(image.media).toMatchObject({ id: m1, thumbUrl: `/api/v1/media/${m1}?variant=thumb` });

		// Partner sees the photo and the notes; still cannot delete the photo.
		await expectApiErrorAsync(() => trips.deleteTripImage(partner, trip.id, image.id), 403, 'forbidden');
		expect(trips.getTrip(partner, trip.id).images.map((i) => i.id)).toEqual([image.id]);
		expect(trips.getTrip(owner, trip.id)).toMatchObject({ imageCount: 1, locatedCount: 1 });

		// Owner edits the name and notes.
		const updated = trips.updateTrip(owner, trip.id, { title: 'Renamed by owner', notes: 'A quiet walk.' });
		expect(updated.title).toBe('Renamed by owner');
		expect(updated.notes).toBe('A quiet walk.');
		expect(trips.getTrip(partner, trip.id).notes).toBe('A quiet walk.');

		// Owner deletes the photo → row, media row and files are gone.
		const row = media.getMediaRow(m1)!;
		const fullPath = media.mediaFilePath(row, 'full');
		expect(fs.existsSync(fullPath)).toBe(true);
		await trips.deleteTripImage(owner, trip.id, image.id);
		expect(media.getMediaRow(m1)).toBeUndefined();
		expect(fs.existsSync(fullPath)).toBe(false);
		expect(trips.getTrip(owner, trip.id)).toMatchObject({ imageCount: 0, locatedCount: 0, coverThumbUrl: null });

		// Owner deletes the trip; it is gone for both.
		await trips.deleteTrip(owner, trip.id);
		expectApiError(() => trips.getTrip(owner, trip.id), 404, 'not_found');
		expectApiError(() => trips.getTrip(partner, trip.id), 404, 'not_found');
		expect(trips.listTrips(owner).some((t) => t.id === trip.id)).toBe(false);
	});

	it('duo trip: both people can add photos, edit notes and title, delete photos and the trip', async () => {
		const trip = trips.createTrip(owner, { title: 'Together', kind: 'duo' });

		const partnerMedia = await upload(PARTNER);
		const partnerImage = trips.addTripImage(partner, trip.id, {
			mediaId: partnerMedia,
			takenAt: '2026-09-01T09:00:00.000Z'
		});
		expect(partnerImage).toMatchObject({ addedBy: 'partner', location: null, takenAt: '2026-09-01T09:00:00.000Z' });

		const ownerMedia = await upload(OWNER);
		const ownerImage = trips.addTripImage(owner, trip.id, {
			mediaId: ownerMedia,
			location: { lat: 38.7223, lon: -9.1393, accuracyM: 25, source: 'exif' },
			takenAt: '2026-09-02T18:00:00.000Z'
		});
		expect(ownerImage).toMatchObject({
			addedBy: 'owner',
			location: { lat: 38.7223, lon: -9.1393, accuracyM: 25, source: 'exif' },
			takenAt: '2026-09-02T18:00:00.000Z'
		});

		// Story order: oldest taken first.
		expect(trips.getTrip(owner, trip.id).images.map((i) => i.id)).toEqual([partnerImage.id, ownerImage.id]);
		expect(trips.getTrip(partner, trip.id)).toMatchObject({ imageCount: 2, locatedCount: 1 });

		// Both can edit the name and notes.
		expect(trips.updateTrip(partner, trip.id, { notes: 'Sam was here.' }).notes).toBe('Sam was here.');
		expect(trips.updateTrip(owner, trip.id, { title: 'Together — Lisbon', notes: 'Sun, tiles, pastéis.' })).toMatchObject({
			title: 'Together — Lisbon',
			notes: 'Sun, tiles, pastéis.'
		});

		// Either owner can delete any photo in a duo trip.
		await trips.deleteTripImage(partner, trip.id, ownerImage.id);
		expect(trips.getTrip(owner, trip.id).images.map((i) => i.id)).toEqual([partnerImage.id]);
		expect(media.getMediaRow(ownerMedia)).toBeUndefined();

		// Either owner can delete the trip; remaining photos and their media go with it.
		const partnerRow = media.getMediaRow(partnerMedia)!;
		const partnerFilePath = media.mediaFilePath(partnerRow, 'full');
		await trips.deleteTrip(partner, trip.id);
		expectApiError(() => trips.getTrip(owner, trip.id), 404, 'not_found');
		expect(media.getMediaRow(partnerMedia)).toBeUndefined();
		expect(fs.existsSync(partnerFilePath)).toBe(false);
	});

	it('stores each photo’s own capture date, orders photos by it (unknown last) and uses the newest taken as cover', async () => {
		const trip = trips.createTrip(owner, { title: 'Dates', kind: 'duo' });
		const undatedMedia = await upload(OWNER);
		const undated = trips.addTripImage(owner, trip.id, { mediaId: undatedMedia });
		expect(undated.takenAt).toBeNull();
		const laterMedia = await upload(OWNER);
		const later = trips.addTripImage(owner, trip.id, {
			mediaId: laterMedia,
			takenAt: '2026-05-02T15:30:00.000Z'
		});
		const earlierMedia = await upload(PARTNER);
		const earlier = trips.addTripImage(partner, trip.id, {
			mediaId: earlierMedia,
			takenAt: '2026-05-01T08:00:00.000Z'
		});

		// Sorted by when the photo was taken, oldest first; an unknown date goes last even though it was added first.
		const detail = trips.getTrip(owner, trip.id);
		expect(detail.images.map((i) => i.id)).toEqual([earlier.id, later.id, undated.id]);
		// The cover is the latest taken photo — an undated photo (added most recently) never outranks a dated one.
		expect(detail.coverThumbUrl).toBe(`/api/v1/media/${laterMedia}?variant=thumb`);
		const summary = trips.listTrips(owner).find((t) => t.id === trip.id)!;
		expect(summary.coverThumbUrl).toBe(`/api/v1/media/${laterMedia}?variant=thumb`);
		expect(summary.locatedCount).toBe(0);

		// Dated photos come before undated ones even when the undated photo was added later;
		// a timezone offset in takenAt is normalised to UTC.
		const offsetTrip = trips.createTrip(owner, { title: 'Offsets', kind: 'personal' });
		const a = await upload(OWNER);
		const first = trips.addTripImage(owner, offsetTrip.id, { mediaId: a });
		const b = await upload(OWNER);
		const second = trips.addTripImage(owner, offsetTrip.id, {
			mediaId: b,
			takenAt: '2026-05-03T10:00:00+02:00'
		});
		expect(second.takenAt).toBe('2026-05-03T08:00:00.000Z');
		expect(trips.getTrip(owner, offsetTrip.id).images.map((i) => i.id)).toEqual([second.id, first.id]);
		expect(trips.getTrip(owner, offsetTrip.id).coverThumbUrl).toBe(`/api/v1/media/${b}?variant=thumb`);

		// When no photo has a taken date, the cover falls back to the photo added last.
		const fallbackTrip = trips.createTrip(owner, { title: 'No dates', kind: 'personal' });
		const c = await upload(OWNER);
		trips.addTripImage(owner, fallbackTrip.id, { mediaId: c });
		const d = await upload(OWNER);
		trips.addTripImage(owner, fallbackTrip.id, { mediaId: d });
		expect(trips.getTrip(owner, fallbackTrip.id).coverThumbUrl).toBe(`/api/v1/media/${d}?variant=thumb`);
	});

	it('rejects device locations and bad capture dates for trip photos', async () => {
		const trip = trips.createTrip(owner, { title: 'No device location', kind: 'personal' });
		const m1 = await upload(OWNER);
		expectApiError(
			() =>
				trips.addTripImage(owner, trip.id, {
					mediaId: m1,
					location: { lat: 48.85, lon: 2.35, source: 'device' as never }
				}),
			400,
			'validation_error'
		);
		expectApiError(
			() => trips.addTripImage(owner, trip.id, { mediaId: m1, takenAt: 'not-a-date' }),
			400,
			'validation_error'
		);
		// Nothing was inserted by the rejected calls.
		expect(trips.getTrip(owner, trip.id).images).toEqual([]);
	});

	it('stores trip notes with no length limit', () => {
		const trip = trips.createTrip(owner, { title: 'Long story', kind: 'personal' });
		const longNotes = `${'Day one: we walked along the river and ate too much.\n'.repeat(4000)}🌍 end`;
		expect(longNotes.length).toBeGreaterThan(150_000);
		const saved = trips.updateTrip(owner, trip.id, { notes: longNotes });
		expect(saved.notes).toBe(longNotes);
		expect(saved.notes.length).toBe(longNotes.length);
		expect(trips.getTrip(owner, trip.id).notes).toBe(longNotes);
		// The list preview is a short, single-line excerpt.
		const summary = trips.listTrips(owner).find((t) => t.id === trip.id)!;
		expect(summary.notesPreview.length).toBeLessThanOrEqual(160);
		expect(summary.notesPreview).not.toContain('\n');
		expect(summary.notesPreview.endsWith('…')).toBe(true);
	});

	it('accepts videos in a trip, counts them separately and keeps them out of picture messages', async () => {
		const trip = trips.createTrip(owner, { title: 'With video', kind: 'duo' });
		const poster = await tinyPng();
		const mp4 = Buffer.concat([
			Buffer.from([0, 0, 0, 24]),
			Buffer.from('ftypisom', 'latin1'),
			Buffer.from([0, 0, 0, 0]),
			Buffer.from('isommp41', 'latin1'),
			Buffer.alloc(64, 3)
		]);
		const video = await media.createVideoMediaFromUpload(mp4, poster, OWNER);
		expect(video.mime).toBe('video/mp4');
		const still = await upload(OWNER);

		// 2026-06-01 video + 2026-06-02 photo → the photo is newer, is the cover, and the map count is 1 of 2.
		const videoImage = trips.addTripImage(owner, trip.id, { mediaId: video.id, takenAt: '2026-06-01T10:00:00.000Z' });
		const photoImage = trips.addTripImage(owner, trip.id, {
			mediaId: still,
			takenAt: '2026-06-02T10:00:00.000Z',
			location: { lat: 48.85, lon: 2.35, accuracyM: null, source: 'exif' }
		});
		expect(videoImage).toMatchObject({
			takenAt: '2026-06-01T10:00:00.000Z',
			location: null,
			media: { mime: 'video/mp4' }
		});
		const detail = trips.getTrip(partner, trip.id);
		expect(detail).toMatchObject({ imageCount: 2, videoCount: 1, locatedCount: 1 });
		expect(detail.images.map((i) => i.id)).toEqual([videoImage.id, photoImage.id]);
		expect(detail.coverThumbUrl).toBe(`/api/v1/media/${still}?variant=thumb`);
		const summary = trips.listTrips(owner).find((t) => t.id === trip.id)!;
		expect(summary).toMatchObject({ imageCount: 2, videoCount: 1, locatedCount: 1 });
		expect(summary.coverThumbUrl).toBe(`/api/v1/media/${still}?variant=thumb`);

		// A trip video cannot be sent as a picture message (videos live in trips only).
		expectApiError(
			() =>
				messages.createMessage(owner, {
					clientId: makeClientId(),
					kind: 'picture',
					mediaId: video.id
				}),
			400,
			'validation_error'
		);
	});

	it('tracks per-person likes on trip media and lists who liked each item', async () => {
		const trip = trips.createTrip(owner, { title: 'Fav trip', kind: 'personal' });
		const otherTrip = trips.createTrip(owner, { title: 'Other fav trip', kind: 'duo' });
		const m1 = await upload(OWNER);
		const img1 = trips.addTripImage(owner, trip.id, {
			mediaId: m1,
			takenAt: '2026-04-02T10:00:00.000Z',
			location: { lat: 48.85, lon: 2.35, accuracyM: null, source: 'exif' }
		});
		const m2 = await upload(OWNER);
		const img2 = trips.addTripImage(owner, otherTrip.id, { mediaId: m2, takenAt: '2026-04-05T10:00:00.000Z' });
		expect(img1.favorite).toBe(false);
		expect(img1.likes).toEqual({ owner: false, partner: false });
		expect(img2.favorite).toBe(false);
		expect(img2.likes).toEqual({ owner: false, partner: false });

		// Even the non-owner of a personal trip can like its photo — for themselves only.
		const partnerLikes = trips.setTripImageFavorite(partner, trip.id, img1.id, true);
		expect(partnerLikes.favorite).toBe(true);
		expect(partnerLikes.likes).toEqual({ owner: false, partner: true });
		const asOwner = trips.getTrip(owner, trip.id).images.find((i) => i.id === img1.id)!;
		expect(asOwner.favorite).toBe(false); // owner has not liked it
		expect(asOwner.likes).toEqual({ owner: false, partner: true }); // but sees partner's like
		const asPartner = trips.getTrip(partner, trip.id).images.find((i) => i.id === img1.id)!;
		expect(asPartner.favorite).toBe(true);
		expect(asPartner.likes).toEqual({ owner: false, partner: true });

		// Owner likes the second photo → owner-only like.
		const ownerLikes = trips.setTripImageFavorite(owner, otherTrip.id, img2.id, true);
		expect(ownerLikes.favorite).toBe(true);
		expect(ownerLikes.likes).toEqual({ owner: true, partner: false });
		expect(trips.getTrip(partner, otherTrip.id).images.find((i) => i.id === img2.id)).toMatchObject({
			favorite: false,
			likes: { owner: true, partner: false }
		});

		// Timeline media list: every trip's items, newest taken first, trip title/kind + both likes
		// and the caller's own favorite flag.
		const itemsOwner = trips.listTripMediaForHistory(500, 'owner');
		const a = itemsOwner.find((i) => i.id === img1.id)!;
		const b = itemsOwner.find((i) => i.id === img2.id)!;
		expect(a).toMatchObject({
			tripTitle: 'Fav trip',
			tripKind: 'personal',
			favorite: false,
			likes: { owner: false, partner: true },
			media: { mime: 'image/jpeg' },
			location: { lat: 48.85, lon: 2.35, accuracyM: null, source: 'exif' }
		});
		expect(b).toMatchObject({
			tripTitle: 'Other fav trip',
			tripKind: 'duo',
			favorite: true,
			likes: { owner: true, partner: false },
			location: null,
			takenAt: '2026-04-05T10:00:00.000Z'
		});
		expect(itemsOwner.indexOf(b)).toBeLessThan(itemsOwner.indexOf(a));
		const itemsPartner = trips.listTripMediaForHistory(500, 'partner');
		expect(itemsPartner.find((i) => i.id === img1.id)).toMatchObject({
			favorite: true,
			likes: { owner: false, partner: true }
		});
		expect(itemsPartner.find((i) => i.id === img2.id)).toMatchObject({
			favorite: false,
			likes: { owner: true, partner: false }
		});

		// Filters (viewer = owner): me → img2, other (partner) → img1, both → none yet.
		const idsFor = (viewerRole: 'owner' | 'partner', likedBy: 'me' | 'other' | 'both'): string[] => {
			const ids: string[] = [];
			let cursor: string | null = null;
			for (let i = 0; i < 20; i += 1) {
				const page = trips.listTripMediaForHistoryPage({
					limit: 50,
					before: cursor,
					viewerRole,
					likedBy
				});
				ids.push(...page.items.map((item) => item.id));
				if (!page.nextCursor) break;
				cursor = page.nextCursor;
			}
			return ids;
		};
		expect(idsFor('owner', 'me')).toContain(img2.id);
		expect(idsFor('owner', 'me')).not.toContain(img1.id);
		expect(idsFor('owner', 'other')).toContain(img1.id);
		expect(idsFor('owner', 'other')).not.toContain(img2.id);
		expect(idsFor('owner', 'both')).not.toContain(img1.id);
		expect(idsFor('owner', 'both')).not.toContain(img2.id);
		expect(idsFor('partner', 'me')).toContain(img1.id);
		expect(idsFor('partner', 'me')).not.toContain(img2.id);
		expect(idsFor('partner', 'other')).toContain(img2.id);
		expect(idsFor('partner', 'other')).not.toContain(img1.id);

		// Owner also likes img1 → now liked by both.
		const both = trips.setTripImageFavorite(owner, trip.id, img1.id, true);
		expect(both.favorite).toBe(true);
		expect(both.likes).toEqual({ owner: true, partner: true });
		expect(idsFor('owner', 'both')).toContain(img1.id);
		expect(idsFor('owner', 'both')).not.toContain(img2.id);
		expect(idsFor('partner', 'both')).toContain(img1.id);
		expect(idsFor('owner', 'me')).toContain(img1.id);
		expect(idsFor('owner', 'me')).toContain(img2.id);
		expect(idsFor('owner', 'other')).toContain(img1.id);
		expect(idsFor('partner', 'other')).toContain(img1.id);
		expect(idsFor('partner', 'other')).toContain(img2.id);
		// Legacy favoritesOnly alias = likedBy "me".
		const legacy = trips.listTripMediaForHistoryPage({ limit: 100, viewerRole: 'owner', favoritesOnly: true });
		expect(legacy.items.map((item) => item.id)).toEqual(expect.arrayContaining([img1.id, img2.id]));

		// Owner unlikes img1: partner's like stays, owner's is gone; no longer liked by both.
		const unliked = trips.setTripImageFavorite(owner, trip.id, img1.id, false);
		expect(unliked.favorite).toBe(false);
		expect(unliked.likes).toEqual({ owner: false, partner: true });
		expect(trips.getTrip(partner, trip.id).images.find((i) => i.id === img1.id)).toMatchObject({
			favorite: true,
			likes: { owner: false, partner: true }
		});
		expect(idsFor('owner', 'both')).not.toContain(img1.id);
		expect(idsFor('partner', 'both')).not.toContain(img1.id);

		// Unknown trip / image in another trip → 404.
		expectApiError(() => trips.setTripImageFavorite(owner, 'trip_missing', img1.id, true), 404, 'not_found');
		expectApiError(() => trips.setTripImageFavorite(owner, otherTrip.id, img1.id, true), 404, 'not_found');
	});

	it('pages trip media for the timeline with a keyset cursor and per-person like filters', async () => {
		const trip = trips.createTrip(owner, { title: 'Paged trip', kind: 'duo' });
		const added: Array<{ id: string; takenAt: string }> = [];
		// Six dated items with distinct taken dates, added in a shuffled order.
		const dates = [
			'2026-03-03T10:00:00.000Z',
			'2026-03-01T10:00:00.000Z',
			'2026-03-06T10:00:00.000Z',
			'2026-03-02T10:00:00.000Z',
			'2026-03-05T10:00:00.000Z',
			'2026-03-04T10:00:00.000Z'
		];
		for (const takenAt of dates) {
			const image = trips.addTripImage(owner, trip.id, { mediaId: await upload(OWNER), takenAt });
			added.push({ id: image.id, takenAt });
		}
		// Partner likes March 2; owner likes March 5 (each like is per person).
		const fav1 = added.find((item) => item.takenAt.startsWith('2026-03-02'))!;
		const fav2 = added.find((item) => item.takenAt.startsWith('2026-03-05'))!;
		trips.setTripImageFavorite(partner, trip.id, fav1.id, true);
		trips.setTripImageFavorite(owner, trip.id, fav2.id, true);

		// Walk every page (4 per page) using the keyset cursor: no overlaps, no gaps, newest first.
		const walked: Array<{ id: string; takenAt: string | null; createdAt: string; fav: boolean; likes: { owner: boolean; partner: boolean } }> = [];
		let cursor: string | null = null;
		let pages = 0;
		let sawHasMore = false;
		do {
			const page = trips.listTripMediaForHistoryPage({ limit: 4, before: cursor, viewerRole: 'owner' });
			pages += 1;
			expect(page.items.length).toBeLessThanOrEqual(4);
			if (page.nextCursor !== null) {
				expect(page.hasMore).toBe(true);
				expect(page.nextCursor).toBe(trips.tripHistoryCursor(page.items[page.items.length - 1]));
				sawHasMore = true;
			} else {
				expect(page.hasMore).toBe(false);
			}
			walked.push(
				...page.items.map((item) => ({
					id: item.id,
					takenAt: item.takenAt,
					createdAt: item.createdAt,
					fav: item.favorite,
					likes: item.likes
				}))
			);
			cursor = page.nextCursor;
		} while (cursor !== null && pages < 50);
		expect(sawHasMore).toBe(true);
		expect(cursor).toBeNull();
		// Global order: newest (takenAt ?? createdAt) first, createdAt desc, id desc.
		const keyOf = (item: { takenAt: string | null; createdAt: string; id: string }) => ({
			sort: Date.parse(item.takenAt ?? item.createdAt),
			created: Date.parse(item.createdAt),
			id: item.id
		});
		for (let i = 1; i < walked.length; i += 1) {
			const a = keyOf(walked[i - 1]);
			const b = keyOf(walked[i]);
			const ordered =
				a.sort > b.sort ||
				(a.sort === b.sort && a.created > b.created) ||
				(a.sort === b.sort && a.created === b.created && a.id > b.id);
			expect(ordered, `${i}: ${walked[i - 1].id} before ${walked[i].id}`).toBe(true);
		}
		expect(new Set(walked.map((item) => item.id)).size).toBe(walked.length);
		// Our six items all appear, in descending taken order, with the right per-person likes.
		const ours = walked.filter((item) => added.some((entry) => entry.id === item.id));
		expect(ours.map((item) => item.takenAt)).toEqual([
			'2026-03-06T10:00:00.000Z',
			'2026-03-05T10:00:00.000Z',
			'2026-03-04T10:00:00.000Z',
			'2026-03-03T10:00:00.000Z',
			'2026-03-02T10:00:00.000Z',
			'2026-03-01T10:00:00.000Z'
		]);
		expect(ours.find((item) => item.id === fav1.id)).toMatchObject({
			fav: false, // owner's own like
			likes: { owner: false, partner: true }
		});
		expect(ours.find((item) => item.id === fav2.id)).toMatchObject({
			fav: true,
			likes: { owner: true, partner: false }
		});
		expect(ours.filter((item) => item.fav).map((item) => item.id)).toEqual([fav2.id]);

		// Helper: collect every id for one like filter/viewer.
		const walkFilter = (viewerRole: 'owner' | 'partner', likedBy: 'me' | 'other' | 'both'): string[] => {
			const ids: string[] = [];
			let c: string | null = null;
			for (let i = 0; i < 50; i += 1) {
				const page = trips.listTripMediaForHistoryPage({ limit: 3, before: c, viewerRole, likedBy });
				for (const item of page.items) {
					// every returned item really matches the filter for that viewer
					const own = viewerRole === 'owner' ? item.likes.owner : item.likes.partner;
					const other = viewerRole === 'owner' ? item.likes.partner : item.likes.owner;
					if (likedBy === 'me') expect(own).toBe(true);
					else if (likedBy === 'other') expect(other).toBe(true);
					else expect(own && other).toBe(true);
					expect(item.favorite).toBe(own);
					ids.push(item.id);
				}
				if (!page.nextCursor) break;
				c = page.nextCursor;
			}
			expect(new Set(ids).size).toBe(ids.length);
			return ids;
		};
		const ownerMe = walkFilter('owner', 'me');
		expect(ownerMe).toContain(fav2.id);
		expect(ownerMe).not.toContain(fav1.id);
		const ownerOther = walkFilter('owner', 'other');
		expect(ownerOther).toContain(fav1.id);
		expect(ownerOther).not.toContain(fav2.id);
		const ownerBoth = walkFilter('owner', 'both');
		expect(ownerBoth).not.toContain(fav1.id);
		expect(ownerBoth).not.toContain(fav2.id);
		const partnerMe = walkFilter('partner', 'me');
		expect(partnerMe).toContain(fav1.id);
		expect(partnerMe).not.toContain(fav2.id);
		const partnerOther = walkFilter('partner', 'other');
		expect(partnerOther).toContain(fav2.id);
		expect(partnerOther).not.toContain(fav1.id);

		// Partner also likes March 5 → fav2 is liked by both; only items liked by both show in the
		// intersection filter, paged the same way.
		trips.setTripImageFavorite(partner, trip.id, fav2.id, true);
		const ownerBoth2 = walkFilter('owner', 'both');
		expect(ownerBoth2).toContain(fav2.id);
		expect(ownerBoth2).not.toContain(fav1.id);
		const partnerBoth2 = walkFilter('partner', 'both');
		expect(partnerBoth2).toContain(fav2.id);
		expect(partnerBoth2).not.toContain(fav1.id);
		const favPage = trips.listTripMediaForHistoryPage({ limit: 100, viewerRole: 'owner', likedBy: 'both' });
		const favItem = favPage.items.find((item) => item.id === fav2.id)!;
		expect(favItem).toMatchObject({ favorite: true, likes: { owner: true, partner: true } });
		expect(favPage.items.every((item) => item.likes.owner && item.likes.partner)).toBe(true);

		// Wrapper still returns a plain newest-first list (default 50, cap 200) with the viewer's favorites.
		expect(trips.listTripMediaForHistory(3, 'owner')).toHaveLength(3);
		// Invalid cursors are rejected with 400 validation_error.
		expectApiError(
			() => trips.listTripMediaForHistoryPage({ before: 'not-a-cursor' }),
			400,
			'validation_error'
		);
	});

	it('rejects photos from other uploaders and photos already used in a message or another trip', async () => {
		const trip = trips.createTrip(owner, { title: 'Ownership', kind: 'duo' });
		const otherTrip = trips.createTrip(owner, { title: 'Other trip', kind: 'duo' });

		// Somebody else's upload cannot be attached by the caller.
		const partnerMedia = await upload(PARTNER);
		expectApiError(() => trips.addTripImage(owner, trip.id, { mediaId: partnerMedia }), 400, 'validation_error');
		expectApiError(() => trips.addTripImage(owner, trip.id, { mediaId: 'med_does_not_exist_123' }), 400);

		// A photo already in a trip cannot be added again (even to the same trip).
		const inTrip = await upload(OWNER);
		trips.addTripImage(owner, trip.id, { mediaId: inTrip });
		expectApiError(() => trips.addTripImage(owner, trip.id, { mediaId: inTrip }), 409, 'conflict');
		expectApiError(() => trips.addTripImage(owner, otherTrip.id, { mediaId: inTrip }), 409, 'conflict');

		// …and a trip photo cannot be sent as a message.
		expectApiError(
			() =>
				messages.createMessage(owner, {
					clientId: makeClientId(),
					kind: 'picture',
					mediaId: inTrip
				}),
			409,
			'conflict'
		);

		// A photo already sent in a message cannot be added to a trip.
		const sentMedia = await upload(OWNER);
		messages.createMessage(owner, { clientId: makeClientId(), kind: 'picture', mediaId: sentMedia });
		expectApiError(() => trips.addTripImage(owner, trip.id, { mediaId: sentMedia }), 409, 'conflict');

		// A photo in a trip survives orphan cleanup; an unused upload does not.
		const orphan = await upload(OWNER);
		const future = Date.now() + 25 * 60 * 60 * 1000;
		await media.cleanupOrphanMedia(future);
		expect(media.getMediaRow(inTrip)).toBeDefined();
		expect(media.getMediaRow(orphan)).toBeUndefined();
	});

	it('returns 404 for unknown trips and images', async () => {
		expectApiError(() => trips.getTrip(owner, 'trip_missing'), 404, 'not_found');
		expectApiError(() => trips.updateTrip(owner, 'trip_missing', { notes: 'x' }), 404, 'not_found');
		await expectApiErrorAsync(() => trips.deleteTrip(owner, 'trip_missing'), 404, 'not_found');
		const trip = trips.createTrip(owner, { title: 'Missing image', kind: 'duo' });
		await expectApiErrorAsync(() => trips.deleteTripImage(owner, trip.id, 'timg_missing'), 404, 'not_found');
		const freshMedia = await upload(OWNER);
		expectApiError(() => trips.addTripImage(owner, 'trip_missing', { mediaId: freshMedia }), 404, 'not_found');
	});
});

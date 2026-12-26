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

async function tinyPng(): Promise<Buffer> {
	return sharp({
		create: { width: 64, height: 48, channels: 4, background: { r: 107, g: 155, b: 255, alpha: 1 } }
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
			location: { lat: 48.8584, lon: 2.2945, accuracyM: 12, source: 'device' }
		});
		const m2 = await upload(OWNER);
		trips.addTripImage(owner, newer.id, { mediaId: m2 });

		const summary = trips.listTrips(owner).find((trip) => trip.id === newer.id)!;
		expect(summary.imageCount).toBe(2);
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

		// Owner adds a photo with EXIF location.
		const m1 = await upload(OWNER);
		const image = trips.addTripImage(owner, trip.id, {
			mediaId: m1,
			location: { lat: 45.764, lon: 4.8357, accuracyM: null, source: 'exif' }
		});
		expect(image).toMatchObject({
			tripId: trip.id,
			addedBy: 'owner',
			location: { lat: 45.764, lon: 4.8357, accuracyM: null, source: 'exif' }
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
		const partnerImage = trips.addTripImage(partner, trip.id, { mediaId: partnerMedia });
		expect(partnerImage).toMatchObject({ addedBy: 'partner', location: null });

		const ownerMedia = await upload(OWNER);
		const ownerImage = trips.addTripImage(owner, trip.id, {
			mediaId: ownerMedia,
			location: { lat: 38.7223, lon: -9.1393, accuracyM: 25, source: 'device' }
		});
		expect(ownerImage).toMatchObject({
			addedBy: 'owner',
			location: { lat: 38.7223, lon: -9.1393, accuracyM: 25, source: 'device' }
		});

		// Story order: oldest first.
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

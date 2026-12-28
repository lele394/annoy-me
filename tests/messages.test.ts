import fs from 'node:fs';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/lib/server/config.ts';
import { db } from '../src/lib/server/db/index.ts';
import { ApiError } from '../src/lib/server/http.ts';
import { MessageKindSchema } from '../src/lib/shared/schemas.ts';
import { authFor, makeClientId, seedPair } from './helpers.ts';

let messages: typeof import('../src/lib/server/services/messages.ts');
let media: typeof import('../src/lib/server/services/media.ts');
let push: typeof import('../src/lib/server/services/push.ts');

beforeAll(async () => {
	seedPair('Alex', 'Sam');
	messages = await import('../src/lib/server/services/messages.ts');
	media = await import('../src/lib/server/services/media.ts');
	push = await import('../src/lib/server/services/push.ts');
});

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

let pngSeed = 0;
/** A fresh, unique PNG per call (upload dedup skips identical pictures). */
async function tinyPng(): Promise<Buffer> {
	pngSeed += 1;
	return sharp({
		create: {
			width: 64,
			height: 48,
			channels: 4,
			background: { r: (pngSeed * 53 + 11) % 256, g: (pngSeed * 97 + 40) % 256, b: (pngSeed * 31 + 90) % 256, alpha: 1 }
		}
	})
		.png()
		.toBuffer();
}

describe('creating messages', () => {
	it('stores a silent note trimmed, with preview forced off', () => {
		const partner = authFor('partner');
		const result = messages.createMessage(partner, {
			clientId: makeClientId(),
			kind: 'silent',
			body: '  just saying hi  ',
			preview: true
		});
		expect(result.replayed).toBe(false);
		expect(result.message).toMatchObject({
			sender: 'partner',
			kind: 'silent',
			body: 'just saying hi',
			preview: false,
			media: null,
			readAt: null
		});
	});

	it('is idempotent for a replayed clientId from the same sender', () => {
		const partner = authFor('partner');
		const clientId = makeClientId();
		const first = messages.createMessage(partner, {
			clientId,
			kind: 'notify',
			body: 'ping',
			preview: true
		});
		const second = messages.createMessage(partner, { clientId, kind: 'notify', body: 'different' });
		expect(second.replayed).toBe(true);
		expect(second.message.seq).toBe(first.message.seq);
		expect(second.message.body).toBe('ping');
		const count = db().prepare('SELECT COUNT(*) AS n FROM messages WHERE client_id = ?').get(clientId) as {
			n: number;
		};
		expect(count.n).toBe(1);
	});

	it('rejects a clientId reused by the other sender', () => {
		const partner = authFor('partner');
		const owner = authFor('owner');
		const clientId = makeClientId();
		messages.createMessage(partner, { clientId, kind: 'silent', body: 'mine' });
		expectApiError(
			() => messages.createMessage(owner, { clientId, kind: 'silent', body: 'yours' }),
			409,
			'conflict'
		);
	});

	it('validates text messages', () => {
		const partner = authFor('partner');
		expectApiError(
			() => messages.createMessage(partner, { clientId: makeClientId(), kind: 'notify', body: '   ' }),
			400,
			'validation_error'
		);
		expectApiError(
			() =>
				messages.createMessage(partner, {
					clientId: makeClientId(),
					kind: 'notify',
					body: 'x'.repeat(2001)
				}),
			400,
			'validation_error'
		);
		expectApiError(
			() =>
				messages.createMessage(partner, {
					clientId: makeClientId(),
					kind: 'silent',
					body: 'hi',
					mediaId: 'med_aaaaaaaaaaaaaaaaaaaaaa'
				}),
			400,
			'validation_error'
		);
	});

	it('accepts drawing messages through the same media pipeline as pictures', async () => {
		const partner = authFor('partner');
		// A drawing requires a mediaId…
		expectApiError(
			() => messages.createMessage(partner, { clientId: makeClientId(), kind: 'drawing' }),
			400,
			'validation_error'
		);
		// …and an unknown one is rejected with the drawing-specific wording.
		try {
			messages.createMessage(partner, {
				clientId: makeClientId(),
				kind: 'drawing',
				mediaId: 'med_aaaaaaaaaaaaaaaaaaaaaa'
			});
			throw new Error('expected ApiError');
		} catch (err) {
			expect(err).toBeInstanceOf(ApiError);
			expect((err as ApiError).message).toContain('drawing');
		}
		const uploaded = await media.createMediaFromUpload(await tinyPng(), partner.user.id);
		const created = messages.createMessage(partner, {
			clientId: makeClientId(),
			kind: 'drawing',
			mediaId: uploaded.id,
			body: 'my masterpiece',
			preview: true
		});
		expect(created.message.kind).toBe('drawing');
		expect(created.message.media?.id).toBe(uploaded.id);
		expect(created.message.body).toBe('my masterpiece');
		expect(created.message.preview).toBe(true);
	});

	it('requires a valid mediaId for pictures and attaches it only once', async () => {
		const partner = authFor('partner');
		const uploaded = await media.createMediaFromUpload(await tinyPng(), partner.user.id);
		const created = messages.createMessage(partner, {
			clientId: makeClientId(),
			kind: 'picture',
			mediaId: uploaded.id,
			body: '  cute  ',
			preview: false
		});
		expect(created.message.media?.id).toBe(uploaded.id);
		expect(created.message.body).toBe('cute');
		expect(created.message.preview).toBe(false);

		expectApiError(
			() =>
				messages.createMessage(partner, {
					clientId: makeClientId(),
					kind: 'picture',
					mediaId: uploaded.id
				}),
			409,
			'conflict'
		);
		expectApiError(
			() =>
				messages.createMessage(partner, {
					clientId: makeClientId(),
					kind: 'picture',
					mediaId: 'med_missingmissingmissing'
				}),
			400,
			'validation_error'
		);
	});

	it('enqueues no push jobs when no owner subscriptions exist', () => {
		const jobs = db().prepare('SELECT COUNT(*) AS n FROM push_jobs').get() as { n: number };
		expect(jobs.n).toBe(0);
	});
});

describe('the shared thread: listing and read state', () => {
	it('shows every message to both people and paginates with after/before/limit', () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const made: number[] = [];
		for (let i = 0; i < 3; i += 1) {
			made.push(
				messages.createMessage(partner, {
					clientId: makeClientId(),
					kind: 'silent',
					body: `bulk ${i}`
				}).message.seq
			);
		}
		// Messages from the owner are part of the same thread (reciprocal).
		const ownerMessage = messages.createMessage(owner, {
			clientId: makeClientId(),
			kind: 'notify',
			body: 'owner reply'
		}).message;
		expect(ownerMessage.sender).toBe('owner');

		const ownerPage = messages.listMessages(owner, { limit: 2 });
		expect(ownerPage.messages.map((m) => m.seq)).toEqual([ownerMessage.seq - 1, ownerMessage.seq]);
		expect(ownerPage.hasMore).toBe(true);
		expect(ownerPage.latestSeq).toBe(ownerMessage.seq);

		const older = messages.listMessages(owner, { before: ownerMessage.seq - 1, limit: 10 });
		expect(older.messages.every((m) => m.seq < ownerMessage.seq - 1)).toBe(true);

		const after = messages.listMessages(owner, { after: made[0], limit: 100 });
		expect(after.messages.map((m) => m.seq)).toContain(ownerMessage.seq);
		expect(after.messages.every((m) => m.seq > made[0])).toBe(true);
		expect(after.messages.every((m) => m.seq <= ownerMessage.seq)).toBe(true);

		// The partner sees exactly the same thread, including the owner's message.
		const partnerPage = messages.listMessages(partner, { limit: 100 });
		expect(partnerPage.messages.some((m) => m.seq === ownerMessage.seq)).toBe(true);
		expect(partnerPage.messages.some((m) => m.sender === 'owner')).toBe(true);
		expect(partnerPage.latestSeq).toBe(ownerMessage.seq);
		// The owner's reply is unread for the partner; the owner has unread partner messages too.
		expect(partnerPage.unreadCount).toBeGreaterThan(0);
		expect(ownerPage.unreadCount).toBeGreaterThan(0);

		expect(messages.getMessageFor(partner, ownerMessage.seq)?.body).toBe('owner reply');
		expect(messages.getMessageFor(owner, ownerMessage.seq)?.body).toBe('owner reply');
		expectApiError(() => messages.listMessages(owner, { after: 1, before: 5, limit: 10 }), 400);
	});

	it('marks the other person’s messages read up to upTo for both roles', () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const a = messages.createMessage(partner, { clientId: makeClientId(), kind: 'silent', body: 'a' }).message;
		const b = messages.createMessage(partner, { clientId: makeClientId(), kind: 'silent', body: 'b' }).message;
		const ownerBefore = messages.getUnreadCount('usr_owner');
		expect(ownerBefore).toBeGreaterThanOrEqual(2);

		// Read state is a high-water mark: marking up to `a` marks every older partner message too.
		const afterFirst = messages.markRead(owner, a.seq);
		expect(afterFirst.unreadCount).toBe(1); // only `b` is newer than the cursor
		expect(afterFirst.unreadCount).toBeLessThan(ownerBefore);
		expect(messages.getMessageFor(partner, a.seq)?.readAt).not.toBeNull();
		expect(messages.getMessageFor(partner, b.seq)?.readAt).toBeNull();

		// Passing an older cursor again never un-reads newer messages.
		expect(messages.markRead(owner, a.seq).unreadCount).toBe(1);
		expect(messages.getMessageFor(partner, b.seq)?.readAt).toBeNull();

		expect(messages.markRead(owner, b.seq).unreadCount).toBe(0);
		expect(messages.getMessageFor(partner, b.seq)?.readAt).not.toBeNull();

		// The other direction: the partner reads the owner's reply.
		const reply = messages.createMessage(owner, { clientId: makeClientId(), kind: 'notify', body: 'reply' }).message;
		expect(messages.getUnreadCount('usr_partner')).toBeGreaterThan(0);
		const partnerResult = messages.markRead(partner, reply.seq);
		expect(partnerResult.unreadCount).toBe(0);
		expect(messages.getMessageFor(owner, reply.seq)?.readAt).not.toBeNull();

		// Marking your own message read is a no-op (the sender is not the recipient).
		const own = messages.createMessage(partner, { clientId: makeClientId(), kind: 'silent', body: 'own' }).message;
		expect(messages.markRead(partner, own.seq).unreadCount).toBe(0);
		expect(messages.getMessageFor(partner, own.seq)?.readAt).toBeNull();
	});
});

describe('photo locations and history', () => {
	it('stores an optional location on picture messages only', async () => {
		const partner = authFor('partner');
		const owner = authFor('owner');
		const uploaded = await media.createMediaFromUpload(await tinyPng(), partner.user.id);
		const photo = messages.createMessage(partner, {
			clientId: makeClientId(),
			kind: 'picture',
			mediaId: uploaded.id,
			body: 'with location',
			location: { lat: 48.8566, lon: 2.3522, accuracyM: null, source: 'exif' }
		}).message;
		expect(photo.location).toEqual({ lat: 48.8566, lon: 2.3522, accuracyM: null, source: 'exif' });

		const uploaded2 = await media.createMediaFromUpload(await tinyPng(), owner.user.id);
		const devicePhoto = messages.createMessage(owner, {
			clientId: makeClientId(),
			kind: 'picture',
			mediaId: uploaded2.id,
			location: { lat: 51.5, lon: -0.12, accuracyM: 14.5, source: 'device' }
		}).message;
		expect(devicePhoto.location).toEqual({ lat: 51.5, lon: -0.12, accuracyM: 14.5, source: 'device' });
		expect(devicePhoto.sender).toBe('owner');

		// Location is rejected for every other kind.
		expectApiError(
			() =>
				messages.createMessage(partner, {
					clientId: makeClientId(),
					kind: 'notify',
					body: 'hi',
					location: { lat: 1, lon: 1, source: 'device' }
				}),
			400,
			'validation_error'
		);
		expectApiError(
			() =>
				messages.createMessage(partner, {
					clientId: makeClientId(),
					kind: 'silent',
					body: 'hi',
					location: { lat: 1, lon: 1, source: 'exif' }
				}),
			400,
			'validation_error'
		);

		// A picture without a location simply has location: null.
		const uploaded3 = await media.createMediaFromUpload(await tinyPng(), partner.user.id);
		const plain = messages.createMessage(partner, { clientId: makeClientId(), kind: 'picture', mediaId: uploaded3.id }).message;
		expect(plain.location).toBeNull();
	});

	it('lists every picture and drawing from both people newest first, with location, without notes/notifications', async () => {
		const partner = authFor('partner');
		const owner = authFor('owner');
		await messages.createMessage(partner, { clientId: makeClientId(), kind: 'silent', body: 'not a picture' });
		await messages.createMessage(owner, { clientId: makeClientId(), kind: 'notify', body: 'not a picture either' });

		// A drawing belongs on the timeline like a picture — it never has a location.
		const drawingUpload = await media.createMediaFromUpload(await tinyPng(), partner.user.id);
		const drawing = messages.createMessage(partner, {
			clientId: makeClientId(),
			kind: 'drawing',
			mediaId: drawingUpload.id,
			body: 'a little doodle'
		}).message;

		const history = messages.listPhotoHistory({ limit: 100 });
		expect(history.photos.length).toBeGreaterThanOrEqual(4);
		expect(history.photos.every((p) => p.kind === 'picture' || p.kind === 'drawing')).toBe(true);
		expect(history.photos.every((p) => p.media !== null)).toBe(true);
		// newest first
		const seqs = history.photos.map((p) => p.seq);
		expect([...seqs].sort((a, b) => b - a)).toEqual(seqs);
		// both senders appear
		expect(new Set(history.photos.map((p) => p.sender))).toEqual(new Set(['owner', 'partner']));
		// the drawing is in the timeline list, with its media + caption and no location
		expect(history.photos.find((p) => p.seq === drawing.seq)).toMatchObject({
			kind: 'drawing',
			body: 'a little doodle',
			sender: 'partner',
			location: null
		});
		// the located pictures carry their coordinates and source
		expect(history.photos.some((p) => p.location?.lat === 48.8566 && p.location.source === 'exif')).toBe(true);
		expect(history.photos.some((p) => p.location?.lat === 51.5 && p.location.source === 'device')).toBe(true);
		expect(history.photos.some((p) => p.location === null)).toBe(true);

		// paging with before
		const first = messages.listPhotoHistory({ limit: 2 });
		expect(first.hasMore).toBe(true);
		const oldestOnFirstPage = first.photos[first.photos.length - 1].seq;
		const second = messages.listPhotoHistory({ before: oldestOnFirstPage, limit: 100 });
		expect(second.photos.every((p) => p.seq < oldestOnFirstPage)).toBe(true);
		expect(second.hasMore).toBe(false);
	});
});

describe('per-person likes on pictures and drawings', () => {
	it('tracks each person’s like separately, exposes both, filters by likedBy me/other/both, and refuses notes/notifications', async () => {
		const partner = authFor('partner');
		const owner = authFor('owner');
		const up1 = await media.createMediaFromUpload(await tinyPng(), partner.user.id);
		const pic = messages.createMessage(partner, { clientId: makeClientId(), kind: 'picture', mediaId: up1.id }).message;
		const up2 = await media.createMediaFromUpload(await tinyPng(), owner.user.id);
		const doodle = messages.createMessage(owner, { clientId: makeClientId(), kind: 'drawing', mediaId: up2.id }).message;
		expect(pic.favorite).toBe(false);
		expect(pic.likes).toEqual({ owner: false, partner: false });
		expect(doodle.favorite).toBe(false);
		expect(doodle.likes).toEqual({ owner: false, partner: false });

		// Owner likes the partner's picture: only the owner's like is set — the partner sees it but
		// has not liked it themselves (favorite = caller's own like).
		const ownerLikesPic = messages.setMessageFavorite(owner, pic.seq, true);
		expect(ownerLikesPic.favorite).toBe(true);
		expect(ownerLikesPic.likes).toEqual({ owner: true, partner: false });
		const asPartnerBefore = messages.getMessageFor(partner, pic.seq)!;
		expect(asPartnerBefore.favorite).toBe(false);
		expect(asPartnerBefore.likes).toEqual({ owner: true, partner: false });
		const stampsAfterOwner = db()
			.prepare('SELECT owner_favorited_at, partner_favorited_at, favorited_at FROM messages WHERE seq = ?')
			.get(pic.seq) as { owner_favorited_at: number | null; partner_favorited_at: number | null; favorited_at: number | null };
		expect(stampsAfterOwner.owner_favorited_at).toBeGreaterThan(0);
		expect(stampsAfterOwner.partner_favorited_at).toBeNull();
		expect(stampsAfterOwner.favorited_at).toBeNull(); // legacy shared column no longer written

		// Re-liking is idempotent per person and keeps the first like time.
		await new Promise((resolve) => setTimeout(resolve, 6));
		messages.setMessageFavorite(owner, pic.seq, true);
		const ownerStampAgain = (
			db().prepare('SELECT owner_favorited_at FROM messages WHERE seq = ?').get(pic.seq) as { owner_favorited_at: number | null }
		).owner_favorited_at;
		expect(ownerStampAgain).toBe(stampsAfterOwner.owner_favorited_at);

		// Partner likes the same picture → now liked by both; `favorite` is true for each caller.
		const partnerLikesPic = messages.setMessageFavorite(partner, pic.seq, true);
		expect(partnerLikesPic.favorite).toBe(true);
		expect(partnerLikesPic.likes).toEqual({ owner: true, partner: true });
		expect(messages.getMessageFor(owner, pic.seq)).toMatchObject({
			favorite: true,
			likes: { owner: true, partner: true }
		});
		const stampsBoth = db()
			.prepare('SELECT owner_favorited_at, partner_favorited_at FROM messages WHERE seq = ?')
			.get(pic.seq) as { owner_favorited_at: number | null; partner_favorited_at: number | null };
		expect(stampsBoth.owner_favorited_at).toBe(stampsAfterOwner.owner_favorited_at);
		expect(stampsBoth.partner_favorited_at).toBeGreaterThan(0);

		// Partner also likes the owner's doodle (liked by partner only).
		const partnerLikesDoodle = messages.setMessageFavorite(partner, doodle.seq, true);
		expect(partnerLikesDoodle.favorite).toBe(true);
		expect(partnerLikesDoodle.likes).toEqual({ owner: false, partner: true });
		const asOwnerDoodle = messages.getMessageFor(owner, doodle.seq)!;
		expect(asOwnerDoodle.favorite).toBe(false);
		expect(asOwnerDoodle.likes).toEqual({ owner: false, partner: true });

		// --- filters relative to the viewer ---
		// Owner: "Liked by you" → only the pic; "Liked by partner" → pic + doodle; both → pic.
		const ownerMe = messages.listPhotoHistory({ limit: 100, viewerRole: 'owner', likedBy: 'me' });
		expect(ownerMe.photos.map((p) => p.seq)).toEqual([pic.seq]);
		expect(ownerMe.photos[0]).toMatchObject({ favorite: true, likes: { owner: true, partner: true } });
		const ownerOther = messages.listPhotoHistory({ limit: 100, viewerRole: 'owner', likedBy: 'other' });
		expect(ownerOther.photos.map((p) => p.seq)).toEqual([doodle.seq, pic.seq].sort((a, b) => b - a));
		expect(ownerOther.photos.find((p) => p.seq === doodle.seq)).toMatchObject({
			favorite: false,
			likes: { owner: false, partner: true }
		});
		const ownerBoth = messages.listPhotoHistory({ limit: 100, viewerRole: 'owner', likedBy: 'both' });
		expect(ownerBoth.photos.map((p) => p.seq)).toEqual([pic.seq]);

		// Partner: "me" → pic + doodle; "other" (owner) → pic; both → pic.
		const partnerMe = messages.listPhotoHistory({ limit: 100, viewerRole: 'partner', likedBy: 'me' });
		expect(partnerMe.photos.map((p) => p.seq)).toEqual([doodle.seq, pic.seq].sort((a, b) => b - a));
		expect(partnerMe.photos.every((p) => p.favorite)).toBe(true);
		const partnerOther = messages.listPhotoHistory({ limit: 100, viewerRole: 'partner', likedBy: 'other' });
		expect(partnerOther.photos.map((p) => p.seq)).toEqual([pic.seq]);
		expect(partnerOther.photos[0]).toMatchObject({
			favorite: true, // partner's own like (both liked)
			likes: { owner: true, partner: true }
		});
		expect(messages.listPhotoHistory({ limit: 100, viewerRole: 'partner', likedBy: 'both' }).photos.map((p) => p.seq)).toEqual([
			pic.seq
		]);

		// Legacy favoritesOnly alias = likedBy "me" (the old Favorites filter is now "Liked by you").
		const legacy = messages.listPhotoHistory({ limit: 100, viewerRole: 'owner', favoritesOnly: true });
		expect(legacy.photos.map((p) => p.seq)).toEqual([pic.seq]);

		// Paging works inside a like filter (partner's "Liked by you" has 2 items, newest first).
		const firstPage = messages.listPhotoHistory({ limit: 1, viewerRole: 'partner', likedBy: 'me' });
		expect(firstPage.photos).toHaveLength(1);
		expect(firstPage.hasMore).toBe(true);
		expect(firstPage.photos[0].seq).toBe(Math.max(doodle.seq, pic.seq));
		const nextPage = messages.listPhotoHistory({
			before: firstPage.photos[0].seq,
			limit: 100,
			viewerRole: 'partner',
			likedBy: 'me'
		});
		expect(nextPage.photos.map((p) => p.seq)).toEqual([Math.min(doodle.seq, pic.seq)]);
		expect(nextPage.hasMore).toBe(false);

		// The unfiltered history carries both likes + caller-specific favorite; thread listing too.
		const allOwner = messages.listPhotoHistory({ limit: 100, viewerRole: 'owner' });
		expect(allOwner.photos.find((p) => p.seq === pic.seq)).toMatchObject({
			favorite: true,
			likes: { owner: true, partner: true }
		});
		expect(allOwner.photos.find((p) => p.seq === doodle.seq)).toMatchObject({
			favorite: false,
			likes: { owner: false, partner: true }
		});
		const threadOwner = messages.listMessages(owner, { limit: 50 });
		expect(threadOwner.messages.find((m) => m.seq === doodle.seq)).toMatchObject({
			favorite: false,
			likes: { owner: false, partner: true }
		});
		const threadPartner = messages.listMessages(partner, { limit: 50 });
		expect(threadPartner.messages.find((m) => m.seq === doodle.seq)).toMatchObject({
			favorite: true,
			likes: { owner: false, partner: true }
		});

		// Owner unlikes the pic: partner's like stays, owner's own like is gone.
		const unliked = messages.setMessageFavorite(owner, pic.seq, false);
		expect(unliked.favorite).toBe(false);
		expect(unliked.likes).toEqual({ owner: false, partner: true });
		expect(messages.getMessageFor(partner, pic.seq)).toMatchObject({
			favorite: true,
			likes: { owner: false, partner: true }
		});
		expect(messages.listPhotoHistory({ limit: 100, viewerRole: 'owner', likedBy: 'me' }).photos).toEqual([]);
		expect(messages.listPhotoHistory({ limit: 100, viewerRole: 'owner', likedBy: 'other' }).photos.map((p) => p.seq)).toEqual([
			doodle.seq,
			pic.seq
		].sort((a, b) => b - a));
		expect(messages.listPhotoHistory({ limit: 100, viewerRole: 'owner', likedBy: 'both' }).photos).toEqual([]);
		expect(messages.listPhotoHistory({ limit: 100, viewerRole: 'partner', likedBy: 'both' }).photos).toEqual([]);
		// Partner unlikes the pic → no one likes it any more.
		expect(messages.setMessageFavorite(partner, pic.seq, false).likes).toEqual({ owner: false, partner: false });

		// Quiet notes & notifications cannot be liked; unknown seq → 404.
		const note = messages.createMessage(partner, { clientId: makeClientId(), kind: 'silent', body: 'nope' }).message;
		expectApiError(() => messages.setMessageFavorite(owner, note.seq, true), 400, 'validation_error');
		expectApiError(() => messages.setMessageFavorite(owner, 999_999, true), 404, 'not_found');
	});
});

describe('deleting messages', () => {
	it('lets either person delete any message in the shared thread (same experience for both)', async () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const own = messages.createMessage(partner, { clientId: makeClientId(), kind: 'silent', body: 'mine' }).message;
		const reply = messages.createMessage(owner, { clientId: makeClientId(), kind: 'notify', body: 'theirs' }).message;

		// The partner can delete the owner's message…
		await messages.deleteMessage(partner, reply.seq);
		expect(messages.getMessageFor(owner, reply.seq)).toBeNull();
		// …and the owner can delete the partner's message.
		await messages.deleteMessage(owner, own.seq);
		expect(messages.getMessageFor(partner, own.seq)).toBeNull();
		// Deleting a message that is already gone is a 404 for either person.
		await expect(messages.deleteMessage(owner, own.seq)).rejects.toMatchObject({ status: 404 });
		await expect(messages.deleteMessage(partner, reply.seq)).rejects.toMatchObject({ status: 404 });
	});

	it('deletes media files when the last message referencing them is deleted', async () => {
		const partner = authFor('partner');
		const uploaded = await media.createMediaFromUpload(await tinyPng(), partner.user.id);
		const message = messages.createMessage(partner, {
			clientId: makeClientId(),
			kind: 'picture',
			mediaId: uploaded.id,
			body: 'bye'
		}).message;
		const row = media.getMediaRow(uploaded.id)!;
		const fullPath = media.mediaFilePath(row, 'full');
		const thumbPath = media.mediaFilePath(row, 'thumb');
		expect(fs.existsSync(fullPath)).toBe(true);
		expect(fs.existsSync(thumbPath)).toBe(true);

		// Not orphaned while referenced.
		expect(await media.cleanupOrphanMedia(Date.now() + 48 * 60 * 60 * 1000)).toBe(0);

		await messages.deleteMessage(partner, message.seq);
		expect(fs.existsSync(fullPath)).toBe(false);
		expect(fs.existsSync(thumbPath)).toBe(false);
		expect(media.getMediaRow(uploaded.id)).toBeUndefined();
	});
});

describe('push job enqueueing (push disabled in tests)', () => {
	it('does not enqueue jobs while PUSH_ENABLED resolves to false', async () => {
		// With no VAPID keys in the test env, push is disabled and no jobs are created.
		const row = db().prepare('SELECT COUNT(*) AS n FROM push_jobs').get() as { n: number };
		expect(row.n).toBe(0);
		expect(typeof push.processPushJobs).toBe('function');
		expect(await push.processPushJobs()).toBe(0);
	});
});

describe('interaction retention (last N interactions, images saved forever)', () => {
	it('keeps only the newest N text interactions and never prunes pictures or drawings', async () => {
		expect(config.messageRetentionCount).toBe(200);

		const partner = authFor('partner');
		// Two fresh images at the start of this scenario: a picture and a drawing (both are images).
		const picMedia = await media.createMediaFromUpload(await tinyPng(), partner.user.id);
		const picture = messages.createMessage(partner, {
			clientId: makeClientId(),
			kind: 'picture',
			mediaId: picMedia.id,
			body: 'keep me'
		}).message;
		const drawMedia = await media.createMediaFromUpload(await tinyPng(), partner.user.id);
		const drawing = messages.createMessage(partner, {
			clientId: makeClientId(),
			kind: 'drawing',
			mediaId: drawMedia.id,
			body: 'doodle'
		}).message;

		const imagesBefore = db()
			.prepare("SELECT seq FROM messages WHERE kind IN ('picture', 'drawing') ORDER BY seq")
			.all() as Array<{ seq: number }>;

		// Five text interactions, then cap the text log at 3 via the shared prune function.
		const seqs: number[] = [];
		for (let i = 0; i < 5; i += 1) {
			seqs.push(
				messages.createMessage(partner, {
					clientId: makeClientId(),
					kind: i % 2 === 0 ? 'silent' : 'notify',
					body: `note ${i}`
				}).message.seq
			);
		}
		const deleted = messages.pruneOldInteractions(db(), 3);
		expect(deleted).toBeGreaterThan(0);

		const remainingText = (
			db()
				.prepare("SELECT seq FROM messages WHERE kind IN ('silent', 'notify') ORDER BY seq DESC")
				.all() as Array<{ seq: number }>
		).map((row) => row.seq);
		expect(remainingText).toHaveLength(3);
		expect(remainingText).toEqual(seqs.slice(-3).reverse());
		expect(messages.getMessageFor(partner, seqs[0])).toBeNull();
		expect(messages.getMessageFor(partner, seqs[1])).toBeNull();

		// Images (pictures + drawings) are untouched, whether old or new.
		const imagesAfter = db()
			.prepare("SELECT seq FROM messages WHERE kind IN ('picture', 'drawing') ORDER BY seq")
			.all() as Array<{ seq: number }>;
		expect(imagesAfter).toEqual(imagesBefore);
		expect(messages.getMessageFor(partner, picture.seq)).not.toBeNull();
		expect(messages.getMessageFor(partner, drawing.seq)).not.toBeNull();
		const picRow = media.getMediaRow(picMedia.id)!;
		expect(fs.existsSync(media.mediaFilePath(picRow, 'full'))).toBe(true);

		// 0 disables pruning entirely.
		expect(messages.pruneOldInteractions(db(), 0)).toBe(0);
	});

	it('prunes automatically when a new interaction is stored, using the configured limit', () => {
		const cfg = config;
		const previous = cfg.messageRetentionCount;
		try {
			cfg.messageRetentionCount = 4;
			const owner = authFor('owner');
			const created: number[] = [];
			for (let i = 0; i < 6; i += 1) {
				created.push(
					messages.createMessage(owner, {
						clientId: makeClientId(),
						kind: 'notify',
						body: `auto ${i}`
					}).message.seq
				);
			}
			const remainingText = (
				db()
					.prepare("SELECT seq FROM messages WHERE kind IN ('silent', 'notify') ORDER BY seq DESC")
					.all() as Array<{ seq: number }>
			).map((row) => row.seq);
			expect(remainingText).toEqual(created.slice(-4).reverse());
			// Images from before are still there.
			const imageCount = db()
				.prepare("SELECT COUNT(*) AS n FROM messages WHERE kind IN ('picture', 'drawing')")
				.get() as { n: number };
			expect(imageCount.n).toBeGreaterThan(0);
		} finally {
			cfg.messageRetentionCount = previous;
		}
	});
});

describe('video picture messages', () => {
	function fakeMp4(extra = 64): Buffer {
		const header = Buffer.alloc(24);
		header.writeUInt32BE(24, 0);
		header.write('ftyp', 4, 'latin1');
		header.write('isom', 8, 'latin1');
		header.write('isommp41', 16, 'latin1');
		return Buffer.concat([header, Buffer.alloc(extra, 7)]);
	}

	it('sends a video as a picture message: shared thread, History, likes and push, with no location', async () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const video = await media.createVideoMediaFromUpload(fakeMp4(256), await tinyPng(), partner.user.id);
		expect(video.mime).toBe('video/mp4');

		const created = messages.createMessage(partner, {
			clientId: makeClientId(),
			kind: 'picture',
			mediaId: video.id,
			body: '  a little clip  ',
			preview: true
		});
		expect(created.replayed).toBe(false);
		expect(created.message).toMatchObject({
			sender: 'partner',
			kind: 'picture',
			body: 'a little clip',
			preview: true,
			media: { id: video.id, mime: 'video/mp4', durationMs: null },
			location: null,
			favorite: false,
			likes: { owner: false, partner: false }
		});
		expect(created.message.media?.fullUrl).toBe(`/api/v1/media/${video.id}`);
		expect(created.message.media?.thumbUrl).toBe(`/api/v1/media/${video.id}?variant=thumb`);

		// The other person sees the same video message in the shared thread and the History timeline.
		expect(messages.listMessages(owner, { limit: 100 }).messages.some((m) => m.seq === created.message.seq && m.media?.mime === 'video/mp4')).toBe(true);
		expect(messages.listPhotoHistory({ limit: 100 }).photos.some((p) => p.seq === created.message.seq && p.media?.mime === 'video/mp4')).toBe(true);

		// Videos can be liked by either person, just like photos.
		const liked = messages.setMessageFavorite(owner, created.message.seq, true);
		expect(liked.likes).toEqual({ owner: true, partner: false });
		expect(liked.favorite).toBe(true);

		// Same media can only be attached once.
		expectApiError(
			() => messages.createMessage(owner, { clientId: makeClientId(), kind: 'picture', mediaId: video.id }),
			409,
			'conflict'
		);

		// Videos never carry a location (photos only).
		const second = await media.createVideoMediaFromUpload(fakeMp4(128), await tinyPng(), partner.user.id);
		expectApiError(
			() =>
				messages.createMessage(partner, {
					clientId: makeClientId(),
					kind: 'picture',
					mediaId: second.id,
					location: { lat: 48.85, lon: 2.35, source: 'device' }
				}),
			400,
			'validation_error'
		);
		// A drawing must be an image, not a video.
		expectApiError(
			() => messages.createMessage(partner, { clientId: makeClientId(), kind: 'drawing', mediaId: second.id }),
			400,
			'validation_error'
		);
	});
});

describe('voice messages', () => {
	function fakeWebm(extra = 0): Buffer {
		return Buffer.concat([
			Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
			Buffer.alloc(16, 1),
			Buffer.from('webm'),
			Buffer.alloc(16 + extra, 2)
		]);
	}

	it('attaches an audio recording as a voice message in the History timeline, likeable by either person like pictures', async () => {
		const partner = authFor('partner');
		const owner = authFor('owner');
		const recording = await media.createVoiceMediaFromUpload(fakeWebm(32), 4200, partner.user.id);
		expect(recording.mime).toBe('audio/webm');
		expect(recording.durationMs).toBe(4200);

		// Requires audio media…
		expectApiError(
			() => messages.createMessage(partner, { clientId: makeClientId(), kind: 'voice' }),
			400,
			'validation_error'
		);
		// …and refuses an image uploaded as a voice message.
		const image = await media.createMediaFromUpload(await tinyPng(), partner.user.id);
		expectApiError(
			() => messages.createMessage(partner, { clientId: makeClientId(), kind: 'voice', mediaId: image.id }),
			400,
			'validation_error'
		);
		// Audio media cannot masquerade as a picture or drawing either.
		for (const kind of ['picture', 'drawing'] as const) {
			expectApiError(
				() => messages.createMessage(partner, { clientId: makeClientId(), kind, mediaId: recording.id }),
				400,
				'validation_error'
			);
		}

		const created = messages.createMessage(partner, {
			clientId: makeClientId(),
			kind: 'voice',
			mediaId: recording.id,
			preview: true
		});
		expect(created.replayed).toBe(false);
		expect(created.message).toMatchObject({
			sender: 'partner',
			kind: 'voice',
			body: null,
			preview: true,
			media: { id: recording.id, mime: 'audio/webm', durationMs: 4200 },
			location: null,
			readAt: null
		});
		expect(created.message.favorite).toBe(false);
		expect(created.message.likes).toEqual({ owner: false, partner: false });

		// The same recording can only be attached once.
		expectApiError(
			() => messages.createMessage(partner, { clientId: makeClientId(), kind: 'voice', mediaId: recording.id }),
			409,
			'conflict'
		);

		// Voice messages are part of the shared thread, History timeline and push, and can be liked
		// by either person just like pictures/videos/drawings (they have no location, so the map
		// ignores them).
		const ownerPage = messages.listMessages(owner, { limit: 100 });
		expect(ownerPage.messages.some((m) => m.seq === created.message.seq && m.kind === 'voice')).toBe(true);
		const history = messages.listPhotoHistory({ limit: 100 });
		const listedVoice = history.photos.find((p) => p.seq === created.message.seq);
		expect(listedVoice).toMatchObject({
			kind: 'voice',
			location: null,
			favorite: false,
			likes: { owner: false, partner: false },
			media: { id: recording.id, mime: 'audio/webm', durationMs: 4200 }
		});
		// Nobody liked it yet → not in any like-filtered list.
		for (const likedBy of ['me', 'other', 'both'] as const) {
			expect(messages.listPhotoHistory({ limit: 100, likedBy }).photos.some((p) => p.seq === created.message.seq)).toBe(false);
		}
		// Owner hearts the partner's voice message: only the owner's like is set; partner still sees favorite=false.
		const ownerLike = messages.setMessageFavorite(owner, created.message.seq, true);
		expect(ownerLike.favorite).toBe(true);
		expect(ownerLike.likes).toEqual({ owner: true, partner: false });
		const asPartner = messages.getMessageFor(partner, created.message.seq)!;
		expect(asPartner.favorite).toBe(false);
		expect(asPartner.likes).toEqual({ owner: true, partner: false });
		const ownerMe = messages.listPhotoHistory({ limit: 100, viewerRole: 'owner', likedBy: 'me' });
		expect(ownerMe.photos.find((p) => p.seq === created.message.seq)).toMatchObject({
			favorite: true,
			likes: { owner: true, partner: false }
		});
		expect(messages.listPhotoHistory({ limit: 100, viewerRole: 'owner', likedBy: 'other' }).photos.some((p) => p.seq === created.message.seq)).toBe(false);
		expect(messages.listPhotoHistory({ limit: 100, viewerRole: 'owner', likedBy: 'both' }).photos.some((p) => p.seq === created.message.seq)).toBe(false);
		// Partner hearts it too → liked by both, and the both-filter includes the voice message.
		const partnerLike = messages.setMessageFavorite(partner, created.message.seq, true);
		expect(partnerLike.favorite).toBe(true);
		expect(partnerLike.likes).toEqual({ owner: true, partner: true });
		const both = messages.listPhotoHistory({ limit: 100, viewerRole: 'partner', likedBy: 'both' });
		expect(both.photos.find((p) => p.seq === created.message.seq)).toMatchObject({
			favorite: true,
			likes: { owner: true, partner: true }
		});
		// Owner unhearts it: partner's like stays, owner's is gone, each viewer sees their own favorite flag.
		const ownerUnlike = messages.setMessageFavorite(owner, created.message.seq, false);
		expect(ownerUnlike.favorite).toBe(false);
		expect(ownerUnlike.likes).toEqual({ owner: false, partner: true });
		expect(messages.getMessageFor(partner, created.message.seq)?.favorite).toBe(true);
		expect(messages.listPhotoHistory({ limit: 100, viewerRole: 'owner', likedBy: 'me' }).photos.some((p) => p.seq === created.message.seq)).toBe(false);
		expect(messages.listPhotoHistory({ limit: 100, viewerRole: 'owner', likedBy: 'other' }).photos.some((p) => p.seq === created.message.seq)).toBe(true);
		expect(messages.listPhotoHistory({ limit: 100, viewerRole: 'owner', likedBy: 'both' }).photos.some((p) => p.seq === created.message.seq)).toBe(false);

		// Location is rejected on voice messages.
		expectApiError(
			() =>
				messages.createMessage(owner, {
					clientId: makeClientId(),
					kind: 'voice',
					mediaId: recording.id,
					location: { lat: 1, lon: 2, source: 'device' }
				}),
			400,
			'validation_error'
		);

		// The schema accepts the new kind.
		expect(MessageKindSchema.safeParse('voice').success).toBe(true);
		expect(MessageKindSchema.safeParse('video').success).toBe(false);
	});

	it('keeps voice messages when old text interactions are pruned', async () => {
		const partner = authFor('partner');
		const recording = await media.createVoiceMediaFromUpload(fakeWebm(48), 2000, partner.user.id);
		const voice = messages.createMessage(partner, {
			clientId: makeClientId(),
			kind: 'voice',
			mediaId: recording.id
		}).message;
		for (let i = 0; i < 3; i += 1) {
			messages.createMessage(partner, { clientId: makeClientId(), kind: 'notify', body: `old ${i}` });
		}
		messages.pruneOldInteractions(db(), 1);
		expect(messages.getMessageFor(partner, voice.seq)?.kind).toBe('voice');
		expect(fs.existsSync(media.mediaFilePath(media.getMediaRow(recording.id)!, 'full'))).toBe(true);
	});
});

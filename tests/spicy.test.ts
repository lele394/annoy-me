import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/lib/server/config.ts';
import { db } from '../src/lib/server/db/index.ts';
import { ApiError } from '../src/lib/server/http.ts';
import { LIMITS } from '../src/lib/shared/constants.ts';
import { SpicyRatingPatchSchema } from '../src/lib/shared/schemas.ts';
import { authFor, makeDevice, seedPair } from './helpers.ts';
import type { AuthContext } from '../src/lib/server/services/auth.ts';

let spicy: typeof import('../src/lib/server/services/spicy.ts');
let owner: AuthContext;
let partner: AuthContext;

beforeAll(async () => {
	seedPair('Alex', 'Sam');
	spicy = await import('../src/lib/server/services/spicy.ts');
	owner = authFor('owner');
	partner = authFor('partner');
});

afterEach(async () => {
	await spicy.resetSpicy();
});

function b64(length: number, seed = 1): string {
	return Buffer.from(fakeCipher(length, seed)).toString('base64');
}

/** Deterministic pseudo-random ciphertext bytes (not necessarily valid AES — the server can't tell). */
function fakeCipher(length: number, seed = 1): Buffer {
	const buffer = Buffer.alloc(length);
	for (let i = 0; i < length; i += 1) buffer[i] = (seed * 53 + i * 29 + (i >> 3)) % 256;
	return buffer;
}

function parts(fullLen = 300, thumbLen = 120, metaLen = 60, seed = 1) {
	return {
		full: fakeCipher(fullLen, seed),
		thumb: fakeCipher(thumbLen, seed + 1),
		meta: fakeCipher(metaLen, seed + 2)
	};
}

function keyInput(overrides: Partial<{ iterations: number; salt: string; wrappedCek: string }> = {}) {
	return {
		kdf: 'PBKDF2-SHA-256' as const,
		iterations: 600_000,
		salt: b64(16, 3),
		wrappedCek: b64(60, 4),
		...overrides
	};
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

function setItemCreatedAt(id: string, createdAt: number): void {
	db().prepare('UPDATE spicy_items SET created_at = ?, updated_at = ? WHERE id = ?').run(createdAt, createdAt, id);
}

function setNoteTimes(id: string, createdAt: number, updatedAt = createdAt): void {
	db().prepare('UPDATE spicy_notes SET created_at = ?, updated_at = ? WHERE id = ?').run(createdAt, updatedAt, id);
}

function fileCount(dir: string): number {
	try {
		return fs.readdirSync(dir).length;
	} catch {
		return 0;
	}
}

describe('spicy key material (public KDF params + wrapped CEK)', () => {
	it('starts unset, lets either person set it, and keeps keyId/createdAt when the password changes', () => {
		expect(spicy.getSpicyKey()).toBeNull();
		const created = spicy.setSpicyKey(owner, keyInput());
		expect(created.keyId).toMatch(/^sk_[A-Za-z0-9_-]+$/);
		expect(created).toMatchObject({
			kdf: 'PBKDF2-SHA-256',
			iterations: 600_000,
			salt: b64(16, 3),
			wrappedCek: b64(60, 4),
			setBy: 'owner'
		});
		expect(Date.parse(created.createdAt)).toBeGreaterThan(0);
		expect(created.updatedAt).toBe(created.createdAt);

		// The other person changes the master password: only the wrap + params change.
		const next = keyInput({ iterations: 700_000, salt: b64(16, 9), wrappedCek: b64(60, 10) });
		const changed = spicy.setSpicyKey(partner, next);
		expect(changed.keyId).toBe(created.keyId);
		expect(changed.createdAt).toBe(created.createdAt);
		expect(changed.setBy).toBe('partner');
		expect(changed.iterations).toBe(700_000);
		expect(changed.salt).toBe(next.salt);
		expect(changed.wrappedCek).toBe(next.wrappedCek);
		expect(Date.parse(changed.updatedAt)).toBeGreaterThanOrEqual(Date.parse(created.updatedAt));
		expect(spicy.getSpicyKey()).toEqual(changed);
	});

	it('validates the key fields', () => {
		expectApiError(() => spicy.setSpicyKey(owner, keyInput({ iterations: 99_999 })), 400, 'validation_error');
		expectApiError(() => spicy.setSpicyKey(owner, keyInput({ iterations: 2_000_001 })), 400, 'validation_error');
		expectApiError(() => spicy.setSpicyKey(owner, keyInput({ iterations: 600_000.5 })), 400, 'validation_error');
		expectApiError(() => spicy.setSpicyKey(owner, keyInput({ salt: b64(8) })), 400, 'validation_error');
		expectApiError(() => spicy.setSpicyKey(owner, keyInput({ salt: 'not base64!' })), 400, 'validation_error');
		expectApiError(() => spicy.setSpicyKey(owner, keyInput({ wrappedCek: b64(20) })), 400, 'validation_error');
		expectApiError(() => spicy.setSpicyKey(owner, keyInput({ salt: b64(65) })), 400, 'validation_error');
		expectApiError(
			() => spicy.setSpicyKey(owner, { ...keyInput(), kdf: 'scrypt' as never }),
			400,
			'validation_error'
		);
		expect(spicy.getSpicyKey()).toBeNull();
	});
});

describe('spicy encrypted pictures', () => {
	it('stores ciphertext bytes untouched, returns only public metadata, and serves all parts to either person', async () => {
		const created = await spicy.createSpicyItem(owner, parts(512, 96, 48, 5));
		expect(created.id).toMatch(/^spi_[A-Za-z0-9_-]+$/);
		expect(created).toMatchObject({
			addedBy: 'owner',
			fullBytes: 512,
			thumbBytes: 96,
			metaBytes: 48,
			storageBytes: 512 + 96 + 48
		});
		expect(Date.parse(created.createdAt)).toBeGreaterThan(0);
		// Public listing contains no content, caption or wrapped key.
		const listed = spicy.listSpicyItems();
		expect(listed.items).toEqual([created]);
		expect(JSON.stringify(listed)).not.toContain('caption');
		expect(JSON.stringify(listed)).not.toContain('wrappedCek');

		// Every part comes back byte-for-byte as stored (no sniffing, re-encoding or resizing).
		for (const [part, expected] of [
			['full', parts(512, 96, 48, 5).full],
			['thumb', parts(512, 96, 48, 5).thumb],
			['meta', parts(512, 96, 48, 5).meta]
		] as const) {
			const read = await spicy.readSpicyItemPart(created.id, part);
			expect(read.item.id).toBe(created.id);
			expect(read.data.equals(expected)).toBe(true);
		}
		// Stored on disk as opaque .bin files under DATA_DIR/spicy, exactly 3 files per item.
		const dirFiles = fs.readdirSync(config.spicyDir).sort();
		expect(dirFiles).toEqual([`${created.id}-full.bin`, `${created.id}-meta.bin`, `${created.id}-thumb.bin`]);
		expect(fs.readFileSync(path.join(config.spicyDir, `${created.id}-full.bin`)).equals(parts(512, 96, 48, 5).full)).toBe(true);
		expect(config.spicyDir.startsWith(config.dataDir)).toBe(true);

		// Unknown / malformed ids → 404.
		await expectApiErrorAsync(() => spicy.readSpicyItemPart('spi_doesnotexist', 'full'), 404, 'not_found');
		await expectApiErrorAsync(() => spicy.readSpicyItemPart('../etc/passwd', 'full'), 404, 'not_found');
		expect(spicy.getSpicyItem('spi_doesnotexist')).toBeNull();
		expect(spicy.getSpicyItem('../../app.db')).toBeNull();
	});

	it('validates ciphertext part sizes', async () => {
		await expectApiErrorAsync(
			() => spicy.createSpicyItem(owner, { full: Buffer.alloc(10), thumb: fakeCipher(64), meta: fakeCipher(64) }),
			400,
			'validation_error'
		);
		await expectApiErrorAsync(
			() => spicy.createSpicyItem(owner, { full: fakeCipher(64), thumb: Buffer.alloc(0), meta: fakeCipher(64) }),
			400,
			'validation_error'
		);
		await expectApiErrorAsync(
			() => spicy.createSpicyItem(owner, { full: fakeCipher(64), thumb: fakeCipher(64), meta: Buffer.alloc(12) }),
			400,
			'validation_error'
		);
		// The server accepts video-sized ciphertext (it cannot tell photos from videos), and rejects
		// anything above the video-sized hard cap.
		await expectApiErrorAsync(
			() =>
				spicy.createSpicyItem(owner, {
					full: fakeCipher(LIMITS.spicyMaxFullPartBytes + 1),
					thumb: fakeCipher(64),
					meta: fakeCipher(64)
				}),
			413,
			'payload_too_large'
		);
		await expectApiErrorAsync(
			() =>
				spicy.createSpicyItem(owner, {
					full: fakeCipher(64),
					thumb: fakeCipher(1024 * 1024 + 1),
					meta: fakeCipher(64)
				}),
			413,
			'payload_too_large'
		);
		await expectApiErrorAsync(
			() =>
				spicy.createSpicyItem(owner, {
					full: fakeCipher(64),
					thumb: fakeCipher(64),
					meta: fakeCipher(16 * 1024 + 1)
				}),
			413,
			'payload_too_large'
		);
		// Nothing was stored by the rejected uploads.
		expect(spicy.listSpicyItems().items).toEqual([]);
		expect(fileCount(config.spicyDir)).toBe(0);

		// A video-sized full part (above the 8 MB photo limit) is accepted and stored as opaque
		// ciphertext, with its whole footprint reported.
		const large = await spicy.createSpicyItem(owner, {
			full: fakeCipher(9 * 1024 * 1024, 7),
			thumb: fakeCipher(64, 8),
			meta: fakeCipher(64, 9)
		});
		expect(large.fullBytes).toBe(9 * 1024 * 1024);
		expect(large.storageBytes).toBe(9 * 1024 * 1024 + 128);
	});

	it('lists newest first with keyset pagination and lets either person delete (files included)', async () => {
		const first = await spicy.createSpicyItem(owner, parts(100, 40, 30, 1));
		const second = await spicy.createSpicyItem(partner, parts(110, 41, 31, 2));
		const third = await spicy.createSpicyItem(owner, parts(120, 42, 32, 3));
		setItemCreatedAt(first.id, 1_000);
		setItemCreatedAt(second.id, 2_000);
		setItemCreatedAt(third.id, 3_000);

		expect(spicy.listSpicyItems().items.map((item) => item.id)).toEqual([third.id, second.id, first.id]);
		expect(spicy.listSpicyItems().items.map((item) => item.addedBy)).toEqual(['owner', 'partner', 'owner']);

		const page1 = spicy.listSpicyItems({ limit: 2 });
		expect(page1.items.map((item) => item.id)).toEqual([third.id, second.id]);
		expect(page1.hasMore).toBe(true);
		expect(page1.nextCursor).toBeTruthy();
		const page2 = spicy.listSpicyItems({ limit: 2, before: page1.nextCursor });
		expect(page2.items.map((item) => item.id)).toEqual([first.id]);
		expect(page2.hasMore).toBe(false);
		expect(page2.nextCursor).toBeNull();
		// Cursor is exclusive — no overlap between pages; bogus cursor → 400.
		expect(spicy.listSpicyItems({ limit: 50, before: page2.nextCursor })).toEqual(spicy.listSpicyItems({ limit: 50 }));
		expectApiError(() => spicy.listSpicyItems({ before: 'garbage' }), 400, 'validation_error');
		expectApiError(() => spicy.listSpicyItems({ before: '1000:spi_bad' }), 400, 'validation_error');
		// Limits are clamped to 1..100.
		expect(spicy.listSpicyItems({ limit: 0 }).items.length).toBeGreaterThan(0);
		expect(spicy.listSpicyItems({ limit: 9999 }).items.length).toBeGreaterThan(0);
		expect(spicy.listSpicyItems({ limit: 1 }).items).toHaveLength(1);

		// The partner deletes the owner's item: row + all 3 files gone.
		expect(fileCount(config.spicyDir)).toBe(9);
		await spicy.deleteSpicyItem(third.id);
		expect(spicy.listSpicyItems().items.map((item) => item.id)).toEqual([second.id, first.id]);
		expect(fileCount(config.spicyDir)).toBe(6);
		await expectApiErrorAsync(() => spicy.readSpicyItemPart(third.id, 'thumb'), 404, 'not_found');
		await expectApiErrorAsync(() => spicy.deleteSpicyItem(third.id), 404, 'not_found');
		await expectApiErrorAsync(() => spicy.deleteSpicyItem('../x'), 404, 'not_found');
	});

	it('likes (flames): per-person toggles, like filters and paging, without touching ciphertext', async () => {
		const first = await spicy.createSpicyItem(owner, parts(100, 40, 30, 1));
		const second = await spicy.createSpicyItem(partner, parts(110, 41, 31, 2));
		const third = await spicy.createSpicyItem(owner, parts(120, 42, 32, 3));
		setItemCreatedAt(first.id, 1_000);
		setItemCreatedAt(second.id, 2_000);
		setItemCreatedAt(third.id, 3_000);

		// Fresh items carry no likes and the caller's own `favorite` is false.
		expect(first.likes).toEqual({ owner: false, partner: false });
		expect(first.favorite).toBe(false);
		expect(spicy.listSpicyItems({ viewerRole: 'partner' }).items.every((item) => !item.favorite)).toBe(true);

		// Each person likes for themselves: owner likes the oldest; partner likes the oldest two.
		const own1 = spicy.setSpicyItemFavorite(owner, first.id, true);
		expect(own1.favorite).toBe(true);
		expect(own1.likes).toEqual({ owner: true, partner: false });
		expect(own1.updatedAt).toBe(new Date(1_000).toISOString()); // liking never bumps updated_at
		expect(spicy.getSpicyItem(second.id)!.likes).toEqual({ owner: false, partner: false });

		const p1 = spicy.setSpicyItemFavorite(partner, first.id, true);
		expect(p1.favorite).toBe(true);
		expect(p1.likes).toEqual({ owner: true, partner: true });
		const p2 = spicy.setSpicyItemFavorite(partner, second.id, true);
		expect(p2.likes).toEqual({ owner: false, partner: true });

		// The same item looks different to each viewer: `favorite` is the caller's own like.
		const asOwner = new Map(spicy.listSpicyItems({ viewerRole: 'owner' }).items.map((item) => [item.id, item]));
		const asPartner = new Map(spicy.listSpicyItems({ viewerRole: 'partner' }).items.map((item) => [item.id, item]));
		expect(asOwner.get(first.id)).toMatchObject({ favorite: true, likes: { owner: true, partner: true } });
		expect(asPartner.get(first.id)).toMatchObject({ favorite: true, likes: { owner: true, partner: true } });
		expect(asOwner.get(second.id)).toMatchObject({ favorite: false, likes: { owner: false, partner: true } });
		expect(asPartner.get(second.id)).toMatchObject({ favorite: true, likes: { owner: false, partner: true } });
		expect(asOwner.get(third.id)).toMatchObject({ favorite: false, likes: { owner: false, partner: false } });

		// Filters: liked by the caller (`me`), by the other person (`other`), or by both (`both`).
		expect(spicy.listSpicyItems({ viewerRole: 'owner', likedBy: 'me' }).items.map((item) => item.id)).toEqual([first.id]);
		expect(spicy.listSpicyItems({ viewerRole: 'owner', likedBy: 'other' }).items.map((item) => item.id)).toEqual([second.id, first.id]);
		expect(spicy.listSpicyItems({ viewerRole: 'owner', likedBy: 'both' }).items.map((item) => item.id)).toEqual([first.id]);
		expect(spicy.listSpicyItems({ viewerRole: 'partner', likedBy: 'me' }).items.map((item) => item.id)).toEqual([second.id, first.id]);
		expect(spicy.listSpicyItems({ viewerRole: 'partner', likedBy: 'other' }).items.map((item) => item.id)).toEqual([first.id]);
		expect(spicy.listSpicyItems({ viewerRole: 'partner', likedBy: 'both' }).items.map((item) => item.id)).toEqual([first.id]);
		// Legacy `favoritesOnly` is an alias for likedBy=me.
		expect(spicy.listSpicyItems({ viewerRole: 'partner', favoritesOnly: true }).items.map((item) => item.id)).toEqual([second.id, first.id]);
		// Cursor paging works with an active filter (no overlap, no skipped liked items).
		const f1 = spicy.listSpicyItems({ viewerRole: 'owner', likedBy: 'other', limit: 1 });
		expect(f1.items.map((item) => item.id)).toEqual([second.id]);
		expect(f1.hasMore).toBe(true);
		const f2 = spicy.listSpicyItems({ viewerRole: 'owner', likedBy: 'other', limit: 1, before: f1.nextCursor });
		expect(f2.items.map((item) => item.id)).toEqual([first.id]);
		expect(f2.hasMore).toBe(false);
		expect(f2.nextCursor).toBeNull();

		// Re-liking keeps that person's first like timestamp; unliking only clears that person's like.
		const likeTime = (id: string, column: 'owner_favorited_at' | 'partner_favorited_at') =>
			(db().prepare(`SELECT ${column} AS t FROM spicy_items WHERE id = ?`).get(id) as { t: number | null }).t;
		const ownerUntil = likeTime(first.id, 'owner_favorited_at');
		expect(ownerUntil).toBeTypeOf('number');
		spicy.setSpicyItemFavorite(owner, first.id, true);
		expect(likeTime(first.id, 'owner_favorited_at')).toBe(ownerUntil);
		const off = spicy.setSpicyItemFavorite(owner, first.id, false);
		expect(off.favorite).toBe(false);
		expect(off.likes).toEqual({ owner: false, partner: true });
		expect(likeTime(first.id, 'owner_favorited_at')).toBeNull();
		expect(likeTime(first.id, 'partner_favorited_at')).toBeTypeOf('number');
		expect(spicy.listSpicyItems({ viewerRole: 'owner', likedBy: 'both' }).items).toEqual([]);
		expect(spicy.listSpicyItems({ viewerRole: 'owner', likedBy: 'me' }).items).toEqual([]);
		expect(spicy.listSpicyItems({ viewerRole: 'owner', likedBy: 'other' }).items.map((item) => item.id)).toEqual([second.id, first.id]);

		// Unknown / malformed ids → 404; liking never touches the ciphertext files.
		expectApiError(() => spicy.setSpicyItemFavorite(owner, 'spi_doesnotexist', true), 404, 'not_found');
		expectApiError(() => spicy.setSpicyItemFavorite(owner, '../x', true), 404, 'not_found');
		expect(fileCount(config.spicyDir)).toBe(9);
		expect(fs.readFileSync(path.join(config.spicyDir, `${first.id}-full.bin`)).equals(parts(100, 40, 30, 1).full)).toBe(true);

		// Deleting a liked picture removes it (and its likes) with the row + files.
		await spicy.deleteSpicyItem(first.id);
		expect(spicy.listSpicyItems({ viewerRole: 'owner', likedBy: 'other' }).items.map((item) => item.id)).toEqual([second.id]);
	});

	it('ratings: only the other person can grade a picture (0–5); the uploader gets 403', async () => {
		const byOwner = await spicy.createSpicyItem(owner, parts(100, 40, 30, 1));
		const byPartner = await spicy.createSpicyItem(partner, parts(110, 41, 31, 2));
		setItemCreatedAt(byOwner.id, 1_000);
		setItemCreatedAt(byPartner.id, 2_000);

		// Fresh pictures are ungraded.
		expect(byOwner.rating).toBeNull();
		expect(byPartner.rating).toBeNull();
		expect(spicy.listSpicyItems().items.every((item) => item.rating === null)).toBe(true);

		// The uploader can never grade their own picture (403 forbidden) — the other person can.
		expectApiError(() => spicy.setSpicyItemRating(owner, byOwner.id, 4), 403, 'forbidden');
		expectApiError(() => spicy.setSpicyItemRating(partner, byPartner.id, 4), 403, 'forbidden');
		const gradedByPartner = spicy.setSpicyItemRating(partner, byOwner.id, 4);
		expect(gradedByPartner).toMatchObject({ id: byOwner.id, addedBy: 'owner', rating: 4 });
		expect(gradedByPartner.updatedAt).toBe(new Date(1_000).toISOString()); // rating never bumps updated_at
		const gradedByOwner = spicy.setSpicyItemRating(owner, byPartner.id, 0);
		expect(gradedByOwner).toMatchObject({ id: byPartner.id, addedBy: 'partner', rating: 0 });

		// Both viewers see the same grade; 0 is a real grade, not "ungraded".
		const asOwner = new Map(spicy.listSpicyItems({ viewerRole: 'owner' }).items.map((item) => [item.id, item]));
		const asPartner = new Map(spicy.listSpicyItems({ viewerRole: 'partner' }).items.map((item) => [item.id, item]));
		expect(asOwner.get(byOwner.id)?.rating).toBe(4);
		expect(asPartner.get(byOwner.id)?.rating).toBe(4);
		expect(asOwner.get(byPartner.id)?.rating).toBe(0);
		expect(asPartner.get(byPartner.id)?.rating).toBe(0);
		expect(spicy.listSpicyItems({ viewerRole: 'owner', likedBy: 'me' }).items).toEqual([]); // ratings don't affect like filters
		expect(spicy.getSpicyItem(byOwner.id)?.rating).toBe(4);

		// The rater can change the grade (0–5 only; anything else → 400 validation_error).
		expect(spicy.setSpicyItemRating(partner, byOwner.id, 5).rating).toBe(5);
		expect(spicy.setSpicyItemRating(partner, byOwner.id, 0).rating).toBe(0);
		expectApiError(() => spicy.setSpicyItemRating(partner, byOwner.id, -1), 400, 'validation_error');
		expectApiError(() => spicy.setSpicyItemRating(partner, byOwner.id, 6), 400, 'validation_error');
		expectApiError(() => spicy.setSpicyItemRating(partner, byOwner.id, 2.5), 400, 'validation_error');
		expectApiError(() => spicy.setSpicyItemRating(owner, byOwner.id, 3), 403, 'forbidden'); // still the uploader
		expectApiError(() => spicy.setSpicyItemRating(partner, 'spi_doesnotexist', 3), 404, 'not_found');
		expectApiError(() => spicy.setSpicyItemRating(partner, '../x', 3), 404, 'not_found');

		// Stored in the rater's column only; ciphertext files and likes are untouched.
		const columns = (id: string) =>
			db()
				.prepare(
					'SELECT owner_rating AS o, partner_rating AS p, owner_favorited_at AS of, partner_favorited_at AS pf FROM spicy_items WHERE id = ?'
				)
				.get(id) as { o: number | null; p: number | null; of: number | null; pf: number | null };
		expect(columns(byOwner.id)).toMatchObject({ o: null, p: 0, of: null, pf: null });
		expect(columns(byPartner.id)).toMatchObject({ o: 0, p: null, of: null, pf: null });
		expect(fileCount(config.spicyDir)).toBe(6);
		expect(fs.readFileSync(path.join(config.spicyDir, `${byOwner.id}-full.bin`)).equals(parts(100, 40, 30, 1).full)).toBe(true);

		// Schema only accepts whole numbers 0–5.
		expect(SpicyRatingPatchSchema.safeParse({ rating: 0 }).success).toBe(true);
		expect(SpicyRatingPatchSchema.safeParse({ rating: 5 }).success).toBe(true);
		expect(SpicyRatingPatchSchema.safeParse({ rating: -1 }).success).toBe(false);
		expect(SpicyRatingPatchSchema.safeParse({ rating: 6 }).success).toBe(false);
		expect(SpicyRatingPatchSchema.safeParse({ rating: 2.5 }).success).toBe(false);
		expect(SpicyRatingPatchSchema.safeParse({ rating: '3' }).success).toBe(false);
	});
});

describe('spicy shared notes (ciphertext only)', () => {
	it('creates, lists, edits and deletes notes for either person without touching plaintext', () => {
		expect(spicy.listSpicyNotes()).toEqual([]);
		const bodyA = b64(64, 7);
		const bodyB = b64(80, 8);
		const bodyEdited = b64(96, 9);

		const first = spicy.createSpicyNote(owner, bodyA);
		const second = spicy.createSpicyNote(partner, bodyB);
		expect(first.id).toMatch(/^spn_[A-Za-z0-9_-]+$/);
		expect(first).toMatchObject({ addedBy: 'owner', body: bodyA });
		expect(first.updatedAt).toBe(first.createdAt);
		setNoteTimes(first.id, 1_000);
		setNoteTimes(second.id, 2_000);
		expect(spicy.listSpicyNotes().map((note) => note.id)).toEqual([second.id, first.id]);
		// Body is returned as the stored ciphertext — the server never transforms it.
		expect(spicy.listSpicyNotes()[1].body).toBe(bodyA);

		// Either person can edit any note; the author stays the original creator.
		const edited = spicy.updateSpicyNote(partner, first.id, bodyEdited);
		expect(edited).toMatchObject({ id: first.id, addedBy: 'owner', body: bodyEdited });
		expect(Date.parse(edited.updatedAt)).toBeGreaterThan(1_000);
		expect(edited.createdAt).toBe(new Date(1_000).toISOString());
		expect(spicy.listSpicyNotes().find((note) => note.id === first.id)?.body).toBe(bodyEdited);

		// Either person can delete any note.
		spicy.deleteSpicyNote(second.id);
		expect(spicy.listSpicyNotes().map((note) => note.id)).toEqual([first.id]);
		expectApiError(() => spicy.deleteSpicyNote(second.id), 404, 'not_found');
		expectApiError(() => spicy.updateSpicyNote(owner, second.id, bodyA), 404, 'not_found');
		expectApiError(() => spicy.deleteSpicyNote('../x'), 404, 'not_found');
	});

	it('validates the encrypted note body', () => {
		expectApiError(() => spicy.createSpicyNote(owner, 'not base64!'), 400, 'validation_error');
		expectApiError(() => spicy.createSpicyNote(owner, b64(20)), 400, 'validation_error');
		expectApiError(() => spicy.createSpicyNote(owner, b64(128 * 1024 + 1)), 400, 'validation_error');
		const ok = spicy.createSpicyNote(owner, b64(128 * 1024));
		expect(ok.body).toBe(b64(128 * 1024));
		expectApiError(() => spicy.updateSpicyNote(owner, ok.id, b64(28 - 1)), 400, 'validation_error');
		expectApiError(() => spicy.updateSpicyNote(owner, ok.id, 'bad'), 400, 'validation_error');
	});
});

describe('spicy reset + message isolation', () => {
	it('creates no messages and (with push disabled) no push jobs for Spicy content', async () => {
		const count = (table: string) =>
			(db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
		const messagesBefore = count('messages');
		const jobsBefore = count('push_jobs');
		spicy.setSpicyKey(owner, keyInput());
		await spicy.createSpicyItem(owner, parts(200, 80, 40, 3));
		spicy.createSpicyNote(partner, b64(100, 4));
		expect(count('messages')).toBe(messagesBefore);
		expect(count('push_jobs')).toBe(jobsBefore);
		expect(count('spicy_items')).toBe(1);
		expect(count('spicy_notes')).toBe(1);
	});

	it('erases every item, note, key row and ciphertext file', async () => {
		spicy.setSpicyKey(owner, keyInput());
		await spicy.createSpicyItem(owner, parts(200, 80, 40, 1));
		await spicy.createSpicyItem(partner, parts(210, 81, 41, 2));
		spicy.createSpicyNote(owner, b64(90, 3));
		spicy.createSpicyNote(partner, b64(91, 4));
		expect(fileCount(config.spicyDir)).toBe(6);
		const oldKeyId = spicy.getSpicyKey()!.keyId;

		const removed = await spicy.resetSpicy();
		expect(removed).toEqual({ items: 2, notes: 2, key: true });
		expect(spicy.getSpicyKey()).toBeNull();
		expect(spicy.listSpicyItems().items).toEqual([]);
		expect(spicy.listSpicyNotes()).toEqual([]);
		expect(fileCount(config.spicyDir)).toBe(0);
		expect(fs.existsSync(config.spicyDir)).toBe(false);

		// Idempotent when there is nothing left.
		expect(await spicy.resetSpicy()).toEqual({ items: 0, notes: 0, key: false });

		// A fresh setup after a reset gets a brand-new vault key id (local device caches go stale).
		const fresh = spicy.setSpicyKey(owner, keyInput());
		expect(fresh.keyId).not.toBe(oldKeyId);
	});

	it('clearSpicyContent erases Spicy items/notes/files but keeps the shared E2E key for Chat', async () => {
		const key = spicy.setSpicyKey(owner, keyInput());
		await spicy.createSpicyItem(owner, parts(200, 80, 40, 1));
		spicy.createSpicyNote(partner, b64(90, 3));
		expect(fileCount(config.spicyDir)).toBe(3);

		const cleared = await spicy.clearSpicyContent();
		expect(cleared).toEqual({ items: 1, notes: 1, key: false });
		expect(spicy.getSpicyKey()).toEqual(key);
		expect(spicy.listSpicyItems().items).toEqual([]);
		expect(spicy.listSpicyNotes()).toEqual([]);
		expect(fileCount(config.spicyDir)).toBe(0);
		expect(await spicy.clearSpicyContent()).toEqual({ items: 0, notes: 0, key: false });
	});
});

describe('spicy notifications', () => {
	let subSeq = 0;
	function addSubscription(userId: string): string {
		subSeq += 1;
		const id = `ps_test_${subSeq}_${Date.now()}`;
		const deviceId = makeDevice(userId);
		const now = Date.now();
		db()
			.prepare(
				`INSERT INTO push_subscriptions (id, device_id, user_id, endpoint, p256dh, auth, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.run(id, deviceId, userId, `https://push.example/${userId}/${subSeq}`, 'p256dh-test', 'auth-test', now, now);
		return id;
	}

	it('enqueues a content-free "Something spicy happened 🔥" push for new pictures and notes, unless the recipient opted out', async () => {
		const previousPush = config.pushEnabled;
		config.pushEnabled = true;
		const createdSubs: string[] = [];
		try {
			db().prepare('UPDATE users SET spicy_notifications = 1').run();
			const partnerSub1 = addSubscription('usr_partner');
			const partnerSub2 = addSubscription('usr_partner');
			const ownerSub = addSubscription('usr_owner');
			createdSubs.push(partnerSub1, partnerSub2, ownerSub);

			const spicyJobs = () =>
				db()
					.prepare(
						`SELECT j.id, j.message_seq, j.status, j.subscription_id, j.hint_json, s.user_id
						 FROM push_jobs j JOIN push_subscriptions s ON s.id = j.subscription_id
						 WHERE j.hint_json IS NOT NULL ORDER BY j.id`
					)
					.all() as Array<{
					id: number;
					message_seq: number | null;
					status: string;
					subscription_id: string;
					hint_json: string;
					user_id: string;
				}>;

			// Owner adds a picture → jobs for both of the partner's subscriptions only.
			spicy.setSpicyKey(owner, keyInput());
			const item = await spicy.createSpicyItem(owner, parts(200, 80, 40, 6));
			let jobs = spicyJobs();
			expect(jobs).toHaveLength(2);
			expect(jobs.map((job) => job.subscription_id).sort()).toEqual([partnerSub1, partnerSub2].sort());
			for (const job of jobs) {
				expect(job.user_id).toBe('usr_partner');
				expect(job.status).toBe('pending');
				expect(job.message_seq).toBeNull();
				expect(JSON.parse(job.hint_json)).toEqual({
					v: 1,
					type: 'spicy',
					title: 'Alex',
					body: 'Something spicy happened 🔥',
					tag: 'spicy',
					url: '/spicy'
				});
				// Content-free: no item id or ciphertext in the payload.
				expect(job.hint_json).not.toContain(item.id);
			}

			// Partner adds a note → one job for the owner's subscription, title = partner's name.
			spicy.createSpicyNote(partner, b64(100, 6));
			jobs = spicyJobs();
			expect(jobs).toHaveLength(3);
			const ownerJob = jobs.find((job) => job.user_id === 'usr_owner');
			expect(ownerJob?.subscription_id).toBe(ownerSub);
			expect(JSON.parse(ownerJob!.hint_json)).toMatchObject({
				type: 'spicy',
				title: 'Sam',
				body: 'Something spicy happened 🔥',
				url: '/spicy'
			});

			// Editing a note, liking or rating an item does not notify again.
			const jobsBeforeEdits = jobs.length;
			spicy.updateSpicyNote(owner, spicy.listSpicyNotes()[0].id, b64(101, 7));
			spicy.setSpicyItemFavorite(partner, item.id, true);
			spicy.setSpicyItemRating(partner, item.id, 4);
			expect(spicyJobs()).toHaveLength(jobsBeforeEdits);

			// Partner turns Spicy notifications off → owner adding a picture or note makes no partner jobs.
			db().prepare("UPDATE users SET spicy_notifications = 0 WHERE id = 'usr_partner'").run();
			await spicy.createSpicyItem(owner, parts(205, 81, 41, 8));
			spicy.createSpicyNote(owner, b64(102, 9));
			expect(spicyJobs()).toHaveLength(jobsBeforeEdits);

			// Owner still has notifications on → partner adding a note still notifies the owner.
			spicy.createSpicyNote(partner, b64(103, 10));
			const after = spicyJobs();
			expect(after).toHaveLength(jobsBeforeEdits + 1);
			expect(after[after.length - 1]).toMatchObject({ user_id: 'usr_owner', subscription_id: ownerSub });
		} finally {
			config.pushEnabled = previousPush;
			db().prepare('UPDATE users SET spicy_notifications = 1').run();
			for (const id of createdSubs) db().prepare('DELETE FROM push_subscriptions WHERE id = ?').run(id);
		}
	});
});

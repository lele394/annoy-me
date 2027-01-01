import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/lib/server/config.ts';
import { db } from '../src/lib/server/db/index.ts';
import { ApiError } from '../src/lib/server/http.ts';
import { LIMITS } from '../src/lib/shared/constants.ts';
import { STICKER_ID_RE, sortStickers } from '../src/lib/shared/stickers.ts';
import { authFor, seedPair } from './helpers.ts';
import type { AuthContext } from '../src/lib/server/services/auth.ts';

let stickers: typeof import('../src/lib/server/services/stickers.ts');
let owner: AuthContext;
let partner: AuthContext;

beforeAll(async () => {
	seedPair('Alex', 'Gem');
	stickers = await import('../src/lib/server/services/stickers.ts');
	owner = authFor('owner');
	partner = authFor('partner');
});

/** A simple PNG: a coloured blob on a transparent canvas (so sticker alpha can be verified). */
async function pngBlob(width: number, height: number, color = '#ff5a6e'): Promise<Buffer> {
	const radius = Math.max(4, Math.round(Math.min(width, height) * 0.36));
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
		<circle cx="${width / 2}" cy="${height / 2}" r="${radius}" fill="${color}" />
	</svg>`;
	return sharp(Buffer.from(svg)).png().toBuffer();
}

async function expectApiError(fn: () => unknown, status: number, code?: string): Promise<void> {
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

describe('stickers service', () => {
	it('normalises an upload to a static WebP ≤ 512 px in the owner folder and keeps it per person', async () => {
		const input = await pngBlob(1200, 900);
		const sticker = await stickers.createSticker(owner, input, 1_700_000_000_000);
		expect(sticker.id).toMatch(STICKER_ID_RE);
		expect(sticker).toMatchObject({
			width: 512,
			height: 384,
			mime: 'image/webp',
			pinnedAt: null,
			createdAt: new Date(1_700_000_000_000).toISOString(),
			lastUsedAt: new Date(1_700_000_000_000).toISOString(),
			url: `/api/v1/stickers/${sticker.id}`
		});
		expect(sticker.sizeBytes).toBeGreaterThan(0);
		expect(sticker.sizeBytes).toBeLessThanOrEqual(LIMITS.stickerMaxUploadBytes);

		// Stored as DATA_DIR/stickers/<role>/<id>.webp, WebP with transparency preserved.
		const file = stickers.stickerFilePath('owner', sticker.id);
		expect(file).toBe(path.join(config.stickersDir, 'owner', `${sticker.id}.webp`));
		expect(fs.existsSync(file)).toBe(true);
		const meta = await sharp(fs.readFileSync(file)).metadata();
		expect(meta).toMatchObject({ format: 'webp', width: 512, height: 384 });
		expect(meta.pages ?? 1).toBe(1);
		expect(meta.hasAlpha).toBe(true);

		const read = await stickers.readSticker(owner, sticker.id);
		expect(read.mime).toBe('image/webp');
		expect(read.data.equals(fs.readFileSync(file))).toBe(true);
		expect(stickers.listStickers(owner.user.id).map((s) => s.id)).toContain(sticker.id);

		// The other person cannot list, read or touch it; their own stickers go in their own folder.
		expect(stickers.listStickers(partner.user.id).map((s) => s.id)).not.toContain(sticker.id);
		await expectApiError(() => stickers.readSticker(partner, sticker.id), 404, 'not_found');
		await expectApiError(() => stickers.updateSticker(partner, sticker.id, 'pin'), 404, 'not_found');
		await expectApiError(() => stickers.readSticker(owner, 'stk_doesnotexist00'), 404, 'not_found');
		await expectApiError(() => stickers.readSticker(owner, '../app.db'), 404, 'not_found');

		const partnerSticker = await stickers.createSticker(partner, await pngBlob(600, 600, '#6b9bff'), 1_700_000_000_500);
		expect(stickers.stickerFilePath('partner', partnerSticker.id)).toBe(
			path.join(config.stickersDir, 'partner', `${partnerSticker.id}.webp`)
		);
		expect(fs.existsSync(stickers.stickerFilePath('partner', partnerSticker.id))).toBe(true);
		expect(fs.existsSync(stickers.stickerFilePath('owner', partnerSticker.id))).toBe(false);
		// The owner doesn't see the partner's sticker either.
		expect(stickers.listStickers(owner.user.id).map((s) => s.id)).not.toContain(partnerSticker.id);
		await expectApiError(() => stickers.readSticker(owner, partnerSticker.id), 404, 'not_found');
	});

	it('rotates by EXIF, never enlarges small images, and strips metadata', async () => {
		// 600×300 JPEG with Orientation=6 (rotate 90° clockwise) → portrait 300×600 → 256×512.
		const rotated = await sharp({
			create: { width: 600, height: 300, channels: 3, background: { r: 107, g: 155, b: 255 } }
		})
			.jpeg()
			.withMetadata({ orientation: 6 })
			.toBuffer();
		const sticker = await stickers.createSticker(owner, rotated, 1_700_000_001_000);
		expect(sticker.width).toBeLessThan(sticker.height);
		expect(sticker.height).toBe(512);
		expect(sticker.width).toBe(256);
		const meta = await sharp(await stickers.readSticker(owner, sticker.id).then((r) => r.data)).metadata();
		expect(meta.orientation ?? 1).toBe(1);
		expect(meta.exif).toBeUndefined();

		// A 40×30 image keeps its size (no upscaling to 512).
		const small = await stickers.createSticker(owner, await pngBlob(40, 30), 1_700_000_001_100);
		expect(small).toMatchObject({ width: 40, height: 30, mime: 'image/webp' });
	});

	it('rejects non-images, oversized uploads, GIF and corrupt image data', async () => {
		await expectApiError(() => stickers.createSticker(owner, Buffer.alloc(0)), 400, 'validation_error');
		await expectApiError(
			() => stickers.createSticker(owner, Buffer.from('not an image at all, just text')),
			415,
			'unsupported_media_type'
		);
		// GIF magic bytes (GIF89a) are not an accepted sticker format ("not gif").
		await expectApiError(
			() => stickers.createSticker(owner, Buffer.from(`GIF89a${'\0'.repeat(40)}`, 'latin1')),
			415,
			'unsupported_media_type'
		);
		await expectApiError(
			() => stickers.createSticker(owner, Buffer.alloc(LIMITS.stickerMaxUploadBytes + 1, 1)),
			413,
			'payload_too_large'
		);
		const corruptJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 0)]);
		await expectApiError(() => stickers.createSticker(owner, corruptJpeg), 422, 'image_unprocessable');
	});

	it('orders by pin (newest pin first) then latest use, with freshly added stickers on top', async () => {
		// A clean slate for order assertions (remove earlier test stickers from the DB only).
		db().prepare('DELETE FROM stickers WHERE user_id = ?').run(owner.user.id);
		const a = await stickers.createSticker(owner, await pngBlob(300, 300, '#ff0000'), 2_000);
		const b = await stickers.createSticker(owner, await pngBlob(300, 300, '#00ff00'), 3_000);
		const c = await stickers.createSticker(owner, await pngBlob(300, 300, '#0000ff'), 4_000);
		const ids = () => stickers.listStickers(owner.user.id).map((s) => s.id);
		// Freshly added newest (C) is on top, then B, then A.
		expect(ids()).toEqual([c.id, b.id, a.id]);

		// Latest use moves A to the top of the unpinned group.
		const usedA = stickers.updateSticker(owner, a.id, 'use', 5_000);
		expect(usedA.lastUsedAt).toBe(new Date(5_000).toISOString());
		expect(usedA.pinnedAt).toBeNull();
		expect(ids()).toEqual([a.id, c.id, b.id]);

		// Pinning C puts it on top of everything; pinning B later makes B the top pin.
		const pinnedC = stickers.updateSticker(owner, c.id, 'pin', 6_000);
		expect(pinnedC.pinnedAt).toBe(new Date(6_000).toISOString());
		expect(ids()).toEqual([c.id, a.id, b.id]);
		const _pinnedB = stickers.updateSticker(owner, b.id, 'pin', 7_000);
		expect(ids()).toEqual([b.id, c.id, a.id]);
		// Pinning an already-pinned sticker keeps its original pin time (no reorder on duplicate calls).
		expect(stickers.updateSticker(owner, c.id, 'pin', 8_000).pinnedAt).toBe(new Date(6_000).toISOString());
		expect(ids()).toEqual([b.id, c.id, a.id]);

		// Unpinning B returns it to its latest-use position (last used at creation, 3 000) below A and C.
		expect(stickers.updateSticker(owner, b.id, 'unpin', 9_000).pinnedAt).toBeNull();
		expect(ids()).toEqual([c.id, a.id, b.id]);
		// Unpinning C leaves no pins, back to latest-use order A (5 000), C (4 000), B (3 000).
		expect(stickers.updateSticker(owner, c.id, 'unpin', 10_000).pinnedAt).toBeNull();
		expect(ids()).toEqual([a.id, c.id, b.id]);

		// Using a pinned sticker still updates its lastUsedAt for whenever it gets unpinned.
		stickers.updateSticker(owner, c.id, 'pin', 11_000);
		const usedPinned = stickers.updateSticker(owner, b.id, 'use', 12_000);
		expect(usedPinned.pinnedAt).toBeNull();
		expect(ids()).toEqual([c.id, b.id, a.id]);
	});

	it('caps how many stickers one person can keep', async () => {
		// Isolate the partner's collection and fill it to the cap with synthetic rows.
		db().prepare('DELETE FROM stickers WHERE user_id = ?').run(partner.user.id);
		const insert = db().prepare(
			`INSERT INTO stickers (id, user_id, mime, width, height, size_bytes, created_at, last_used_at, pinned_at)
			 VALUES (?, ?, 'image/webp', 16, 16, 100, ?, ?, NULL)`
		);
		for (let i = 0; i < LIMITS.stickerMaxPerUser; i += 1) {
			insert.run(`stk_cap_test_${String(i).padStart(6, '0')}`, partner.user.id, i, i);
		}
		await expectApiError(
			async () => stickers.createSticker(partner, await pngBlob(64, 64), 99_000),
			400,
			'sticker_limit'
		);
	});
});

describe('sortStickers helper', () => {
	const make = (id: string, pinnedAt: string | null, lastUsedAt: string, createdAt = lastUsedAt) => ({
		id,
		pinnedAt,
		lastUsedAt,
		createdAt
	});

	it('sorts pinned first (newest pin on top), then latest use, then newest creation, then id', () => {
		const list = [
			make('stk_b', null, '2026-12-29T10:00:00.000Z'),
			make('stk_a', null, '2026-12-29T10:00:00.000Z'),
			make('stk_c', null, '2026-12-29T11:00:00.000Z', '2026-12-29T09:00:00.000Z'),
			make('stk_d', '2026-12-29T08:00:00.000Z', '2026-12-29T07:00:00.000Z'),
			make('stk_e', '2026-12-29T09:00:00.000Z', '2026-12-28T07:00:00.000Z')
		];
		expect(sortStickers(list).map((s) => s.id)).toEqual(['stk_e', 'stk_d', 'stk_c', 'stk_a', 'stk_b']);
		// Pure: does not mutate the input array.
		expect(list.map((s) => s.id)).toEqual(['stk_b', 'stk_a', 'stk_c', 'stk_d', 'stk_e']);
	});

	it('treats equal timestamps deterministically (createdAt, then id)', () => {
		const list = [
			make('stk_y', null, '2026-12-29T10:00:00.000Z', '2026-12-29T08:00:00.000Z'),
			make('stk_x', null, '2026-12-29T10:00:00.000Z', '2026-12-29T08:00:00.000Z'),
			make('stk_z', null, '2026-12-29T10:00:00.000Z', '2026-12-29T09:00:00.000Z')
		];
		expect(sortStickers(list).map((s) => s.id)).toEqual(['stk_z', 'stk_x', 'stk_y']);
		expect(sortStickers(list).map((s) => s.id)).toEqual(sortStickers([...list].reverse()).map((s) => s.id));
	});
});

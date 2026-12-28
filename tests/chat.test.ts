import fs from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/lib/server/config.ts';
import { db } from '../src/lib/server/db/index.ts';
import { ApiError } from '../src/lib/server/http.ts';
import { LIMITS } from '../src/lib/shared/constants.ts';
import {
	CHAT_REACTIONS,
	normalizeChatAudioMime,
	parseChatPayload,
	chatLocalBlobKeys,
	chatLocalMediaFromWire
} from '../src/lib/shared/chat.ts';
import { ChatAckSchema, ChatEnvelopeCreateSchema } from '../src/lib/shared/schemas.ts';
import { authFor, seedPair } from './helpers.ts';
import type { AuthContext } from '../src/lib/server/services/auth.ts';

let chat: typeof import('../src/lib/server/services/chat.ts');
let owner1: AuthContext;
let owner2: AuthContext;
let partner: AuthContext;

beforeAll(async () => {
	seedPair('Alex', 'Gem');
	chat = await import('../src/lib/server/services/chat.ts');
	owner1 = authFor('owner');
	owner2 = authFor('owner');
	partner = authFor('partner');
});

function fakeCipher(length = 80, seed = 1): Buffer {
	const buffer = Buffer.alloc(Math.max(0, length));
	for (let i = 0; i < buffer.length; i += 1) buffer[i] = (seed * 53 + i * 29 + (i >> 3)) % 256;
	return buffer;
}

function envId(n: number): string {
	return `msg_test_${String(n).padStart(6, '0')}`;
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

describe('chat relay blobs', () => {
	it('stores opaque encrypted blobs untouched, serves them to any signed-in member, and rejects bad sizes', async () => {
		const data = fakeCipher(256, 3);
		const blob = await chat.createChatBlob(owner1, data);
		expect(blob.id).toMatch(/^chb_[A-Za-z0-9_-]+$/);
		expect(blob.sizeBytes).toBe(256);
		expect(fs.readFileSync(chat.chatBlobFilePath(blob.id)).equals(data)).toBe(true);
		expect((await chat.readChatBlob(blob.id)).equals(data)).toBe(true);
		expect(config.chatDir.startsWith(config.dataDir)).toBe(true);

		await expectApiError(() => chat.readChatBlob('chb_doesnotexist'), 404, 'not_found');
		await expectApiError(() => chat.readChatBlob('../app.db'), 404, 'not_found');
		await expectApiError(() => chat.createChatBlob(owner1, Buffer.alloc(10)), 400, 'validation_error');
		await expectApiError(
			() => chat.createChatBlob(owner1, fakeCipher(LIMITS.chatMaxBlobBytes + 1)),
			413,
			'payload_too_large'
		);
	});
});

describe('chat relay envelopes', () => {
	it('relays ciphertext to every other active device, deletes after all ack, and releases blobs', async () => {
		const blob = await chat.createChatBlob(owner1, fakeCipher(512, 9));
		const id = envId(1);
		const cipher = fakeCipher(120, 4);
		const created = await chat.createChatEnvelope(owner1, { id, ciphertext: cipher, blobIds: [blob.id] });
		expect(created).toMatchObject({ id, replayed: false });
		expect(Date.parse(created.createdAt)).toBeGreaterThan(0);

		// Sender device already got a receipt; other devices (same user + partner) see it pending.
		expect(chat.listChatEnvelopes(owner1).envelopes).toEqual([]);
		const partnerList = chat.listChatEnvelopes(partner);
		expect(partnerList.envelopes).toHaveLength(1);
		expect(partnerList.envelopes[0]).toMatchObject({
			id,
			sender: 'owner',
			senderDeviceId: owner1.device.id,
			ciphertext: cipher.toString('base64'),
			blobIds: [blob.id]
		});
		const ownerOtherList = chat.listChatEnvelopes(owner2);
		expect(ownerOtherList.envelopes.map((e) => e.id)).toEqual([id]);

		// Partner acks: still pending for the owner's second device + its blob is still on disk.
		expect(await chat.ackChatEnvelopes(partner, [id])).toEqual({ acked: 1 });
		expect(chat.listChatEnvelopes(partner).envelopes).toEqual([]);
		expect(chat.listChatEnvelopes(owner2).envelopes.map((e) => e.id)).toEqual([id]);
		expect(fs.existsSync(chat.chatBlobFilePath(blob.id))).toBe(true);

		// The owner's second device acks: now every active device has it → envelope + blob are gone.
		expect(await chat.ackChatEnvelopes(owner2, [id])).toEqual({ acked: 1 });
		expect(chat.listChatEnvelopes(owner2).envelopes).toEqual([]);
		expect(fs.existsSync(chat.chatBlobFilePath(blob.id))).toBe(false);
		const blobRow = db().prepare('SELECT 1 FROM chat_blobs WHERE id = ?').get(blob.id);
		expect(blobRow).toBeUndefined();
		const envRow = db().prepare('SELECT 1 FROM chat_envelopes WHERE id = ?').get(id);
		expect(envRow).toBeUndefined();
		await expectApiError(() => chat.readChatBlob(blob.id), 404, 'not_found');
	});

	it('keeps the sender receipt, is idempotent on retry, and refuses reused ids or foreign blobs', async () => {
		const blob = await chat.createChatBlob(owner1, fakeCipher(64, 5));
		const id = envId(2);
		const first = await chat.createChatEnvelope(owner1, { id, ciphertext: fakeCipher(90, 6), blobIds: [blob.id] });
		expect(first.replayed).toBe(false);
		const replay = await chat.createChatEnvelope(owner1, { id, ciphertext: fakeCipher(90, 7), blobIds: [] });
		expect(replay).toMatchObject({ id, replayed: true, createdAt: first.createdAt });
		await expectApiError(
			() => chat.createChatEnvelope(partner, { id, ciphertext: fakeCipher(90, 8) }),
			409,
			'conflict'
		);

		// Blob must belong to the sender; a used blob cannot be attached to another envelope.
		const foreign = await chat.createChatBlob(owner1, fakeCipher(64, 9));
		await expectApiError(
			() => chat.createChatEnvelope(partner, { id: envId(3), ciphertext: fakeCipher(90, 10), blobIds: [foreign.id] }),
			400,
			'validation_error'
		);
		await expectApiError(
			() => chat.createChatEnvelope(owner1, { id: envId(4), ciphertext: fakeCipher(90, 11), blobIds: [blob.id] }),
			409,
			'conflict'
		);
		expect(chat.listChatEnvelopes(partner).envelopes.some((e) => e.id === id)).toBe(true);
	});

	it('validates envelope sizes, ids and blob counts', async () => {
		const blobIds = [] as string[];
		for (let i = 0; i < LIMITS.chatMaxBlobsPerEnvelope; i += 1) {
			blobIds.push((await chat.createChatBlob(partner, fakeCipher(64, 20 + i))).id);
		}
		await expectApiError(
			() => chat.createChatEnvelope(partner, { id: envId(5), ciphertext: fakeCipher(20) }),
			400,
			'validation_error'
		);
		await expectApiError(
			() =>
				chat.createChatEnvelope(partner, {
					id: envId(5),
					ciphertext: fakeCipher(LIMITS.chatMaxEnvelopeBytes + 1)
				}),
			400,
			'validation_error'
		);
		await expectApiError(
			() => chat.createChatEnvelope(partner, { id: 'bad id!', ciphertext: fakeCipher(64) }),
			400,
			'validation_error'
		);
		const extraBlob = await chat.createChatBlob(partner, fakeCipher(64, 30));
		await expectApiError(
			() =>
				chat.createChatEnvelope(partner, {
					id: envId(5),
					ciphertext: fakeCipher(64),
					blobIds: [...blobIds, extraBlob.id]
				}),
			400,
			'validation_error'
		);
		// Valid envelope with the max blob count (4) works.
		const ok = await chat.createChatEnvelope(partner, {
			id: envId(5),
			ciphertext: fakeCipher(64, 31),
			blobIds
		});
		expect(ok.id).toBe(envId(5));
	});

	it('expires old envelopes/blobs after the TTL and clears old unlinked uploads', async () => {
		const blob = await chat.createChatBlob(partner, fakeCipher(128, 12));
		const id = envId(6);
		await chat.createChatEnvelope(partner, { id, ciphertext: fakeCipher(70, 13), blobIds: [blob.id] });
		// Still there just before the TTL.
		const before = await chat.cleanupChatRelay(Date.now() + (LIMITS.chatEnvelopeTtlDays - 1) * 86_400_000);
		expect(before.envelopes).toBe(0);
		expect(chat.listChatEnvelopes(owner1).envelopes.some((e) => e.id === id)).toBe(true);

		// Past the TTL: envelope + linked blob are removed.
		const after = await chat.cleanupChatRelay(Date.now() + (LIMITS.chatEnvelopeTtlDays + 1) * 86_400_000);
		expect(after.envelopes).toBeGreaterThanOrEqual(1);
		expect(chat.listChatEnvelopes(owner1).envelopes.some((e) => e.id === id)).toBe(false);
		expect(fs.existsSync(chat.chatBlobFilePath(blob.id))).toBe(false);

		// Unlinked uploads older than the orphan window are cleaned; fresh orphans survive.
		const oldOrphan = await chat.createChatBlob(owner1, fakeCipher(64, 14));
		const freshOrphan = await chat.createChatBlob(owner1, fakeCipher(64, 15));
		const old = Date.now() - (LIMITS.chatOrphanBlobHours + 1) * 3_600_000;
		db().prepare('UPDATE chat_blobs SET created_at = ? WHERE id = ?').run(old, oldOrphan.id);
		db().prepare('UPDATE chat_blobs SET created_at = ? WHERE id = ?').run(Date.now() - 60_000, freshOrphan.id);
		// Also age the envelope rows so the earlier `after` cleanup does not keep mattering.
		db().prepare('UPDATE chat_envelopes SET created_at = ?').run(old);
		const swept = await chat.cleanupChatRelay(Date.now());
		expect(swept.blobs).toBeGreaterThanOrEqual(1);
		expect(fs.existsSync(chat.chatBlobFilePath(oldOrphan.id))).toBe(false);
		expect(fs.existsSync(chat.chatBlobFilePath(freshOrphan.id))).toBe(true);
	});

	it('ack validation + limit paging', async () => {
		await expectApiError(() => chat.ackChatEnvelopes(owner1, []), 400, 'validation_error');
		await expectApiError(() => chat.ackChatEnvelopes(owner1, ['bad id!']), 400, 'validation_error');
		for (let i = 0; i < 3; i += 1) {
			await chat.createChatEnvelope(partner, { id: envId(10 + i), ciphertext: fakeCipher(64, 40 + i) });
		}
		const page1 = chat.listChatEnvelopes(owner1, { limit: 2 });
		expect(page1.envelopes).toHaveLength(2);
		expect(page1.hasMore).toBe(true);
		const page2 = chat.listChatEnvelopes(owner1, { limit: 2, afterSeq: page1.envelopes[1].seq });
		expect(page2.envelopes.length).toBeGreaterThanOrEqual(1);
		expect(page2.envelopes[0].seq).toBeGreaterThan(page1.envelopes[1].seq);
	});
});

describe('chat wire payload validation + schemas', () => {
	const fullBlobId = 'chb_aaaaaaaaaaaaaaaaaaaa';
	const posterBlobId = 'chb_bbbbbbbbbbbbbbbbbbbb';

	it('accepts valid text, media and reaction payloads and normalises fields', () => {
		expect(
			parseChatPayload({ v: 1, type: 'message', id: 'msg_12345678', createdAt: 1234, text: 'hello\nworld', media: null })
		).toEqual({ v: 1, type: 'message', id: 'msg_12345678', createdAt: 1234, text: 'hello\nworld', media: null });

		const video = parseChatPayload({
			v: 1,
			type: 'message',
			id: 'msg_12345678',
			createdAt: 1234,
			text: '',
			media: {
				kind: 'video',
				mime: 'VIDEO/WEBM',
				width: 320.4,
				height: 180,
				durationSec: 9,
				durationMs: 1500.4,
				fullBlobId,
				thumbBlobId: posterBlobId,
				extra: 'ignored'
			}
		});
		expect(video).toEqual({
			v: 1,
			type: 'message',
			id: 'msg_12345678',
			createdAt: 1234,
			text: '',
			media: {
				kind: 'video',
				mime: 'video/webm',
				width: 320,
				height: 180,
				durationMs: 1500,
				fullBlobId,
				thumbBlobId: posterBlobId
			}
		});
		if (video && video.type === 'message' && video.media) {
			expect(chatLocalMediaFromWire(video.media)).toEqual({
				kind: 'video',
				mime: 'video/webm',
				width: 320,
				height: 180,
				durationMs: 1500,
				posterMime: 'image/jpeg'
			});
		}
		const image = parseChatPayload({
			v: 1,
			type: 'message',
			id: 'msg_12345678',
			createdAt: 1234,
			text: 'pic',
			media: { kind: 'image', mime: 'image/jpeg', width: 10, height: 20, durationMs: 55, fullBlobId, thumbBlobId: null }
		});
		expect(image && image.type === 'message' && image.media?.durationMs).toBeNull();
		for (const emoji of CHAT_REACTIONS) {
			expect(
				parseChatPayload({ v: 1, type: 'reaction', targetId: 'msg_12345678', emoji, createdAt: 99 })
			).toEqual({ v: 1, type: 'reaction', targetId: 'msg_12345678', emoji, createdAt: 99 });
		}
		expect(parseChatPayload({ v: 1, type: 'reaction', targetId: 'msg_12345678', emoji: null, createdAt: 99 })).toMatchObject({
			emoji: null
		});
		// Encrypted read receipts (dedupe repeated ids, keep order).
		expect(
			parseChatPayload({ v: 1, type: 'receipt', targetIds: ['msg_12345678', 'msg_abcdefgh', 'msg_12345678'], createdAt: 99 })
		).toEqual({ v: 1, type: 'receipt', targetIds: ['msg_12345678', 'msg_abcdefgh'], createdAt: 99 });
		expect(chatLocalBlobKeys('msg_x')).toEqual({ full: 'msg_x:full', thumb: 'msg_x:thumb' });
	});

	it('rejects malformed or unsafe payloads instead of trusting them', () => {
		const base = { v: 1, type: 'message', id: 'msg_12345678', createdAt: 1234, text: 'hi', media: null };
		expect(parseChatPayload(null)).toBeNull();
		expect(parseChatPayload({ ...base, v: 2 })).toBeNull();
		expect(parseChatPayload({ ...base, type: 'future' })).toBeNull();
		expect(parseChatPayload({ ...base, id: 'bad id!' })).toBeNull();
		expect(parseChatPayload({ ...base, createdAt: 0 })).toBeNull();
		expect(parseChatPayload({ ...base, text: '' })).toBeNull(); // no text and no media
		expect(parseChatPayload({ ...base, text: '   ' })).toBeNull();
		expect(parseChatPayload({ ...base, text: 'x'.repeat(LIMITS.chatMaxTextLength + 1) })).toBeNull();
		expect(parseChatPayload({ ...base, media: { kind: 'image' } })).toBeNull();
		expect(
			parseChatPayload({
				...base,
				media: { kind: 'image', mime: 'text/html', width: 1, height: 1, durationMs: null, fullBlobId, thumbBlobId: null }
			})
		).toBeNull();
		expect(
			parseChatPayload({
				...base,
				media: { kind: 'video', mime: 'video/mp4', width: 1, height: 1, durationMs: null, fullBlobId, thumbBlobId: null }
			})
		).toBeNull(); // videos require an encrypted poster
		expect(
			parseChatPayload({
				...base,
				media: { kind: 'image', mime: 'image/jpeg', width: 1, height: 1, durationMs: null, fullBlobId, thumbBlobId: posterBlobId }
			})
		).toBeNull(); // images must not carry a poster blob
		expect(
			parseChatPayload({
				...base,
				media: { kind: 'voice', mime: 'audio/webm', width: 0, height: 0, durationMs: 5000, fullBlobId, thumbBlobId: null }
			})
		).toMatchObject({ media: { kind: 'voice', durationMs: 5000 } });
		expect(parseChatPayload({ v: 1, type: 'reaction', targetId: 'msg_12345678', emoji: '💩', createdAt: 99 })).toBeNull();
		expect(parseChatPayload({ v: 1, type: 'reaction', targetId: 'bad', emoji: null, createdAt: 99 })).toBeNull();
		expect(parseChatPayload({ v: 1, type: 'reaction', targetId: 'msg_12345678', emoji: null, createdAt: -1 })).toBeNull();
		expect(parseChatPayload({ v: 1, type: 'receipt', targetIds: [], createdAt: 99 })).toBeNull();
		expect(parseChatPayload({ v: 1, type: 'receipt', targetIds: ['bad id!'], createdAt: 99 })).toBeNull();
		expect(parseChatPayload({ v: 1, type: 'receipt', targetIds: 'msg_12345678', createdAt: 99 })).toBeNull();
		expect(
			parseChatPayload({ v: 1, type: 'receipt', targetIds: Array.from({ length: 201 }, (_, i) => `msg_${String(i).padStart(8, '0')}`), createdAt: 99 })
		).toBeNull();
		expect(normalizeChatAudioMime('audio/mp4;codecs=mp4a.40.2')).toBe('audio/mp4');
		expect(normalizeChatAudioMime('audio/x-m4a')).toBe('audio/mp4');
		expect(normalizeChatAudioMime('audio/ogg;codecs=opus')).toBe('audio/ogg');
		expect(normalizeChatAudioMime('audio/webm;codecs=opus')).toBe('audio/webm');
		expect(normalizeChatAudioMime('video/mp4')).toBe('audio/webm');
	});

	it('validates envelope creation + ack schemas', () => {
		const ciphertext = fakeCipher(80).toString('base64');
		expect(ChatEnvelopeCreateSchema.safeParse({ id: 'msg_12345678', ciphertext }).success).toBe(true);
		expect(
			ChatEnvelopeCreateSchema.safeParse({ id: 'msg_12345678', ciphertext, blobIds: [fullBlobId, posterBlobId] }).success
		).toBe(true);
		expect(ChatEnvelopeCreateSchema.safeParse({ id: 'short', ciphertext }).success).toBe(false);
		expect(ChatEnvelopeCreateSchema.safeParse({ id: 'msg_12345678', ciphertext: 'not base64!' }).success).toBe(false);
		expect(ChatEnvelopeCreateSchema.safeParse({ id: 'msg_12345678', ciphertext: fakeCipher(20).toString('base64') }).success).toBe(false);
		expect(
			ChatEnvelopeCreateSchema.safeParse({ id: 'msg_12345678', ciphertext, blobIds: [fullBlobId, fullBlobId] }).success
		).toBe(false);
		expect(
			ChatEnvelopeCreateSchema.safeParse({
				id: 'msg_12345678',
				ciphertext,
				blobIds: [fullBlobId, posterBlobId, 'chb_cccccccccccccccccccc', 'chb_dddddddddddddddddddd', 'chb_eeeeeeeeeeeeeeeeeeee']
			}).success
		).toBe(false);
		expect(ChatAckSchema.safeParse({ ids: ['msg_12345678'] }).success).toBe(true);
		expect(ChatAckSchema.safeParse({ ids: [] }).success).toBe(false);
		expect(ChatAckSchema.safeParse({ ids: ['bad id!'] }).success).toBe(false);
	});
});

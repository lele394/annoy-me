import fs from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/lib/server/config.ts';
import { db } from '../src/lib/server/db/index.ts';
import { ApiError } from '../src/lib/server/http.ts';
import { LIMITS } from '../src/lib/shared/constants.ts';
import {
	CHAT_DELETED_TEXT,
	CHAT_NOTIFY_TAG,
	CHAT_REACTIONS,
	CHAT_REPLY_PREVIEW_MAX,
	applyChatMutation,
	buildChatNotifyLine,
	buildChatReplyRef,
	buildSentChatReplyRef,
	buildTripChatReplyRef,
	chatReplyFallback,
	mergeChatNotificationBody,
	normalizeChatAudioMime,
	parseChatPayload,
	chatLocalBlobKeys,
	chatLocalMediaFromWire,
	type ChatLocalMessage,
	type ChatMessageMutation
} from '../src/lib/shared/chat.ts';
import { ChatAckSchema, ChatEnvelopeCreateSchema, ChatPresenceSchema } from '../src/lib/shared/schemas.ts';
import {
	SPICY_CEK_BYTES,
	bytesToBase64,
	decryptString,
	deriveChatKey,
	deriveChatNotifyKey,
	encryptString,
	importCek
} from '../src/lib/shared/spicy-crypto.ts';
import { authFor, seedPair } from './helpers.ts';
import type { AuthContext } from '../src/lib/server/services/auth.ts';
import type { Message, TripImage } from '../src/lib/shared/types.ts';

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

	it('only counts devices with an active session when sweeping delivered envelopes', async () => {
		const ownerActive = authFor('owner');
		const ownerSignedOut = authFor('owner');
		const id = envId(60);
		await chat.createChatEnvelope(owner1, { id, ciphertext: fakeCipher(80, 21) });
		// Sender device (owner1) already has a receipt; ack from the other active devices.
		await chat.ackChatEnvelopes(partner, [id]);
		await chat.ackChatEnvelopes(owner2, [id]);
		await chat.ackChatEnvelopes(ownerActive, [id]);
		expect(chat.listChatEnvelopes(ownerSignedOut).envelopes.some((e) => e.id === id)).toBe(true);

		// Signing out revokes the session; the still-present device row must not keep the
		// ciphertext alive until the 7-day TTL.
		db()
			.prepare('UPDATE sessions SET revoked_at = ? WHERE device_id = ?')
			.run(Date.now(), ownerSignedOut.device.id);
		await chat.sweepDeliveredEnvelopes();
		expect(db().prepare('SELECT 1 FROM chat_envelopes WHERE id = ?').get(id)).toBeUndefined();
		expect(chat.listChatEnvelopes(ownerSignedOut).envelopes.some((e) => e.id === id)).toBe(false);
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
		// Encrypted delivery receipts share the same target-id shape and dedupe rules.
		expect(
			parseChatPayload({ v: 1, type: 'delivered', targetIds: ['msg_12345678', 'msg_abcdefgh', 'msg_12345678'], createdAt: 99 })
		).toEqual({ v: 1, type: 'delivered', targetIds: ['msg_12345678', 'msg_abcdefgh'], createdAt: 99 });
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
		expect(parseChatPayload({ v: 1, type: 'delivered', targetIds: [], createdAt: 99 })).toBeNull();
		expect(parseChatPayload({ v: 1, type: 'delivered', targetIds: ['bad id!'], createdAt: 99 })).toBeNull();
		expect(parseChatPayload({ v: 1, type: 'delivered', targetIds: 'msg_12345678', createdAt: 99 })).toBeNull();
		expect(parseChatPayload({ v: 1, type: 'delivered', targetIds: ['msg_12345678'], createdAt: 0 })).toBeNull();
		expect(
			parseChatPayload({ v: 1, type: 'delivered', targetIds: Array.from({ length: 201 }, (_, i) => `msg_${String(i).padStart(8, '0')}`), createdAt: 99 })
		).toBeNull();
		expect(normalizeChatAudioMime('audio/mp4;codecs=mp4a.40.2')).toBe('audio/mp4');
		expect(normalizeChatAudioMime('audio/x-m4a')).toBe('audio/mp4');
		expect(normalizeChatAudioMime('audio/ogg;codecs=opus')).toBe('audio/ogg');
		expect(normalizeChatAudioMime('audio/webm;codecs=opus')).toBe('audio/webm');
		expect(normalizeChatAudioMime('video/mp4')).toBe('audio/webm');
	});

	it('accepts and validates reply references embedded in messages', () => {
		const base = { v: 1, type: 'message', id: 'msg_12345678', createdAt: 1234, text: 'sure', media: null };
		const reply = { id: 'msg_abcdefgh', sender: 'partner', preview: 'Earlier\nmessage', mediaKind: null };
		expect(parseChatPayload({ ...base, replyTo: reply })).toEqual({
			...base,
			replyTo: { id: 'msg_abcdefgh', sender: 'partner', preview: 'Earlier message', mediaKind: null }
		});
		expect(
			parseChatPayload({ ...base, replyTo: { id: 'msg_abcdefgh', sender: 'owner', preview: '', mediaKind: 'image' } })
		).toMatchObject({ replyTo: { id: 'msg_abcdefgh', sender: 'owner', preview: '', mediaKind: 'image' } });
		// Sticker replies carry no text snippet, only the `sticker` media kind fallback.
		expect(
			parseChatPayload({ ...base, replyTo: { id: 'msg_abcdefgh', sender: 'partner', preview: '', mediaKind: 'sticker' } })
		).toMatchObject({ replyTo: { id: 'msg_abcdefgh', sender: 'partner', preview: '', mediaKind: 'sticker' } });
		// No replyTo (or null) keeps the payload identical to older non-reply messages.
		expect(parseChatPayload(base)).toEqual(base);
		expect(parseChatPayload({ ...base, replyTo: null })).toEqual(base);

		expect(parseChatPayload({ ...base, replyTo: 'nope' })).toBeNull();
		expect(parseChatPayload({ ...base, replyTo: { ...reply, id: 'bad id!' } })).toBeNull();
		expect(parseChatPayload({ ...base, replyTo: { ...reply, id: base.id } })).toBeNull(); // cannot reply to itself
		expect(parseChatPayload({ ...base, replyTo: { ...reply, sender: 'third' } })).toBeNull();
		expect(parseChatPayload({ ...base, replyTo: { ...reply, mediaKind: 'file' } })).toBeNull();
		expect(parseChatPayload({ ...base, replyTo: { ...reply, preview: 42 } })).toBeNull();
		expect(
			parseChatPayload({ ...base, replyTo: { ...reply, preview: 'x'.repeat(CHAT_REPLY_PREVIEW_MAX + 1) } })
		).toBeNull();
		expect(parseChatPayload({ ...base, replyTo: { ...reply, preview: '   ', mediaKind: null } })).toBeNull();

		// Building a reply snapshot flattens whitespace, clips long text and labels media fallbacks.
		const built = buildChatReplyRef({
			id: 'msg_12345678',
			sender: 'owner',
			text: 'a\nb'.repeat(200),
			mediaKind: 'video'
		});
		expect(built.preview.length).toBeLessThanOrEqual(CHAT_REPLY_PREVIEW_MAX);
		expect(built.preview).not.toContain('\n');
		expect(built.preview.endsWith('…')).toBe(true);
		expect(built.mediaKind).toBe('video');
		expect(
			buildChatReplyRef({ id: 'msg_12345678', sender: 'partner', text: '  hi \n there ', mediaKind: null }).preview
		).toBe('hi there');
		expect(chatReplyFallback('image')).toBe('Photo');
		expect(chatReplyFallback('video')).toBe('Video');
		expect(chatReplyFallback('voice')).toBe('Voice message');
		expect(chatReplyFallback('sticker')).toBe('Sticker');
		expect(chatReplyFallback(null)).toBe('Message');
		expect(chatReplyFallback(null, 'silent')).toBe('Quiet note');
		expect(chatReplyFallback(null, 'notify')).toBe('Note');
		expect(chatReplyFallback(null, 'drawing')).toBe('Drawing');
		expect(chatReplyFallback(null, 'voice')).toBe('Voice message');
		expect(chatReplyFallback('video', 'picture')).toBe('Video');
		expect(chatReplyFallback('image', 'picture')).toBe('Photo');
	});

	it('builds and parses rich "Answer in chat" reply refs for sent messages and trips', () => {
		const base = { v: 1, type: 'message', id: 'msg_12345678', createdAt: 1234, text: 'love it', media: null };
		const clientId = '2a1f6c0e-6f24-4f0d-9f5e-33d5e8a1b2c3';
		const media = {
			id: 'med_1234567890',
			width: 10,
			height: 20,
			mime: 'image/jpeg',
			sizeBytes: 100,
			thumbUrl: '/api/v1/media/med_1234567890?variant=thumb',
			fullUrl: '/api/v1/media/med_1234567890',
			originalUrl: '/api/v1/media/med_1234567890?variant=original',
			durationMs: null,
			storageBytes: 120
		};
		const makeMessage = (overrides: Partial<Message> = {}): Message => ({
			seq: 42,
			clientId,
			sender: 'partner',
			kind: 'notify',
			body: '  Dinner\n is ready  ',
			media: null,
			preview: false,
			createdAt: '2026-12-29T20:30:00.000Z',
			readAt: null,
			location: null,
			favorite: false,
			likes: { owner: false, partner: false },
			...overrides
		});
		const noteMessage = makeMessage();
		const note = buildSentChatReplyRef(noteMessage);
		expect(note).toEqual({
			id: clientId,
			sender: 'partner',
			preview: 'Dinner is ready',
			mediaKind: null,
			sent: { seq: 42, kind: 'notify' },
			sentItem: { source: 'message', message: noteMessage }
		});
		// The new parser keeps the sent back-link + rich snapshot, and the ref still satisfies the
		// old quote rule (preview or mediaKind) so older Chat clients accept the message.
		expect(parseChatPayload({ ...base, replyTo: note })).toEqual({ ...base, replyTo: note });
		// The snapshot is a plain deep copy, never the caller's reactive object.
		expect(note.sentItem?.source === 'message' && note.sentItem.message).not.toBe(noteMessage);

		const drawing = buildSentChatReplyRef(
			makeMessage({
				seq: 43,
				sender: 'owner',
				kind: 'drawing',
				body: null,
				media: { ...media, mime: 'image/webp' }
			})
		);
		expect(drawing).toMatchObject({
			preview: 'Drawing',
			mediaKind: null,
			sent: { seq: 43, kind: 'drawing' },
			sentItem: { source: 'message', message: { kind: 'drawing', media: { mime: 'image/webp' } } }
		});
		const photo = buildSentChatReplyRef(
			makeMessage({ seq: 44, sender: 'owner', kind: 'picture', body: 'beach day', media })
		);
		expect(photo).toMatchObject({
			preview: 'beach day',
			mediaKind: 'image',
			sent: { seq: 44, kind: 'picture' },
			sentItem: { source: 'message', message: { media, body: 'beach day' } }
		});
		const video = buildSentChatReplyRef(
			makeMessage({
				seq: 45,
				kind: 'picture',
				body: null,
				media: { ...media, mime: 'video/mp4' }
			})
		);
		expect(video).toMatchObject({
			preview: '',
			mediaKind: 'video',
			sent: { seq: 45, kind: 'picture' },
			sentItem: { source: 'message', message: { media: { mime: 'video/mp4' } } }
		});
		const voice = buildSentChatReplyRef(
			makeMessage({
				seq: 46,
				kind: 'voice',
				body: null,
				media: { ...media, mime: 'audio/webm', durationMs: 5000 }
			})
		);
		expect(voice).toMatchObject({
			preview: '',
			mediaKind: 'voice',
			sent: { seq: 46, kind: 'voice' },
			sentItem: { source: 'message', message: { media: { mime: 'audio/webm', durationMs: 5000 } } }
		});
		const quiet = buildSentChatReplyRef(
			makeMessage({ seq: 47, sender: 'owner', kind: 'silent', body: 'just thinking of you' })
		);
		expect(quiet).toMatchObject({
			preview: 'just thinking of you',
			mediaKind: null,
			sent: { seq: 47, kind: 'silent' },
			sentItem: { source: 'message', message: { kind: 'silent' } }
		});

		// Trip photo/video quotes carry a rich snapshot with no legacy `sent` seq.
		const trip = { id: 'trip_abcdefgh', title: 'Lisbon weekend', kind: 'duo' as const };
		const tripImage: TripImage = {
			id: 'timg_abcdefgh',
			tripId: trip.id,
			media,
			addedBy: 'partner',
			location: { lat: 38.7223, lon: -9.1393, accuracyM: null, source: 'exif' },
			takenAt: '2026-12-20T10:00:00.000Z',
			createdAt: '2026-12-21T10:00:00.000Z',
			favorite: true,
			likes: { owner: false, partner: true }
		};
		const tripPhoto = buildTripChatReplyRef(trip, tripImage);
		expect(tripPhoto).toEqual({
			id: 'timg_abcdefgh',
			sender: 'partner',
			preview: 'Lisbon weekend',
			mediaKind: 'image',
			sentItem: {
				source: 'trip',
				trip: { id: trip.id, title: trip.title, kind: 'duo', image: tripImage }
			}
		});
		expect(tripPhoto.sent).toBeUndefined();
		expect(parseChatPayload({ ...base, replyTo: tripPhoto })).toEqual({ ...base, replyTo: tripPhoto });
		const tripVideo = buildTripChatReplyRef(trip, {
			...tripImage,
			id: 'timg_video1234',
			media: { ...media, mime: 'video/mp4' }
		});
		expect(tripVideo).toMatchObject({
			id: 'timg_video1234',
			preview: 'Lisbon weekend',
			mediaKind: 'video',
			sentItem: { source: 'trip', trip: { image: { media: { mime: 'video/mp4' } } } }
		});
		expect(parseChatPayload({ ...base, replyTo: tripVideo })).toEqual({ ...base, replyTo: tripVideo });

		// Malformed sent back-links are rejected rather than stored.
		expect(parseChatPayload({ ...base, replyTo: { ...note, sent: '42' } })).toBeNull();
		expect(parseChatPayload({ ...base, replyTo: { ...note, sent: { seq: 0, kind: 'notify' } } })).toBeNull();
		expect(parseChatPayload({ ...base, replyTo: { ...note, sent: { seq: 1.5, kind: 'notify' } } })).toBeNull();
		expect(parseChatPayload({ ...base, replyTo: { ...note, sent: { seq: 1, kind: 'spicy' } } })).toBeNull();
		// Malformed rich snapshots are rejected (the whole reply is dropped, never trusted).
		expect(parseChatPayload({ ...base, replyTo: { ...note, sentItem: 'note' } })).toBeNull();
		expect(
			parseChatPayload({ ...base, replyTo: { ...photo, sentItem: { source: 'message', message: 'photo' } } })
		).toBeNull();
		expect(
			parseChatPayload({
				...base,
				replyTo: {
					...photo,
					sentItem: {
						source: 'message',
						message: {
							...photo.sentItem.message,
							media: { ...media, originalUrl: 'javascript:alert(1)' }
						}
					}
				}
			})
		).toBeNull();
		expect(
			parseChatPayload({
				...base,
				replyTo: {
					...tripPhoto,
					sentItem: { source: 'trip', trip: { ...trip, image: { ...tripImage, tripId: 'trip_other123' } } }
				}
			})
		).toBeNull();
		expect(
			parseChatPayload({
				...base,
				replyTo: { ...tripPhoto, sentItem: { source: 'trip', trip: { ...trip, kind: 'group' } } }
			})
		).toBeNull();
		// Older reply refs without `sent`/`sentItem` are unchanged.
		expect(
			parseChatPayload({ ...base, replyTo: { id: 'msg_abcdefgh', sender: 'partner', preview: 'hi', mediaKind: null } })
		).toMatchObject({ replyTo: { id: 'msg_abcdefgh', preview: 'hi', mediaKind: null } });
	});

	it('accepts and validates album ids for grouped photo/video batches', () => {
		const image = {
			kind: 'image',
			mime: 'image/jpeg',
			width: 10,
			height: 20,
			durationMs: null,
			fullBlobId,
			thumbBlobId: null
		};
		const base = { v: 1, type: 'message', id: 'msg_12345678', createdAt: 1234, text: 'batch', media: image };
		expect(parseChatPayload({ ...base, albumId: 'album_12345678' })).toEqual({
			...base,
			albumId: 'album_12345678'
		});
		// Absent or null albumId keeps the payload identical to older single-message payloads.
		expect(parseChatPayload(base)).toEqual(base);
		expect(parseChatPayload({ ...base, albumId: null })).toEqual(base);
		// Videos can be grouped too, but only photos/videos can belong to an album.
		expect(
			parseChatPayload({
				...base,
				text: '',
				media: { ...image, kind: 'video', mime: 'video/mp4', thumbBlobId: posterBlobId },
				albumId: 'album_12345678'
			})
		).toMatchObject({ albumId: 'album_12345678' });
		expect(parseChatPayload({ ...base, albumId: 'bad id!' })).toBeNull();
		expect(parseChatPayload({ ...base, albumId: 42 })).toBeNull();
		expect(
			parseChatPayload({ v: 1, type: 'message', id: 'msg_12345678', createdAt: 1234, text: 'hi', media: null, albumId: 'album_12345678' })
		).toBeNull();
		expect(
			parseChatPayload({
				...base,
				text: '',
				media: { kind: 'voice', mime: 'audio/webm', width: 0, height: 0, durationMs: 5000, fullBlobId, thumbBlobId: null },
				albumId: 'album_12345678'
			})
		).toBeNull();
	});

	it('accepts edit/delete mutation payloads and rejects malformed ones', () => {
		const edit = { v: 1, type: 'edit', targetId: 'msg_12345678', text: 'fixed text', createdAt: 99 };
		expect(parseChatPayload(edit)).toEqual(edit);
		// Empty text is allowed at the wire level so a media caption can be cleared (the apply helper
		// rejects it for text-only messages, where the target is known).
		expect(parseChatPayload({ ...edit, text: '' })).toEqual({ ...edit, text: '' });
		expect(parseChatPayload({ ...edit, extra: 'ignored' })).toEqual(edit);
		const del = { v: 1, type: 'delete', targetId: 'msg_12345678', createdAt: 99 };
		expect(parseChatPayload(del)).toEqual(del);
		expect(parseChatPayload({ ...del, extra: 'ignored' })).toEqual(del);

		expect(parseChatPayload({ ...edit, targetId: 'bad id!' })).toBeNull();
		expect(parseChatPayload({ ...edit, targetId: 42 })).toBeNull();
		expect(parseChatPayload({ ...edit, text: 42 })).toBeNull();
		expect(parseChatPayload({ ...edit, text: undefined })).toBeNull();
		expect(parseChatPayload({ ...edit, text: 'x'.repeat(LIMITS.chatMaxTextLength + 1) })).toBeNull();
		expect(parseChatPayload({ ...edit, createdAt: 0 })).toBeNull();
		expect(parseChatPayload({ ...del, targetId: 'bad id!' })).toBeNull();
		expect(parseChatPayload({ ...del, createdAt: -5 })).toBeNull();
		expect(parseChatPayload({ v: 2, type: 'delete', targetId: 'msg_12345678', createdAt: 99 })).toBeNull();
	});

	it('applies edits with last-write-wins + stable tie-breaking and allows clearing a caption', () => {
		const base: ChatLocalMessage = {
			id: 'msg_12345678',
			createdAt: 1000,
			sender: 'owner',
			text: 'hello',
			media: null,
			reactions: { owner: '❤️', partner: '😂' },
			status: 'sent'
		};
		const edit = (text: string, createdAt: number, targetId = base.id): ChatMessageMutation => ({
			v: 1,
			type: 'edit',
			targetId,
			text,
			createdAt
		});

		const first = applyChatMutation(base, edit('fixed', 2000), 'edit-a');
		expect(first.changed).toBe(true);
		expect(first.message).toMatchObject({ text: 'fixed', editedAt: 2000, editId: 'edit-a' });
		expect(first.message.deletedAt).toBeUndefined();
		// The original record is not mutated.
		expect(base.text).toBe('hello');
		expect(base.editedAt).toBeUndefined();

		// Stale edit (older timestamp) is ignored.
		const stale = applyChatMutation(first.message, edit('older', 1500), 'edit-z');
		expect(stale.changed).toBe(false);
		expect(stale.message).toBe(first.message);
		// Newer timestamp wins.
		const newer = applyChatMutation(first.message, edit('newer', 3000), 'edit-b');
		expect(newer.message).toMatchObject({ text: 'newer', editedAt: 3000, editId: 'edit-b' });
		// Equal timestamp: envelope id breaks the tie, so arrival order does not matter.
		const forward = applyChatMutation(
			applyChatMutation(base, edit('from A', 3000), 'edit-a').message,
			edit('from B', 3000),
			'edit-b'
		);
		const backward = applyChatMutation(
			applyChatMutation(base, edit('from B', 3000), 'edit-b').message,
			edit('from A', 3000),
			'edit-a'
		);
		expect(forward.changed).toBe(true);
		expect(backward.changed).toBe(false);
		expect(forward.message.text).toBe('from B');
		expect(backward.message.text).toBe('from B');
		expect(forward.message.editId).toBe(backward.message.editId);

		// Empty text cannot replace a text-only message.
		for (const blank of ['', '   \n ']) {
			const rejected = applyChatMutation(first.message, edit(blank, 4000), 'edit-c');
			expect(rejected.changed).toBe(false);
			expect(rejected.message.text).toBe('fixed');
		}
		// Wrong target id is ignored.
		expect(applyChatMutation(first.message, edit('nope', 4000, 'msg_abcdefgh'), 'edit-d').changed).toBe(false);

		// Media messages can clear their caption; media/album/reply metadata survives an edit.
		const media: ChatLocalMessage = {
			...base,
			text: 'old caption',
			media: { kind: 'image', mime: 'image/jpeg', width: 10, height: 20, durationMs: null, posterMime: null },
			albumId: 'album_12345678',
			replyTo: { id: 'msg_abcdefgh', sender: 'partner', preview: 'earlier', mediaKind: null }
		};
		const cleared = applyChatMutation(media, edit('', 5000), 'edit-e');
		expect(cleared.changed).toBe(true);
		expect(cleared.message).toMatchObject({
			text: '',
			editedAt: 5000,
			albumId: 'album_12345678',
			media: { kind: 'image', mime: 'image/jpeg' },
			replyTo: { id: 'msg_abcdefgh' }
		});
		const recaptioned = applyChatMutation(cleared.message, edit('new caption', 6000), 'edit-f');
		expect(recaptioned.message.text).toBe('new caption');
	});

	it('soft-deletes to a tombstone that strips content and is terminal (delete wins over edits)', () => {
		const base: ChatLocalMessage = {
			id: 'msg_12345678',
			createdAt: 1000,
			sender: 'partner',
			text: 'to be removed',
			media: { kind: 'video', mime: 'video/mp4', width: 320, height: 180, durationMs: 1500, posterMime: 'image/jpeg' },
			reactions: { owner: '❤️', partner: '🔥' },
			replyTo: { id: 'msg_abcdefgh', sender: 'owner', preview: 'reply quote', mediaKind: 'image' },
			albumId: 'album_12345678',
			editedAt: 1100,
			editId: 'edit-old'
		};
		const edited = applyChatMutation(
			base,
			{ v: 1, type: 'edit', targetId: base.id, text: 'edited text', createdAt: 2000 },
			'edit-a'
		).message;
		const deleted = applyChatMutation(
			edited,
			{ v: 1, type: 'delete', targetId: base.id, createdAt: 3000 },
			'delete-a'
		);
		expect(deleted.changed).toBe(true);
		expect(deleted.message).toMatchObject({
			id: base.id,
			createdAt: 1000,
			sender: 'partner',
			text: '',
			media: null,
			reactions: { owner: null, partner: null },
			replyTo: null,
			deletedAt: 3000
		});
		expect(deleted.message.albumId).toBeUndefined();
		expect(deleted.message.editedAt).toBeUndefined();
		expect(deleted.message.editId).toBeUndefined();
		expect(CHAT_DELETED_TEXT).toBe('Message deleted');

		// Tombstones reject late or concurrent edits, even with a newer timestamp.
		const afterDeleteEdit = applyChatMutation(
			deleted.message,
			{ v: 1, type: 'edit', targetId: base.id, text: 'revive?', createdAt: 9999 },
			'edit-z'
		);
		expect(afterDeleteEdit.changed).toBe(false);
		expect(afterDeleteEdit.message).toBe(deleted.message);

		// A newer delete timestamp updates the tombstone; an older/equal one is ignored.
		expect(
			applyChatMutation(deleted.message, { v: 1, type: 'delete', targetId: base.id, createdAt: 2500 }).changed
		).toBe(false);
		const laterDelete = applyChatMutation(deleted.message, {
			v: 1,
			type: 'delete',
			targetId: base.id,
			createdAt: 3500
		});
		expect(laterDelete.changed).toBe(true);
		expect(laterDelete.message.deletedAt).toBe(3500);

		// Delete and a newer edit applied in either order converge on the tombstone.
		const editPayload: ChatMessageMutation = {
			v: 1,
			type: 'edit',
			targetId: base.id,
			text: 'concurrent edit',
			createdAt: 5000
		};
		const deletePayload: ChatMessageMutation = { v: 1, type: 'delete', targetId: base.id, createdAt: 4000 };
		const editThenDelete = applyChatMutation(applyChatMutation(base, editPayload, 'edit-c').message, deletePayload);
		const deleteThenEdit = applyChatMutation(applyChatMutation(base, deletePayload).message, editPayload, 'edit-c');
		expect(editThenDelete.message.deletedAt).toBe(4000);
		expect(deleteThenEdit.message.deletedAt).toBe(4000);
		expect(editThenDelete.message.text).toBe('');
		expect(deleteThenEdit.message.text).toBe('');
		expect(editThenDelete.message.media).toBeNull();
		expect(deleteThenEdit.message.media).toBeNull();
		expect(applyChatMutation(base, { ...deletePayload, targetId: 'msg_abcdefgh' }).changed).toBe(false);
	});

	it('accepts static WebP sticker media in chat messages (no caption, no poster, no album)', () => {
		const base = {
			v: 1,
			type: 'message',
			id: 'msg_12345678',
			createdAt: 1234,
			text: '',
			media: {
				kind: 'sticker',
				mime: 'IMAGE/WEBP',
				width: 512,
				height: 384,
				durationMs: null,
				fullBlobId,
				thumbBlobId: null
			}
		};
		const sticker = parseChatPayload(base);
		expect(sticker).toEqual({
			...base,
			media: { ...base.media, mime: 'image/webp', durationMs: null }
		});
		expect(buildChatNotifyLine('', 'sticker')).toBe('🧩 Sticker');
		// Sticker messages still need a valid encrypted media reference; other image types and
		// poster/album variants are rejected so receivers only render static WebP stickers.
		expect(parseChatPayload({ ...base, media: { ...base.media, mime: 'image/jpeg' } })).toBeNull();
		expect(parseChatPayload({ ...base, media: { ...base.media, mime: 'image/gif' } })).toBeNull();
		expect(parseChatPayload({ ...base, media: { ...base.media, width: 0 } })).toBeNull();
		expect(parseChatPayload({ ...base, media: { ...base.media, height: 0 } })).toBeNull();
		expect(parseChatPayload({ ...base, media: { ...base.media, thumbBlobId: posterBlobId } })).toBeNull();
		expect(parseChatPayload({ ...base, albumId: 'album_12345678' })).toBeNull();
		expect(
			parseChatPayload({ ...base, media: { ...base.media, durationMs: 5000 } })
		).toMatchObject({ media: { kind: 'sticker', durationMs: null } });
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

	it('validates encrypted notification previews and presence payloads', async () => {
		const ciphertext = fakeCipher(80).toString('base64');
		const preview = fakeCipher(120, 3).toString('base64');
		expect(ChatEnvelopeCreateSchema.safeParse({ id: 'msg_12345678', ciphertext, preview }).success).toBe(true);
		expect(ChatEnvelopeCreateSchema.safeParse({ id: 'msg_12345678', ciphertext, preview: 'short' }).success).toBe(false);
		expect(ChatEnvelopeCreateSchema.safeParse({ id: 'msg_12345678', ciphertext, preview: 'not base64!!!!' }).success).toBe(false);
		expect(
			ChatEnvelopeCreateSchema.safeParse({
				id: 'msg_12345678',
				ciphertext,
				preview: fakeCipher(LIMITS.chatNotifyPreviewMaxBytes + 1).toString('base64')
			}).success
		).toBe(false);
		expect(ChatPresenceSchema.safeParse({ active: true }).success).toBe(true);
		expect(ChatPresenceSchema.safeParse({ active: false }).success).toBe(true);
		expect(ChatPresenceSchema.safeParse({}).success).toBe(false);
		expect(ChatPresenceSchema.safeParse({ active: 'yes' }).success).toBe(false);

		await expectApiError(
			() => chat.createChatEnvelope(partner, { id: envId(90), ciphertext: fakeCipher(80), preview: 'short' }),
			400,
			'validation_error'
		);
		await expectApiError(
			() =>
				chat.createChatEnvelope(partner, {
					id: envId(90),
					ciphertext: fakeCipher(80),
					preview: fakeCipher(LIMITS.chatNotifyPreviewMaxBytes + 1).toString('base64')
				}),
			400,
			'validation_error'
		);
		const accepted = await chat.createChatEnvelope(partner, {
			id: envId(90),
			ciphertext: fakeCipher(80),
			preview
		});
		expect(accepted.replayed).toBe(false);
	});
});

describe('chat notification previews', () => {
	it('builds one flattened, clipped line per message', () => {
		expect(buildChatNotifyLine('Hello there', null)).toBe('Hello there');
		expect(buildChatNotifyLine('line one\nline two', null)).toBe('line one line two');
		expect(buildChatNotifyLine('   ', null)).toBe('New message');
		expect(buildChatNotifyLine('a'.repeat(200), null)).toHaveLength(90);
		expect(buildChatNotifyLine('a'.repeat(200), null).endsWith('…')).toBe(true);
		expect(buildChatNotifyLine('', 'image')).toBe('📷 Photo');
		expect(buildChatNotifyLine('sunset', 'image')).toBe('📷 Photo — sunset');
		expect(buildChatNotifyLine('clip\ncaption', 'video')).toBe('🎥 Video — clip caption');
		expect(buildChatNotifyLine('', 'voice')).toBe('🎤 Voice message');
	});

	it('appends lines to the existing notification, starts fresh when it is gone, and keeps the newest lines', () => {
		expect(mergeChatNotificationBody('', ['first'])).toBe('first');
		expect(mergeChatNotificationBody(null, ['first'])).toBe('first');
		expect(mergeChatNotificationBody(undefined, ['first'])).toBe('first');
		expect(mergeChatNotificationBody('first', ['second'])).toBe('first\nsecond');
		expect(mergeChatNotificationBody('first\nsecond', ['third', 'fourth'])).toBe('first\nsecond\nthird\nfourth');
		expect(mergeChatNotificationBody('old one\nold two', ['line\nwith break'])).toBe(
			'old one\nold two\nline with break'
		);
		expect(mergeChatNotificationBody('', ['a', 'b', 'c'], 2)).toBe('b\nc');
		expect(mergeChatNotificationBody('a\nb', ['c', 'd'], 3)).toBe('b\nc\nd');
		expect(mergeChatNotificationBody('  ', [])).toBe('');
	});

	it('derives a dedicated one-way Chat key (non-extractable, separate from Spicy/CEK/notify keys)', async () => {
		const cek = crypto.getRandomValues(new Uint8Array(SPICY_CEK_BYTES));
		const chatKeyA = await deriveChatKey(cek);
		const chatKeyB = await deriveChatKey(cek);
		expect(chatKeyA).toBeInstanceOf(CryptoKey);
		expect(chatKeyA.extractable).toBe(false);
		expect(chatKeyA !== chatKeyB).toBe(true);

		// Both devices deriving from the same vault CEK can read each other's Chat ciphertext.
		const cipher = await encryptString(chatKeyA, 'chat message');
		expect(await decryptString(chatKeyB, cipher)).toBe('chat message');

		// A Chat key from another vault cannot read it.
		const other = await deriveChatKey(crypto.getRandomValues(new Uint8Array(SPICY_CEK_BYTES)));
		await expect(decryptString(other, cipher)).rejects.toThrow();

		// One-way separation: the Chat key cannot decrypt Spicy content (CEK) or notification previews.
		const contentKey = await importCek(cek);
		await expect(decryptString(chatKeyA, await encryptString(contentKey, 'spicy secret'))).rejects.toThrow();
		const notify = await deriveChatNotifyKey(cek);
		await expect(decryptString(chatKeyA, await encryptString(notify.key, 'preview'))).rejects.toThrow();
		await expect(deriveChatKey(new Uint8Array(16))).rejects.toThrow();
	});

	it('derives a one-way notification subkey from the content key', async () => {
		const cek = crypto.getRandomValues(new Uint8Array(SPICY_CEK_BYTES));
		const first = await deriveChatNotifyKey(cek);
		const second = await deriveChatNotifyKey(cek);
		expect(first.raw).toHaveLength(32);
		expect(Array.from(first.raw)).toEqual(Array.from(second.raw));
		expect(bytesToBase64(first.raw)).not.toBe(bytesToBase64(cek));

		const cipher = await encryptString(first.key, 'a preview line');
		expect(await decryptString(second.key, cipher)).toBe('a preview line');

		// A key derived from a different content key cannot read the preview.
		const other = await deriveChatNotifyKey(crypto.getRandomValues(new Uint8Array(SPICY_CEK_BYTES)));
		await expect(decryptString(other.key, cipher)).rejects.toThrow();

		// The notification subkey cannot decrypt content encrypted with the content key.
		const contentKey = await importCek(cek);
		const content = await encryptString(contentKey, 'chat secret');
		await expect(decryptString(first.key, content)).rejects.toThrow();

		await expect(deriveChatNotifyKey(new Uint8Array(16))).rejects.toThrow();
	});
});

describe('chat push relay', () => {
	it('enqueues encrypted-preview pushes, skips/cancels them while the partner has Chat open, and expires presence', async () => {
		const push = await import('../src/lib/server/services/push.ts');
		const presence = await import('../src/lib/server/services/chat-presence.ts');
		const previousPush = config.pushEnabled;
		config.pushEnabled = true;
		const now = Date.now();
		const made: string[] = [];
		const addSub = (id: string, userId: string, deviceId: string) => {
			db()
				.prepare(
					`INSERT INTO push_subscriptions (id, device_id, user_id, endpoint, p256dh, auth, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
				)
				.run(id, deviceId, userId, `https://push.example/${id}`, 'p256dh-test', 'auth-test', now, now);
			made.push(id);
		};
		const jobsFor = () =>
			db()
				.prepare(
					`SELECT j.id, j.status, j.last_error, j.hint_json
					 FROM push_jobs j WHERE j.subscription_id IN (${made.map(() => '?').join(',')}) ORDER BY j.id`
				)
				.all(...made) as Array<{
				id: number;
				status: string;
				last_error: string | null;
				hint_json: string;
			}>;
		const preview = fakeCipher(140, 2).toString('base64');
		try {
			presence.clearChatPresence();
			addSub('ps_chat_partner_1', 'usr_partner', partner.device.id);
			addSub('ps_chat_partner_2', 'usr_partner', partner.device.id);
			addSub('ps_chat_owner_1', 'usr_owner', owner1.device.id);

			// Owner sends a message envelope with a preview → one job per partner subscription.
			await chat.createChatEnvelope(owner1, { id: envId(70), ciphertext: fakeCipher(80), preview });
			let jobs = jobsFor();
			expect(jobs).toHaveLength(2);
			for (const job of jobs) {
				expect(job.status).toBe('pending');
				expect(JSON.parse(job.hint_json)).toEqual({
					v: 1,
					type: 'chat',
					title: 'Alex',
					previews: [preview],
					tag: CHAT_NOTIFY_TAG,
					url: '/chat'
				});
				// The queued hint carries only the opaque preview, never message plaintext.
				expect(job.hint_json).not.toContain('message text');
			}

			// Reactions / read receipts carry no preview → no notification.
			await chat.createChatEnvelope(owner1, { id: envId(71), ciphertext: fakeCipher(80) });
			expect(jobsFor()).toHaveLength(2);

			// Partner has Chat open on one device → the message creates no jobs for them.
			presence.setChatPresence('usr_partner', 'dev_open_a', true, now);
			await chat.createChatEnvelope(owner1, { id: envId(72), ciphertext: fakeCipher(80), preview });
			expect(jobsFor()).toHaveLength(2);

			// Multiple devices: hiding one device does not clear another active one.
			presence.setChatPresence('usr_partner', 'dev_open_b', true, now);
			presence.setChatPresence('usr_partner', 'dev_open_a', false, now);
			expect(presence.isChatPresenceActive('usr_partner', now + 1000)).toBe(true);
			// Presence expires 20 s after the last ping.
			expect(presence.isChatPresenceActive('usr_partner', now + LIMITS.chatPresenceTtlMs + 1)).toBe(false);
			expect(presence.isChatPresenceActive('usr_partner', now + 2000)).toBe(false);

			// Opening Chat cancels queued chat pushes for that user.
			presence.setChatPresence('usr_partner', 'dev_open_b', true, now + 2000);
			expect(push.cancelPendingChatPushesForUser('usr_partner')).toBe(2);
			expect(push.cancelPendingChatPushesForUser('usr_partner')).toBe(0);
			expect(jobsFor().map((job) => [job.status, job.last_error])).toEqual([
				['cancelled', 'chat_active'],
				['cancelled', 'chat_active']
			]);

			// A queued chat push is skipped if the recipient opens Chat before it is sent.
			presence.setChatPresence('usr_partner', 'dev_open_b', false, now + 3000);
			await chat.createChatEnvelope(owner1, { id: envId(73), ciphertext: fakeCipher(80), preview }, now + 3000);
			expect(jobsFor()).toHaveLength(4);
			presence.setChatPresence('usr_partner', 'dev_open_b', true, now + 3000);
			await push.processPushJobs(now + 5000);
			expect(jobsFor().slice(2).map((job) => [job.status, job.last_error])).toEqual([
				['cancelled', 'chat_active'],
				['cancelled', 'chat_active']
			]);

			// Once the presence is stale/away, the next message notifies again.
			await chat.createChatEnvelope(
				owner1,
				{ id: envId(74), ciphertext: fakeCipher(80), preview },
				now + LIMITS.chatPresenceTtlMs + 5000
			);
			jobs = jobsFor();
			expect(jobs).toHaveLength(6);
			expect(jobs.slice(4).every((job) => job.status === 'pending')).toBe(true);
		} finally {
			config.pushEnabled = previousPush;
			presence.clearChatPresence();
			for (const id of made) {
				db().prepare('DELETE FROM push_jobs WHERE subscription_id = ?').run(id);
				db().prepare('DELETE FROM push_subscriptions WHERE id = ?').run(id);
			}
		}
	});
});

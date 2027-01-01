import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { authFor, makeClientId, seedPair } from './helpers.ts';
import type { Message, MessageKind } from '../src/lib/shared/types.ts';

let messages: typeof import('../src/lib/server/services/messages.ts');
let media: typeof import('../src/lib/server/services/media.ts');
let home: typeof import('../src/lib/shared/home.ts');
let countdown: typeof import('../src/lib/shared/countdown.ts');

beforeAll(async () => {
	seedPair('Alex', 'Sam');
	messages = await import('../src/lib/server/services/messages.ts');
	media = await import('../src/lib/server/services/media.ts');
	home = await import('../src/lib/shared/home.ts');
	countdown = await import('../src/lib/shared/countdown.ts');
});

function fakeMessage(seq: number, kind: MessageKind, mime: string | null, extra: Partial<Message> = {}): Message {
	return {
		seq,
		clientId: `client-${seq}`,
		sender: 'owner',
		kind,
		body: null,
		media: mime
			? {
					id: `med_${seq}`,
					width: 64,
					height: 48,
					mime,
					sizeBytes: 100,
					thumbUrl: `/api/v1/media/med_${seq}?variant=thumb`,
					fullUrl: `/api/v1/media/med_${seq}`,
					originalUrl: `/api/v1/media/med_${seq}`,
					durationMs: null,
					storageBytes: 120
				}
			: null,
		preview: false,
		createdAt: new Date(1_800_000_000_000 + seq * 1000).toISOString(),
		readAt: null,
		location: null,
		favorite: false,
		likes: { owner: false, partner: false },
		...extra
	};
}

let pngSeed = 0;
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

function fakeMp4(extra = 64): Buffer {
	const header = Buffer.alloc(24);
	header.writeUInt32BE(24, 0);
	header.write('ftyp', 4, 'latin1');
	header.write('isom', 8, 'latin1');
	header.write('isommp41', 16, 'latin1');
	return Buffer.concat([header, Buffer.alloc(extra, 7)]);
}

function fakeWebm(extra = 0): Buffer {
	return Buffer.concat([
		Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
		Buffer.alloc(16, 1),
		Buffer.from('webm'),
		Buffer.alloc(16 + extra, 2)
	]);
}

describe('Home shared helpers', () => {
	it('lists the widgets in the required order (modular registry)', () => {
		expect(home.HOME_WIDGETS.map((widget) => widget.id)).toEqual([
			'last-media',
			'mini-game',
			'flights',
			'status-map',
			'countdown',
			'messages'
		]);
		expect(home.HOME_MESSAGE_LIMIT).toBe(20);
	});

	it('recentInteractions keeps only the newest 20, newest first, without mutating the input', () => {
		const all = Array.from({ length: 25 }, (_, index) => fakeMessage(index + 1, 'notify', null));
		const shuffled = [all[4], all[24], all[0], ...all.slice(1, 24)];
		const recent = home.recentInteractions(shuffled);
		expect(recent).toHaveLength(20);
		expect(recent.map((message) => message.seq)).toEqual(
			Array.from({ length: 20 }, (_, index) => 25 - index)
		);
		// The input keeps its original order and length.
		expect(shuffled[0].seq).toBe(5);
		expect(home.recentInteractions(all, 3).map((message) => message.seq)).toEqual([25, 24, 23]);
		expect(home.recentInteractions([])).toEqual([]);
		expect(home.recentInteractions(all, 0)).toEqual([]);
	});

	it('recognises image and video messages only (not voice notes or text)', () => {
		expect(home.isImageOrVideoMessage(fakeMessage(1, 'picture', 'image/jpeg'))).toBe(true);
		expect(home.isImageOrVideoMessage(fakeMessage(2, 'picture', 'image/webp'))).toBe(true);
		expect(home.isImageOrVideoMessage(fakeMessage(3, 'picture', 'video/mp4'))).toBe(true);
		expect(home.isImageOrVideoMessage(fakeMessage(4, 'drawing', 'image/png'))).toBe(true);
		expect(home.isImageOrVideoMessage(fakeMessage(5, 'voice', 'audio/webm'))).toBe(false);
		expect(home.isImageOrVideoMessage(fakeMessage(6, 'picture', 'audio/webm'))).toBe(false);
		expect(home.isImageOrVideoMessage(fakeMessage(7, 'notify', null))).toBe(false);
		expect(home.isImageOrVideoMessage(fakeMessage(8, 'silent', 'image/jpeg'))).toBe(false);
		expect(home.isImageOrVideoMessage(fakeMessage(9, 'picture', null))).toBe(false);
	});

	it('latestMediaMessage picks the highest-seq image/video regardless of array order', () => {
		const list = [
			fakeMessage(10, 'notify', null),
			fakeMessage(8, 'picture', 'image/jpeg'),
			fakeMessage(14, 'voice', 'audio/webm'),
			fakeMessage(12, 'picture', 'video/mp4'),
			fakeMessage(9, 'drawing', 'image/png')
		];
		expect(home.latestMediaMessage(list)?.seq).toBe(12);
		expect(home.latestMediaMessage([fakeMessage(1, 'voice', 'audio/webm'), fakeMessage(2, 'notify', null)])).toBeNull();
		expect(home.latestMediaMessage([])).toBeNull();
	});

	it('formats the compact countdown line for the collapsed widget', () => {
		const base = new Date(2027, 0, 15, 10, 0, 0).getTime();
		expect(countdown.formatCountdownCompact(countdown.countdownBetween(base, base - 1))).toBe("It's time! 🎉");
		// Seconds only.
		expect(countdown.formatCountdownCompact(countdown.countdownBetween(base, base + 9_000))).toBe('9s');
		// Minutes + seconds.
		expect(countdown.formatCountdownCompact(countdown.countdownBetween(base, base + (5 * 60 + 9) * 1000))).toBe('5m 9s');
		// Hours + minutes + seconds.
		expect(
			countdown.formatCountdownCompact(countdown.countdownBetween(base, base + ((2 * 60 + 3) * 60 + 4) * 1000))
		).toBe('2h 3m 4s');
		// Days + hours + minutes + seconds (fixed 48 h window is two local days, barring DST).
		const twoDays = new Date(2027, 0, 17, 10, 0, 0).getTime();
		expect(countdown.formatCountdownCompact(countdown.countdownBetween(base, twoDays + (4 * 3600 + 12 * 60 + 5) * 1000))).toBe(
			'2d 4h 12m 5s'
		);
		// Calendar months/years use the abbreviated year/month suffixes.
		const far = new Date(2028, 2, 20, 13, 0, 0).getTime();
		expect(countdown.formatCountdownCompact(countdown.countdownBetween(base, far))).toBe('1y 2mo 5d 3h');
	});
});

describe('latest media endpoint data (newest image or video sent)', () => {
	it('is null until a picture, video or drawing exists — even when text and voice were sent', async () => {
		expect(messages.getLatestMediaMessage('owner')).toBeNull();
		expect(messages.getLatestMediaMessage('partner')).toBeNull();

		const owner = authFor('owner');
		const partner = authFor('partner');

		messages.createMessage(partner, { clientId: makeClientId(), kind: 'notify', body: 'hi' });
		const voice = await media.createVoiceMediaFromUpload(fakeWebm(8), 1500, partner.user.id);
		messages.createMessage(partner, { clientId: makeClientId(), kind: 'voice', mediaId: voice.id });
		// Voice and text never count as the last image/video.
		expect(messages.getLatestMediaMessage('owner')).toBeNull();

		// 1) a photo
		const photoUpload = await media.createMediaFromUpload(await tinyPng(), partner.user.id);
		const photo = messages.createMessage(partner, {
			clientId: makeClientId(),
			kind: 'picture',
			mediaId: photoUpload.id,
			body: 'first photo'
		}).message;
		expect(messages.getLatestMediaMessage('owner')?.seq).toBe(photo.seq);

		// 2) a video replaces the photo as the newest image/video
		const videoUpload = await media.createVideoMediaFromUpload(fakeMp4(96), await tinyPng(), partner.user.id);
		const video = messages.createMessage(partner, {
			clientId: makeClientId(),
			kind: 'picture',
			mediaId: videoUpload.id,
			body: 'clip'
		}).message;
		expect(messages.getLatestMediaMessage('owner')).toMatchObject({
			seq: video.seq,
			kind: 'picture',
			body: 'clip',
			media: { id: videoUpload.id, mime: 'video/mp4' }
		});

		// 3) newer text + voice messages do NOT hide the video
		messages.createMessage(owner, { clientId: makeClientId(), kind: 'notify', body: 'after the clip' });
		const laterVoice = await media.createVoiceMediaFromUpload(fakeWebm(12), 900, owner.user.id);
		messages.createMessage(owner, { clientId: makeClientId(), kind: 'voice', mediaId: laterVoice.id });
		expect(messages.getLatestMediaMessage('owner')?.seq).toBe(video.seq);
		expect(messages.getLatestMediaMessage('partner')?.seq).toBe(video.seq);

		// 4) a drawing counts as an image too
		const drawingUpload = await media.createMediaFromUpload(await tinyPng(), owner.user.id);
		const drawing = messages.createMessage(owner, {
			clientId: makeClientId(),
			kind: 'drawing',
			mediaId: drawingUpload.id
		}).message;
		expect(messages.getLatestMediaMessage('owner')).toMatchObject({
			seq: drawing.seq,
			kind: 'drawing',
			sender: 'owner'
		});

		// 5) likes are reported for the viewer + the item carries both people's likes
		messages.setMessageFavorite(owner, drawing.seq, true);
		expect(messages.getLatestMediaMessage('owner')?.favorite).toBe(true);
		expect(messages.getLatestMediaMessage('partner')?.favorite).toBe(false);
		expect(messages.getLatestMediaMessage('partner')?.likes).toEqual({ owner: true, partner: false });

		// 6) deleting the newest visual falls back to the previous image/video
		await messages.deleteMessage(owner, drawing.seq);
		expect(messages.getLatestMediaMessage('owner')?.seq).toBe(video.seq);
		await messages.deleteMessage(owner, video.seq);
		expect(messages.getLatestMediaMessage('owner')?.seq).toBe(photo.seq);
	});

	it('caps the shared thread query to the newest 20 when asked (Home window)', () => {
		const partner = authFor('partner');
		for (let i = 0; i < 25; i += 1) {
			messages.createMessage(partner, { clientId: makeClientId(), kind: 'notify', body: `n${i}` });
		}
		const page = messages.listMessages(authFor('owner'), { limit: home.HOME_MESSAGE_LIMIT });
		expect(page.messages).toHaveLength(20);
		expect(page.hasMore).toBe(true);
		const recent = home.recentInteractions(page.messages);
		expect(recent).toHaveLength(20);
		// The newest page is ordered oldest → newest by the API; recentInteractions turns it newest-first.
		expect(recent[0].seq).toBeGreaterThan(recent[19].seq);
	});
});

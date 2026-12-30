import { describe, expect, it } from 'vitest';
import {
	chatEntryStatus,
	chatMessageIsPending,
	chatPendingActionLabel,
	chatStatusLabel,
	type ChatMessageStatus
} from '../src/lib/shared/chat.ts';
import {
	cacheEntryKey,
	defineCache,
	isEntryStale,
	pickEvictionKeys
} from '../src/lib/shared/cache.ts';
import {
	imageCacheUrls,
	isCacheableImageMessage,
	isQueueableSendStatus,
	shortQueueSummary,
	timelineWindowLimit
} from '../src/lib/shared/offline.ts';
import { LIMITS } from '../src/lib/shared/constants.ts';
import type { Message, MessageMedia } from '../src/lib/shared/types.ts';

function media(mime: string, id = 'm1'): MessageMedia {
	return {
		id,
		width: 100,
		height: 80,
		mime,
		sizeBytes: 1000,
		thumbUrl: `/api/v1/media/${id}/thumb`,
		fullUrl: `/api/v1/media/${id}/full`,
		originalUrl: `/api/v1/media/${id}/original`,
		durationMs: null,
		storageBytes: 1200
	};
}

function message(
	seq: number,
	kind: Message['kind'],
	messageMedia: MessageMedia | null,
	sender: Message['sender'] = 'owner'
): Message {
	return {
		seq,
		clientId: `c${seq}`,
		sender,
		kind,
		body: null,
		media: messageMedia,
		preview: true,
		createdAt: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
		readAt: null,
		location: null,
		favorite: false,
		likes: { owner: false, partner: false }
	};
}

describe('offline cache geometry', () => {
	it('uses the configured timeline window as N, clamped to the settings range', () => {
		expect(timelineWindowLimit(undefined)).toBe(LIMITS.timelineWindowDefault);
		expect(timelineWindowLimit('50')).toBe(LIMITS.timelineWindowDefault);
		expect(timelineWindowLimit(1)).toBe(LIMITS.timelineWindowMin);
		expect(timelineWindowLimit(999)).toBe(LIMITS.timelineWindowMax);
		expect(timelineWindowLimit(73.4)).toBe(73);
	});

	it('only treats sent pictures and drawings with image media as cacheable images', () => {
		expect(isCacheableImageMessage(message(1, 'picture', media('image/jpeg')))).toBe(true);
		expect(isCacheableImageMessage(message(2, 'drawing', media('image/png', 'd1')))).toBe(true);
		// Videos keep their original bytes on the server and are not downloaded locally.
		expect(isCacheableImageMessage(message(3, 'picture', media('video/mp4', 'v1')))).toBe(false);
		expect(isCacheableImageMessage(message(4, 'voice', media('audio/webm', 'a1')))).toBe(false);
		expect(isCacheableImageMessage(message(5, 'picture', null))).toBe(false);
		expect(isCacheableImageMessage(message(6, 'notify', media('image/jpeg', 'n1')))).toBe(false);
	});

	it('selects full + thumb URLs for the newest N images, skipping videos/voice and deduping extras', () => {
		const messages: Message[] = [
			message(9, 'picture', media('video/mp4', 'video9')),
			message(8, 'picture', media('image/jpeg', 'img8')),
			message(7, 'voice', media('audio/mp4', 'voice7')),
			message(6, 'drawing', media('image/png', 'draw6')),
			message(5, 'picture', media('image/jpeg', 'img5')),
			message(4, 'picture', media('image/webp', 'img4'))
		];
		expect(imageCacheUrls(messages, 2)).toEqual([
			'/api/v1/media/img8/full',
			'/api/v1/media/img8/thumb',
			'/api/v1/media/draw6/full',
			'/api/v1/media/draw6/thumb'
		]);
		// N = 1: only the newest image; extras (latest video poster) do not count toward N.
		expect(imageCacheUrls(messages, 1, ['/api/v1/media/video9/thumb'])).toEqual([
			'/api/v1/media/img8/full',
			'/api/v1/media/img8/thumb',
			'/api/v1/media/video9/thumb'
		]);
		// Already-selected URLs and empty extras are deduped.
		expect(imageCacheUrls(messages, 2, ['/api/v1/media/img8/thumb', null, undefined, ''])).toHaveLength(4);
		// N = 0 keeps only extras.
		expect(imageCacheUrls(messages, 0, ['/api/v1/media/video9/thumb'])).toEqual(['/api/v1/media/video9/thumb']);
		expect(imageCacheUrls([], 50)).toEqual([]);
	});
});

describe('Send queue helpers', () => {
	it('classifies transport/throttle/server statuses as retryable and validation errors as failed', () => {
		expect(isQueueableSendStatus(0)).toBe(true);
		expect(isQueueableSendStatus(408)).toBe(true);
		expect(isQueueableSendStatus(425)).toBe(true);
		expect(isQueueableSendStatus(429)).toBe(true);
		expect(isQueueableSendStatus(500)).toBe(true);
		expect(isQueueableSendStatus(503)).toBe(true);
		expect(isQueueableSendStatus(400)).toBe(false);
		expect(isQueueableSendStatus(401)).toBe(false);
		expect(isQueueableSendStatus(403)).toBe(false);
		expect(isQueueableSendStatus(404)).toBe(false);
		expect(isQueueableSendStatus(409)).toBe(false);
		expect(isQueueableSendStatus(413)).toBe(false);
		expect(isQueueableSendStatus(201)).toBe(false);
	});

	it('builds a single-line clipped queue summary with a fallback', () => {
		expect(shortQueueSummary('  hello\n  there  ', 'Fallback')).toBe('hello there');
		expect(shortQueueSummary('', 'Photo')).toBe('Photo');
		expect(shortQueueSummary(null, 'Voice message')).toBe('Voice message');
		expect(shortQueueSummary('   \n\t ', 'Doodle')).toBe('Doodle');
		const long = 'a'.repeat(200);
		const clipped = shortQueueSummary(long, 'Fallback', 20);
		expect(clipped).toHaveLength(20);
		expect(clipped.endsWith('…')).toBe(true);
		expect(shortQueueSummary('exactly twenty chars', 'x', 20)).toBe('exactly twenty chars');
	});
});

describe('cache resource helpers', () => {
	it('defines typed resources with sane defaults and validates names', () => {
		const plain = defineCache<number>('home.count');
		expect(plain).toEqual({ name: 'home.count', version: 1, ttlMs: null, maxEntries: null });
		const custom = defineCache<string>('  home.status  ', { version: 3, ttlMs: 30_000, maxEntries: 2 });
		expect(custom).toEqual({ name: 'home.status', version: 3, ttlMs: 30_000, maxEntries: 2 });
		expect(() => defineCache('   ')).toThrow(/needs a name/);
		expect(cacheEntryKey(custom)).toBe('home.status:default');
		expect(cacheEntryKey(custom, 'owner')).toBe('home.status:owner');
	});

	it('marks entries stale at or after their expiry only', () => {
		expect(isEntryStale(null, 1_000_000)).toBe(false);
		expect(isEntryStale(1_000, 999)).toBe(false);
		expect(isEntryStale(1_000, 1_000)).toBe(true);
		expect(isEntryStale(1_000, 1_001)).toBe(true);
	});

	it('evicts the oldest-updated entries beyond maxEntries while always keeping the new key', () => {
		const entries = [
			{ key: 'a', updatedAt: 100 },
			{ key: 'b', updatedAt: 300 },
			{ key: 'c', updatedAt: 200 },
			{ key: 'd', updatedAt: 50 }
		];
		expect(pickEvictionKeys(entries, 2, 'b').sort()).toEqual(['a', 'd']);
		expect(pickEvictionKeys(entries, 2, 'd').sort()).toEqual(['a', 'c']);
		expect(pickEvictionKeys(entries, 4, 'a')).toEqual([]);
		expect(pickEvictionKeys(entries, 10, 'a')).toEqual([]);
		// Ties break deterministically by key.
		expect(
			pickEvictionKeys(
				[
					{ key: 'z', updatedAt: 5 },
					{ key: 'a', updatedAt: 5 },
					{ key: 'keep', updatedAt: 5 }
				],
				2,
				'keep'
			)
		).toEqual(['z']);
	});
});

describe('chat queue statuses', () => {
	it('labels every own-message status', () => {
		expect(chatStatusLabel('sending')).toBe('Sending');
		expect(chatStatusLabel('queued')).toBe('Queued — sends when online');
		expect(chatStatusLabel('sent')).toBe('Received by relay');
		expect(chatStatusLabel('delivered')).toBe('Delivered');
		expect(chatStatusLabel('read')).toBe('Read');
		expect(chatStatusLabel('failed')).toBe('Not sent');
	});

	it('combines album statuses with urgent states first', () => {
		const statuses = (...values: ChatMessageStatus[]) => values;
		expect(chatEntryStatus(statuses('queued'), false)).toBe('queued');
		expect(chatEntryStatus(statuses('failed'), false)).toBe('failed');
		expect(chatEntryStatus(statuses('delivered'), false)).toBe('delivered');
		expect(chatEntryStatus(statuses('read', 'queued'), true)).toBe('queued');
		expect(chatEntryStatus(statuses('failed', 'sending'), true)).toBe('sending');
		expect(chatEntryStatus(statuses('read', 'read'), true)).toBe('read');
		expect(chatEntryStatus(statuses('delivered', 'read'), true)).toBe('delivered');
		expect(chatEntryStatus(statuses('delivered', 'delivered'), true)).toBe('delivered');
		expect(chatEntryStatus(statuses('delivered', 'sent'), true)).toBe('sent');
		expect(chatEntryStatus(statuses('read', 'sent'), true)).toBe('sent');
		expect(chatEntryStatus(statuses('sent', 'read'), true)).toBe('sent');
		expect(chatEntryStatus([], true)).toBe('sent');
	});

	it('treats sending/queued as pending (not yet accepted) and failed as final', () => {
		expect(chatMessageIsPending('sending')).toBe(true);
		expect(chatMessageIsPending('queued')).toBe(true);
		expect(chatMessageIsPending(undefined)).toBe(false);
		expect(chatMessageIsPending('sent')).toBe(false);
		expect(chatMessageIsPending('delivered')).toBe(false);
		expect(chatMessageIsPending('read')).toBe(false);
		expect(chatMessageIsPending('failed')).toBe(false);
	});

	it('labels queued offline message actions for the restored bubble footer', () => {
		expect(chatPendingActionLabel('edit')).toBe('offline - edit queued');
		expect(chatPendingActionLabel('delete')).toBe('offline - delete queued');
	});
});

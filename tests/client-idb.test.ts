import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
	cacheEntriesByResource,
	cacheEntriesAll,
	cacheEntryDelete,
	cacheEntryGet,
	cacheEntryPut,
	cacheMessages,
	cachedMessages,
	chatAllMessages,
	chatDeleteBlob,
	chatDeleteMessage,
	chatGetBlob,
	chatGetMessage,
	chatLatestMessages,
	chatNewerMessages,
	chatNotifyKeyDel,
	chatNotifyKeyGet,
	chatNotifyKeySet,
	chatOlderMessages,
	chatPutBlob,
	chatPutMessage,
	clearLocalData,
	deleteCachedMessage,
	sendOutboxAll,
	sendOutboxClear,
	sendOutboxCount,
	sendOutboxDelete,
	sendOutboxPut
} from '../src/lib/client/idb.ts';
import type { OutboxRecord } from '../src/lib/client/idb.ts';
import type { ChatLocalMessage } from '../src/lib/shared/chat.ts';
import type { Message } from '../src/lib/shared/types.ts';

function chatMessage(id: string, createdAt: number, text = id): ChatLocalMessage {
	return {
		id,
		createdAt,
		sender: 'owner',
		text,
		media: null,
		reactions: { owner: null, partner: null }
	};
}

function outboxRecord(id: string, createdAt: number, enqueuedAt = createdAt): OutboxRecord {
	return {
		id,
		kind: 'chat',
		createdAt,
		enqueuedAt,
		attempts: 0,
		lastAttemptAt: null,
		lastError: null,
		payload: { text: id }
	};
}

function message(seq: number): Message {
	return {
		seq,
		clientId: `client-${seq}`,
		sender: 'owner',
		kind: 'notify',
		body: `message ${seq}`,
		media: null,
		preview: true,
		createdAt: new Date(seq * 1000).toISOString(),
		readAt: null,
		location: null,
		favorite: false,
		likes: { owner: false, partner: false }
	};
}

beforeEach(async () => {
	await clearLocalData();
});

describe('IndexedDB local chat history (paging by [createdAt, id])', () => {
	it('returns the newest slice oldest→newest with a hasMore flag', async () => {
		for (let i = 1; i <= 5; i += 1) {
			await chatPutMessage(chatMessage(`m${i}`, 1000 * i));
		}
		const latest = await chatLatestMessages(2);
		expect(latest.messages.map((m) => m.id)).toEqual(['m4', 'm5']);
		expect(latest.hasMore).toBe(true);

		const all = await chatLatestMessages(10);
		expect(all.messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
		expect(all.hasMore).toBe(false);
	});

	it('pages strictly older / strictly newer across equal timestamps (id tie-breaker)', async () => {
		// Equal createdAt: ordering falls back to the id, and cursors must not skip or repeat.
		await chatPutMessage(chatMessage('a', 1000));
		await chatPutMessage(chatMessage('b', 1000));
		await chatPutMessage(chatMessage('c', 1000));

		const latest = await chatLatestMessages(2);
		expect(latest.messages.map((m) => m.id)).toEqual(['b', 'c']);
		expect(latest.hasMore).toBe(true);

		const older = await chatOlderMessages({ createdAt: 1000, id: 'b' }, 2);
		expect(older.messages.map((m) => m.id)).toEqual(['a']);
		expect(older.hasMore).toBe(false);

		const newer = await chatNewerMessages({ createdAt: 1000, id: 'b' }, 2);
		expect(newer.messages.map((m) => m.id)).toEqual(['c']);
		expect(newer.hasMore).toBe(false);

		const beyond = await chatNewerMessages({ createdAt: 1000, id: 'c' }, 2);
		expect(beyond.messages).toEqual([]);
	});

	it('gets, deletes and lists individual chat messages + blobs', async () => {
		await chatPutMessage(chatMessage('x', 5, 'hello'));
		expect((await chatGetMessage('x'))?.text).toBe('hello');
		await chatDeleteMessage('x');
		expect(await chatGetMessage('x')).toBeUndefined();

		const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'application/octet-stream' });
		await chatPutBlob('x:full', blob);
		const read = await chatGetBlob('x:full');
		expect(read).toBeInstanceOf(Blob);
		expect(read?.size).toBe(3);
		await chatDeleteBlob('x:full');
		expect(await chatGetBlob('x:full')).toBeNull();

		await chatPutMessage(chatMessage('y', 1));
		await chatPutMessage(chatMessage('z', 2));
		expect((await chatAllMessages()).map((m) => m.id).sort()).toEqual(['y', 'z']);
	});
});

describe('IndexedDB durable send outbox', () => {
	it('sorts by createdAt, then enqueuedAt, then id and supports count/delete/clear', async () => {
		await sendOutboxPut(outboxRecord('b', 200));
		await sendOutboxPut(outboxRecord('z', 100, 50));
		await sendOutboxPut(outboxRecord('a', 100, 50));
		await sendOutboxPut(outboxRecord('c', 100, 40));

		expect((await sendOutboxAll()).map((r) => r.id)).toEqual(['c', 'a', 'z', 'b']);
		expect(await sendOutboxCount()).toBe(4);

		await sendOutboxDelete('a');
		expect(await sendOutboxCount()).toBe(3);
		await sendOutboxDelete('missing-id');
		expect(await sendOutboxCount()).toBe(3);

		await sendOutboxClear();
		expect(await sendOutboxAll()).toEqual([]);
	});
});

describe('IndexedDB feature cache + kv + notify key', () => {
	it('stores, reads and deletes cache entries by key and by resource', async () => {
		await cacheEntryPut({
			key: 'status:home',
			resource: 'status',
			version: 1,
			value: { unread: 2 },
			updatedAt: 10,
			expiresAt: null
		});
		await cacheEntryPut({
			key: 'history:1',
			resource: 'history',
			version: 1,
			value: [1, 2],
			updatedAt: 11,
			expiresAt: 99
		});
		expect(await cacheEntryGet('status:home')).toMatchObject({ value: { unread: 2 } });
		expect(await cacheEntriesByResource('history')).toHaveLength(1);
		expect(await cacheEntriesAll()).toHaveLength(2);
		await cacheEntryDelete('status:home');
		expect(await cacheEntryGet('status:home')).toBeUndefined();
	});

	it('round-trips the Chat notification preview key and removes it with clearLocalData', async () => {
		expect(await chatNotifyKeyGet()).toBeUndefined();
		await chatNotifyKeySet('c2VjcmV0');
		expect(await chatNotifyKeyGet()).toBe('c2VjcmV0');
		await chatNotifyKeyDel();
		expect(await chatNotifyKeyGet()).toBeUndefined();

		await chatNotifyKeySet('again');
		await chatPutMessage(chatMessage('keep', 1));
		await clearLocalData();
		expect(await chatNotifyKeyGet()).toBeUndefined();
		expect(await chatAllMessages()).toEqual([]);
	});
});

describe('IndexedDB offline message cache (bounded to 200 newest)', () => {
	it('keeps the 200 newest messages and returns them newest-first', async () => {
		const all = Array.from({ length: 205 }, (_, i) => message(i + 1));
		await cacheMessages(all);

		const cached = await cachedMessages();
		expect(cached).toHaveLength(200);
		expect(cached[0].seq).toBe(205);
		expect(cached[cached.length - 1].seq).toBe(6);

		await deleteCachedMessage(205);
		const after = await cachedMessages();
		expect(after).toHaveLength(199);
		expect(after[0].seq).toBe(204);
	});
});

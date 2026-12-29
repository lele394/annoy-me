import { openDB, type IDBPDatabase } from 'idb';
import type { ChatLocalMessage } from '#lib/shared/chat.ts';
import type { Message, Role, Sticker } from '#lib/shared/types.ts';

export interface OutboxSample {
	clientId: string;
	recordedAt: string;
	lat: number;
	lon: number;
	accuracyM: number | null;
	altitudeM: number | null;
	speedMps: number | null;
	headingDeg: number | null;
	attempts: number;
	nextAttemptAt: number;
}

const DB_NAME = 'annoy-me';
const DB_VERSION = 3;
const MESSAGE_CACHE_LIMIT = 200;

let dbPromise: Promise<IDBPDatabase> | null = null;

function getDb(): Promise<IDBPDatabase> {
	if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB unavailable'));
	if (!dbPromise) {
		dbPromise = openDB(DB_NAME, DB_VERSION, {
			upgrade(db, oldVersion) {
				if (oldVersion < 1) {
					db.createObjectStore('kv');
					db.createObjectStore('telemetry_outbox', { keyPath: 'clientId' });
					db.createObjectStore('messages_cache', { keyPath: 'seq' });
				}
				if (oldVersion < 2) {
					// Chat history lives only on the device: decrypted messages + media blobs.
					// `by_order` sorts chronologically with the message id as a stable tie-breaker.
					const messages = db.createObjectStore('chat_messages', { keyPath: 'id' });
					messages.createIndex('by_order', ['createdAt', 'id']);
					db.createObjectStore('chat_blobs');
				}
				if (oldVersion < 3) {
					// Offline sticker cache: one record per sticker of the signed-in person (metadata +
					// WebP blob). Keyed by `<role>:<stickerId>` so role changes never mix collections.
					db.createObjectStore('stickers_cache', { keyPath: 'key' });
				}
			}
		});
	}
	return dbPromise;
}

// ---------------------------------------------------------------- key/value

export async function kvGet<T>(key: string): Promise<T | undefined> {
	try {
		return (await (await getDb()).get('kv', key)) as T | undefined;
	} catch {
		return undefined;
	}
}

export async function kvSet(key: string, value: unknown): Promise<void> {
	try {
		await (await getDb()).put('kv', value, key);
	} catch {
		// storage is best-effort
	}
}

export async function kvDel(key: string): Promise<void> {
	try {
		await (await getDb()).delete('kv', key);
	} catch {
		// ignore
	}
}

// ---------------------------------------------------------- telemetry outbox

export async function outboxAll(): Promise<OutboxSample[]> {
	try {
		const all = (await (await getDb()).getAll('telemetry_outbox')) as OutboxSample[];
		return all.sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt));
	} catch {
		return [];
	}
}

export async function outboxPut(sample: OutboxSample): Promise<void> {
	try {
		const db = await getDb();
		const count = await db.count('telemetry_outbox');
		if (count >= 1000) {
			// Drop the oldest sample to stay bounded.
			const all = (await db.getAll('telemetry_outbox')) as OutboxSample[];
			all.sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt));
			if (all[0]) await db.delete('telemetry_outbox', all[0].clientId);
		}
		await db.put('telemetry_outbox', sample);
	} catch {
		// ignore
	}
}

export async function outboxDelete(ids: string[]): Promise<void> {
	try {
		const db = await getDb();
		const tx = db.transaction('telemetry_outbox', 'readwrite');
		for (const id of ids) void tx.store.delete(id);
		await tx.done;
	} catch {
		// ignore
	}
}

export async function outboxClear(): Promise<void> {
	try {
		await (await getDb()).clear('telemetry_outbox');
	} catch {
		// ignore
	}
}

export async function outboxCount(): Promise<number> {
	try {
		return await (await getDb()).count('telemetry_outbox');
	} catch {
		return 0;
	}
}

// ------------------------------------------------------------ message cache

export async function cacheMessages(messages: Message[]): Promise<void> {
	if (messages.length === 0) return;
	try {
		const db = await getDb();
		const tx = db.transaction('messages_cache', 'readwrite');
		for (const message of messages) void tx.store.put(message);
		await tx.done;
		const keys = (await db.getAllKeys('messages_cache')) as number[];
		keys.sort((a, b) => a - b);
		const excess = keys.length - MESSAGE_CACHE_LIMIT;
		if (excess > 0) {
			const tx2 = db.transaction('messages_cache', 'readwrite');
			for (const key of keys.slice(0, excess)) void tx2.store.delete(key);
			await tx2.done;
		}
	} catch {
		// ignore
	}
}

export async function cachedMessages(): Promise<Message[]> {
	try {
		const all = (await (await getDb()).getAll('messages_cache')) as Message[];
		return all.sort((a, b) => b.seq - a.seq);
	} catch {
		return [];
	}
}

// ------------------------------------------------------------- local chat history

export interface ChatSlice {
	/** Oldest → newest within the slice. */
	messages: ChatLocalMessage[];
	/** True when more messages exist beyond this slice in the queried direction. */
	hasMore: boolean;
}

async function readChatSlice(
	direction: 'next' | 'prev',
	range: IDBKeyRange | null,
	limit: number
): Promise<ChatSlice> {
	const safeLimit = Math.max(1, Math.floor(limit));
	try {
		const db = await getDb();
		const index = db.transaction('chat_messages', 'readonly').store.index('by_order');
		const collected: ChatLocalMessage[] = [];
		let cursor = await index.openCursor(range, direction);
		// Fetch one extra to know whether another slice exists beyond this one.
		while (cursor && collected.length < safeLimit + 1) {
			collected.push(cursor.value as ChatLocalMessage);
			cursor = await cursor.continue();
		}
		const hasMore = collected.length > safeLimit;
		const slice = collected.slice(0, safeLimit);
		if (direction === 'prev') slice.reverse();
		return { messages: slice, hasMore };
	} catch {
		return { messages: [], hasMore: false };
	}
}

/** Newest `limit` messages (returned oldest → newest) + whether older ones exist. */
export async function chatLatestMessages(limit: number): Promise<ChatSlice> {
	return readChatSlice('prev', null, limit);
}

/** Next older slice strictly before `{ createdAt, id }` (returned oldest → newest). */
export async function chatOlderMessages(
	before: { createdAt: number; id: string },
	limit: number
): Promise<ChatSlice> {
	return readChatSlice('prev', IDBKeyRange.upperBound([before.createdAt, before.id], true), limit);
}

/** Next newer slice strictly after `{ createdAt, id }` (returned oldest → newest). */
export async function chatNewerMessages(
	after: { createdAt: number; id: string },
	limit: number
): Promise<ChatSlice> {
	return readChatSlice('next', IDBKeyRange.lowerBound([after.createdAt, after.id], true), limit);
}

export async function chatPutMessage(message: ChatLocalMessage): Promise<void> {
	const db = await getDb();
	await db.put('chat_messages', message);
}

export async function chatGetMessage(id: string): Promise<ChatLocalMessage | undefined> {
	try {
		const db = await getDb();
		return (await db.get('chat_messages', id)) as ChatLocalMessage | undefined;
	} catch {
		return undefined;
	}
}

export async function chatDeleteMessage(id: string): Promise<void> {
	try {
		const db = await getDb();
		await db.delete('chat_messages', id);
	} catch {
		// ignore
	}
}

export async function chatPutBlob(key: string, blob: Blob): Promise<void> {
	const db = await getDb();
	await db.put('chat_blobs', blob, key);
}

export async function chatDeleteBlob(key: string): Promise<void> {
	try {
		const db = await getDb();
		await db.delete('chat_blobs', key);
	} catch {
		// ignore
	}
}

export async function chatGetBlob(key: string): Promise<Blob | null> {
	try {
		const db = await getDb();
		const blob = await db.get('chat_blobs', key);
		return blob instanceof Blob ? blob : null;
	} catch {
		return null;
	}
}

// ---------------------------------------------------------- local stickers cache

export interface StickerCacheRecord {
	key: string;
	role: Role;
	sticker: Sticker;
	blob: Blob;
	cachedAt: number;
}

export function stickerCacheKey(role: Role, id: string): string {
	return `${role}:${id}`;
}

/** All cached sticker records (all roles; the sticker store filters by the signed-in role). */
export async function stickerCacheAll(): Promise<StickerCacheRecord[]> {
	try {
		return (await (await getDb()).getAll('stickers_cache')) as StickerCacheRecord[];
	} catch {
		return [];
	}
}

export async function stickerCachePut(record: StickerCacheRecord): Promise<void> {
	try {
		await (await getDb()).put('stickers_cache', record);
	} catch {
		// storage is best-effort (memory copy still works for this session)
	}
}

export async function stickerCacheDelete(key: string): Promise<void> {
	try {
		await (await getDb()).delete('stickers_cache', key);
	} catch {
		// ignore
	}
}

// ------------------------------------------- chat notification preview key (service worker reads)

const NOTIFY_DB = 'annoy-me-notify';
const NOTIFY_DB_VERSION = 1;

function openNotifyDb(): Promise<IDBPDatabase> {
	if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB unavailable'));
	return openDB(NOTIFY_DB, NOTIFY_DB_VERSION, {
		upgrade(db) {
			if (!db.objectStoreNames.contains('keys')) db.createObjectStore('keys');
		}
	});
}

export async function chatNotifyKeySet(value: string): Promise<void> {
	try {
		const db = await openNotifyDb();
		await db.put('keys', value, 'chatNotifyKey');
		db.close();
	} catch {
		// best effort
	}
}

export async function chatNotifyKeyGet(): Promise<string | undefined> {
	try {
		const db = await openNotifyDb();
		const value = await db.get('keys', 'chatNotifyKey');
		db.close();
		return typeof value === 'string' ? value : undefined;
	} catch {
		return undefined;
	}
}

export async function chatNotifyKeyDel(): Promise<void> {
	try {
		const db = await openNotifyDb();
		await db.clear('keys');
		db.close();
	} catch {
		// ignore
	}
}

export async function clearLocalData(): Promise<void> {
	try {
		const db = await getDb();
		await Promise.all([
			db.clear('kv'),
			db.clear('telemetry_outbox'),
			db.clear('messages_cache'),
			db.clear('chat_messages'),
			db.clear('chat_blobs'),
			db.clear('stickers_cache')
		]);
	} catch {
		// ignore
	}
	await chatNotifyKeyDel();
}

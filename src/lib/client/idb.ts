import { openDB, type IDBPDatabase } from 'idb';
import type { Message } from '#lib/shared/types.ts';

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
const DB_VERSION = 1;
const MESSAGE_CACHE_LIMIT = 200;

let dbPromise: Promise<IDBPDatabase> | null = null;

function getDb(): Promise<IDBPDatabase> {
	if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB unavailable'));
	if (!dbPromise) {
		dbPromise = openDB(DB_NAME, DB_VERSION, {
			upgrade(db) {
				db.createObjectStore('kv');
				db.createObjectStore('telemetry_outbox', { keyPath: 'clientId' });
				db.createObjectStore('messages_cache', { keyPath: 'seq' });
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

export async function clearLocalData(): Promise<void> {
	try {
		const db = await getDb();
		await Promise.all([db.clear('kv'), db.clear('telemetry_outbox'), db.clear('messages_cache')]);
	} catch {
		// ignore
	}
}

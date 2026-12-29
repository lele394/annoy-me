import { LIMITS, USER_IDS } from '#lib/shared/constants.ts';

// Ephemeral in-memory typing relay for Chat (single Node process, same assumption as Chat
// presence). A device posts an *encrypted* typing signal; the server forwards the opaque ciphertext
// live over Server-Sent Events to the other person's devices only. Nothing is written to SQLite,
// no push notification is created and the ciphertext is forgotten after a short TTL. The server
// never parses or logs the payload.

export interface ChatTypingEvent {
	version: number;
	ciphertext: string;
	receivedAt: number;
}

type TypingListener = (event: ChatTypingEvent) => void;

interface TypingEntry {
	version: number;
	ciphertext: string;
	updatedAt: number;
	fromUserId: string;
}

/** Latest entry per *recipient* user id (typing from the other person). */
const latest = new Map<string, TypingEntry>();
/** Live SSE listeners per recipient user id. */
const listeners = new Map<string, Set<TypingListener>>();
let versionCounter = 0;

/** The other person's user id (only the two fixed Chat accounts exist). */
export function chatPartnerId(userId: string): string | null {
	if (userId === USER_IDS.owner) return USER_IDS.partner;
	if (userId === USER_IDS.partner) return USER_IDS.owner;
	return null;
}

/**
 * Publish one encrypted typing signal from `senderId` for the other person's devices. Returns the
 * monotonically increasing version and how many live SSE listeners received it immediately.
 */
export function publishChatTyping(
	senderId: string,
	ciphertext: string,
	now = Date.now()
): { version: number; delivered: number } {
	const recipientId = chatPartnerId(senderId);
	if (!recipientId) throw new Error('Chat typing requires one of the two accounts.');
	versionCounter += 1;
	const entry: TypingEntry = {
		version: versionCounter,
		ciphertext,
		updatedAt: now,
		fromUserId: senderId
	};
	latest.set(recipientId, entry);
	const subscribers = listeners.get(recipientId);
	let delivered = 0;
	if (subscribers) {
		for (const listener of [...subscribers]) {
			try {
				listener({ version: entry.version, ciphertext: entry.ciphertext, receivedAt: now });
				delivered += 1;
			} catch {
				// A broken stream cleans itself up on its next abort/heartbeat; never let it break others.
			}
		}
	}
	return { version: entry.version, delivered };
}

/**
 * Latest fresh typing signal for `recipientId` (for a device that just connected / reconnected
 * mid-burst), or null when nothing is stored or the entry is older than the short TTL.
 */
export function getCurrentChatTyping(recipientId: string, now = Date.now()): ChatTypingEvent | null {
	const entry = latest.get(recipientId);
	if (!entry) return null;
	if (now - entry.updatedAt > LIMITS.chatTypingTtlMs) {
		latest.delete(recipientId);
		return null;
	}
	return { version: entry.version, ciphertext: entry.ciphertext, receivedAt: entry.updatedAt };
}

/** Register a live listener for the other person's typing signals. Returns an unsubscribe function. */
export function subscribeChatTyping(recipientId: string, listener: TypingListener): () => void {
	let subscribers = listeners.get(recipientId);
	if (!subscribers) {
		subscribers = new Set();
		listeners.set(recipientId, subscribers);
	}
	subscribers.add(listener);
	return () => {
		const current = listeners.get(recipientId);
		if (!current) return;
		current.delete(listener);
		if (current.size === 0) listeners.delete(recipientId);
	};
}

/** Testing / diagnostics helper: number of live SSE listeners (all or one recipient). */
export function chatTypingSubscriberCount(recipientId?: string): number {
	if (recipientId) return listeners.get(recipientId)?.size ?? 0;
	let total = 0;
	for (const set of listeners.values()) total += set.size;
	return total;
}

/** Testing helper: drop all entries, listeners and versions. */
export function clearChatTyping(): void {
	latest.clear();
	listeners.clear();
	versionCounter = 0;
}

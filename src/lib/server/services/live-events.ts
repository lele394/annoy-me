import { parseLiveEvent, type LiveEvent } from '#lib/shared/live-events.ts';

// Ephemeral in-memory pub/sub for the content-free live doorbell stream (`GET /api/v1/events`),
// same single-process assumption as Chat typing/presence. Nothing is stored: when a message,
// Chat envelope or Spicy item/note is committed, the service tells every other open app (both
// people, except the device that made the change) so it can refresh right away. Listeners are
// only SSE streams; a throwing one is isolated and cleans itself up on its next abort/heartbeat.

export type LiveEventListener = (event: LiveEvent) => void;

interface LiveListenerEntry {
	deviceId: string;
	listener: LiveEventListener;
}

/** Live SSE listeners per user id. */
const listeners = new Map<string, Set<LiveListenerEntry>>();

/** Register a live listener for one user's connected devices. Returns an idempotent unsubscribe. */
export function subscribeLiveEvents(
	userId: string,
	deviceId: string,
	listener: LiveEventListener
): () => void {
	let entries = listeners.get(userId);
	if (!entries) {
		entries = new Set();
		listeners.set(userId, entries);
	}
	const entry: LiveListenerEntry = { deviceId, listener };
	entries.add(entry);
	return () => {
		const current = listeners.get(userId);
		if (!current) return;
		current.delete(entry);
		if (current.size === 0) listeners.delete(userId);
	};
}

/**
 * Publish one content-free doorbell to every connected app of both people except the device that
 * triggered it (its own UI is already up to date). Never throws into the request path; returns how
 * many live streams received it.
 */
export function publishLiveEvent(
	event: LiveEvent,
	options: { sourceDeviceId?: string | null } = {}
): number {
	const clean = parseLiveEvent(event);
	if (!clean) return 0;
	const source = options.sourceDeviceId ?? null;
	let delivered = 0;
	for (const entries of listeners.values()) {
		for (const entry of [...entries]) {
			if (source && entry.deviceId === source) continue;
			try {
				entry.listener(clean);
				delivered += 1;
			} catch {
				// A broken stream cleans itself up on its next abort/heartbeat; never break the rest.
			}
		}
	}
	return delivered;
}

/** Testing / diagnostics helper: number of live SSE listeners (all or one user). */
export function liveEventSubscriberCount(userId?: string): number {
	if (userId) return listeners.get(userId)?.size ?? 0;
	let total = 0;
	for (const entries of listeners.values()) total += entries.size;
	return total;
}

/** Testing helper: drop all live listeners. */
export function clearLiveEvents(): void {
	listeners.clear();
}

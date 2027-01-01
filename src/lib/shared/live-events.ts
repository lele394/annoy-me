// Content-free "something changed" doorbell events. The server publishes tiny hints over the
// long-lived SSE stream (`GET /api/v1/events`) to open apps so they refresh immediately instead
// of waiting for the next poll. Events never carry message text, media, chat ciphertext or
// names — only which area changed; clients still fetch + decrypt/ack everything normally.

export type LiveEventType = 'message' | 'chat' | 'spicy' | 'game' | 'flight';

export interface LiveEvent {
	v: 1;
	type: LiveEventType;
	/** For `message` events: the new message sequence. */
	seq?: number;
}

/** Browser CustomEvent name dispatched on `window` for every parsed live event. */
export const LIVE_EVENT_NAME = 'am:live';

const LIVE_EVENT_TYPES = new Set<string>(['message', 'chat', 'spicy', 'game', 'flight']);

/** Strictly parse one SSE/JSON event; unknown shapes return null (never throw). */
export function parseLiveEvent(raw: unknown): LiveEvent | null {
	if (!raw || typeof raw !== 'object') return null;
	const value = raw as { v?: unknown; type?: unknown; seq?: unknown };
	if (value.v !== 1) return null;
	if (typeof value.type !== 'string' || !LIVE_EVENT_TYPES.has(value.type)) return null;
	const event: LiveEvent = { v: 1, type: value.type as LiveEventType };
	if (typeof value.seq === 'number' && Number.isInteger(value.seq) && value.seq > 0) {
		event.seq = value.seq;
	}
	return event;
}

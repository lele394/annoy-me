import { LIVE_EVENT_NAME, parseLiveEvent, type LiveEvent } from '#lib/shared/live-events.ts';

/** Browser CustomEvent name dispatched on `window` for each encrypted Chat typing signal. */
export const CHAT_TYPING_EVENT_NAME = 'am:chat-typing';

/** Dispatch one parsed content-free live event to every listener on `window`. */
export function dispatchLiveEvent(event: LiveEvent): void {
	if (typeof window === 'undefined') return;
	const clean = parseLiveEvent(event);
	if (!clean) return;
	window.dispatchEvent(new CustomEvent<LiveEvent>(LIVE_EVENT_NAME, { detail: clean }));
}

/** Read the validated live event carried by an `am:live` CustomEvent (null for anything else). */
export function readLiveEvent(event: Event): LiveEvent | null {
	return parseLiveEvent((event as CustomEvent<unknown>).detail);
}

/**
 * Read the opaque encrypted Chat typing ciphertext carried by an `am:chat-typing` CustomEvent,
 * or null when the detail is not a plausible base64 string. The server never sees the plaintext.
 */
export function readChatTypingEvent(event: Event): string | null {
	const detail = (event as CustomEvent<unknown>).detail;
	if (typeof detail !== 'string' || detail.length < 40 || detail.length > 4096) return null;
	return detail;
}

/**
 * Open the single per-tab SSE stream (`GET /api/v1/events`). Each server hint is dispatched as an
 * `am:live` CustomEvent on `window`; Chat's ephemeral encrypted typing signals arrive on the same
 * connection as named `typing` events and are re-dispatched as `am:chat-typing` CustomEvents (the
 * Chat panel listens for them instead of opening a second EventSource). When the stream reconnects
 * after a drop, all three area hints are dispatched once so changes missed while disconnected are
 * picked up immediately. EventSource retries automatically; closing the returned handle stops it.
 */
export function startLiveEvents(): () => void {
	if (typeof window === 'undefined' || typeof EventSource === 'undefined') return () => {};
	let stopped = false;
	let dropped = false;
	let source: EventSource;
	try {
		source = new EventSource('/api/v1/events');
	} catch {
		return () => {};
	}
	source.onopen = () => {
		if (stopped || !dropped) return;
		dropped = false;
		for (const type of ['chat', 'message', 'spicy'] as const) {
			dispatchLiveEvent({ v: 1, type });
		}
	};
	source.onmessage = (message) => {
		if (stopped) return;
		let raw: unknown;
		try {
			raw = JSON.parse(String(message.data));
		} catch {
			return;
		}
		const event = parseLiveEvent(raw);
		if (event) dispatchLiveEvent(event);
	};
	source.addEventListener('typing', (message) => {
		if (stopped) return;
		let raw: unknown;
		try {
			raw = JSON.parse(String((message as MessageEvent<string>).data));
		} catch {
			return;
		}
		const ciphertext = (raw as { ciphertext?: unknown } | null)?.ciphertext;
		if (typeof ciphertext !== 'string') return;
		window.dispatchEvent(new CustomEvent<string>(CHAT_TYPING_EVENT_NAME, { detail: ciphertext }));
	});
	source.onerror = () => {
		if (!stopped) dropped = true;
	};
	return () => {
		stopped = true;
		source.close();
	};
}

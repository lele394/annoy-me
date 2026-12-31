import { LIVE_EVENT_NAME, parseLiveEvent, type LiveEvent } from '#lib/shared/live-events.ts';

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
 * Open the content-free doorbell stream (`GET /api/v1/events`, SSE). Each server hint is
 * dispatched as an `am:live` CustomEvent on `window`. When the stream reconnects after a drop,
 * all three area hints are dispatched once so changes missed while disconnected are picked up
 * immediately. EventSource retries automatically; closing the returned handle stops it.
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
	source.onerror = () => {
		if (!stopped) dropped = true;
	};
	return () => {
		stopped = true;
		source.close();
	};
}

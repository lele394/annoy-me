import { api } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { subscribeLiveEvents } from '#lib/server/services/live-events.ts';
import type { LiveEvent } from '#lib/shared/live-events.ts';

const HEARTBEAT_MS = 10_000;

/**
 * Live doorbell stream (Server-Sent Events) for the signed-in device: emits content-free
 * `{ v: 1, type: 'message' | 'chat' | 'spicy', seq? }` hints when the other person (or another
 * device of the same person) makes a change, so the open app can refresh immediately instead of
 * waiting for its poll. Nothing is replayed — a reconnecting client refreshes on open. A comment
 * heartbeat keeps proxies from closing the idle stream.
 */
export const GET = api(async (event) => {
	const auth = requireAuth(event);
	const encoder = new TextEncoder();
	let cleanup = () => {};

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			let closed = false;
			let unsubscribe = () => {};
			let heartbeat: ReturnType<typeof setInterval> | null = null;
			let close = () => {};

			const enqueue = (chunk: string): boolean => {
				if (closed) return false;
				try {
					controller.enqueue(encoder.encode(chunk));
					return true;
				} catch {
					close();
					return false;
				}
			};

			const sendEvent = (liveEvent: LiveEvent): void => {
				if (closed) return;
				enqueue(`data: ${JSON.stringify(liveEvent)}\n\n`);
			};

			close = (): void => {
				if (closed) return;
				closed = true;
				unsubscribe();
				if (heartbeat) {
					clearInterval(heartbeat);
					heartbeat = null;
				}
				event.request.signal.removeEventListener('abort', close);
				try {
					controller.close();
				} catch {
					// already closed by the client
				}
			};
			cleanup = close;

			unsubscribe = subscribeLiveEvents(auth.user.id, auth.device.id, sendEvent);
			event.request.signal.addEventListener('abort', close);
			if (!enqueue('retry: 3000\n\n: connected\n\n')) return;
			heartbeat = setInterval(() => {
				enqueue(': ping\n\n');
			}, HEARTBEAT_MS);
			if (event.request.signal.aborted) close();
		},
		cancel() {
			cleanup();
		}
	});

	return new Response(stream, {
		status: 200,
		headers: {
			'content-type': 'text/event-stream; charset=utf-8',
			'cache-control': 'no-cache, no-store, no-transform',
			'x-accel-buffering': 'no'
		}
	});
});

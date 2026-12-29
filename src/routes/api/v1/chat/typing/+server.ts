import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import {
	getCurrentChatTyping,
	publishChatTyping,
	subscribeChatTyping,
	type ChatTypingEvent
} from '#lib/server/services/chat-typing.ts';
import { LIMITS } from '#lib/shared/constants.ts';
import { ChatTypingSendSchema } from '#lib/shared/schemas.ts';

const HEARTBEAT_MS = 10_000;

/**
 * Live typing stream (Server-Sent Events) for the signed-in person: emits `typing` events carrying
 * the other person's opaque encrypted typing ciphertext (never plaintext, never stored). A fresh
 * latest signal is replayed right after connecting so a device that just reconnected mid-burst
 * still shows the indicator; a comment heartbeat keeps proxies from closing the stream.
 */
export const GET = api(async (event) => {
	const auth = requireAuth(event);
	const encoder = new TextEncoder();
	let cleanup = () => {};

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			let closed = false;
			let lastVersion = 0;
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

			const sendTyping = (entry: { version: number; ciphertext: string }): void => {
				if (closed || entry.version <= lastVersion) return;
				const line = `event: typing\ndata: ${JSON.stringify({
					version: entry.version,
					ciphertext: entry.ciphertext
				})}\n\n`;
				if (!enqueue(line)) return;
				lastVersion = entry.version;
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

			// Subscribe before replaying the latest entry; `lastVersion` dedupes the overlap.
			unsubscribe = subscribeChatTyping(auth.user.id, sendTyping);
			event.request.signal.addEventListener('abort', close);
			if (!enqueue(': connected\n\n')) return;
			const current: ChatTypingEvent | null = getCurrentChatTyping(auth.user.id);
			if (current) sendTyping(current);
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

/**
 * Relay one ephemeral encrypted typing signal (`{ ciphertext }`, base64 AES-GCM under the Chat
 * key) to the other person's live devices. No preview/push, no envelope id, nothing persisted
 * beyond the short in-memory TTL.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	// While typing continuously the client signals at most every ~450 ms; 7200/h leaves headroom.
	checkRateLimit(`chat:typing:${auth.user.id}`, LIMITS.chatTypingPostsPerHour, 60 * 60 * 1000);
	const input = await parseJson(event.request, ChatTypingSendSchema);
	const result = publishChatTyping(auth.user.id, input.ciphertext);
	return json({ typing: { version: result.version, delivered: result.delivered } });
});

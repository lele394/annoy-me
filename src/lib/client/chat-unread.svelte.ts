// App-wide Chat unread state for the dock dot. ChatPanel only exists on /chat, so this module
// runs a lightweight visible poller from the app layout to notice incoming Chat messages while
// the person is on another tab:
//  - local unread: incoming messages already stored on this device that never got a read receipt
//    (e.g. a background sync while Chat was hidden);
//  - relay pending: unacked message envelopes from the other person that are not in local history
//    yet. Envelopes are decrypted read-only to tell real messages apart from receipts/reactions,
//    which must never light the dot. Nothing is stored, acked or sent from here — ChatPanel does
//    that when Chat is opened. While Chat is manually locked the key is unavailable, so any
//    pending envelope from the other person counts (best effort).

import { api } from './api.ts';
import { chatAllMessages } from './idb.ts';
import { readLiveEvent } from './live-events.ts';
import { online } from './online.svelte.ts';
import { LIVE_EVENT_NAME } from '#lib/shared/live-events.ts';
import { createVisiblePoller } from './poller.ts';
import { session } from './session.svelte.ts';
import { spicy } from './spicy.svelte.ts';
import { parseChatPayload } from '#lib/shared/chat.ts';
import { base64ToBytes, decryptString } from '#lib/shared/spicy-crypto.ts';
import type { ChatEnvelopeListResponse, Role } from '#lib/shared/types.ts';

/** Fallback cadence only: the SSE `chat` hint (and push/visibility events) refresh immediately. */
const UNREAD_POLL_MS = 60_000;

async function computeChatUnread(): Promise<number> {
	const me = session.me;
	if (!me) return 0;
	// Already looking at Chat: a dot is never shown while the tab itself is active.
	if (typeof window !== 'undefined' && window.location.pathname.startsWith('/chat')) return 0;
	const myRole: Role = me.user.role;
	const local = await chatAllMessages();
	const known = new Set(local.map((m) => m.id));
	const localUnread = local.filter(
		(m) => m.sender !== myRole && m.deletedAt === undefined && m.readReceiptSent !== true
	).length;
	if (online.offline || session.readOnly) return localUnread;
	const key = spicy.chatReady ? spicy.chatKey : null;
	let pending = 0;
	try {
		const res = await api.get<ChatEnvelopeListResponse>('/api/v1/chat/envelopes?limit=50');
		for (const env of res.envelopes) {
			if (env.sender === myRole || known.has(env.id)) continue;
			if (!key) {
				// Locked: can't tell payload types apart; any waiting envelope from the other person counts.
				pending += 1;
				continue;
			}
			try {
				const plain = await decryptString(key, base64ToBytes(env.ciphertext));
				const payload = parseChatPayload(JSON.parse(plain));
				if (payload?.type === 'message' && !known.has(payload.id)) pending += 1;
			} catch {
				// Not decryptable with this key / malformed: ignore instead of lighting a false dot.
			}
		}
	} catch {
		// Offline / server unavailable: keep the local unread count.
	}
	return localUnread + pending;
}

class ChatUnreadState {
	/** Unread incoming Chat messages (local unread + message envelopes still waiting on the relay). */
	count = $state(0);
	private refreshing = false;
	private again = false;

	async refresh(): Promise<void> {
		if (this.refreshing) {
			this.again = true;
			return;
		}
		this.refreshing = true;
		try {
			do {
				this.again = false;
				this.count = await computeChatUnread();
			} while (this.again);
		} finally {
			this.refreshing = false;
		}
	}

	reset(): void {
		this.count = 0;
	}
}

export const chatUnread = new ChatUnreadState();

/**
 * Start the app-wide Chat unread watcher (visible poller + push/visibility/online/resume events).
 * Returns a cleanup function. Idempotent per returned handle; call once from the app layout.
 */
export function startChatUnreadWatcher(): () => void {
	let stopped = false;
	const refresh = (): void => {
		if (!stopped) void chatUnread.refresh();
	};
	const onServiceWorkerMessage = (event: MessageEvent): void => {
		const type = (event.data as { type?: string } | null)?.type;
		if (type === 'chat-received' || type === 'open-chat') refresh();
	};
	// Content-free SSE doorbell: a Chat envelope was committed somewhere → refresh right away.
	const onLive = (event: Event): void => {
		if (readLiveEvent(event)?.type === 'chat') refresh();
	};
	const poller = createVisiblePoller(refresh, UNREAD_POLL_MS);
	document.addEventListener('visibilitychange', refresh);
	window.addEventListener('am:resumed', refresh);
	window.addEventListener('am:reconnected', refresh);
	window.addEventListener('online', refresh);
	window.addEventListener(LIVE_EVENT_NAME, onLive);
	navigator.serviceWorker?.addEventListener('message', onServiceWorkerMessage);
	poller.start();
	refresh();
	return () => {
		stopped = true;
		poller.stop();
		document.removeEventListener('visibilitychange', refresh);
		window.removeEventListener('am:resumed', refresh);
		window.removeEventListener('am:reconnected', refresh);
		window.removeEventListener('online', refresh);
		window.removeEventListener(LIVE_EVENT_NAME, onLive);
		navigator.serviceWorker?.removeEventListener('message', onServiceWorkerMessage);
	};
}

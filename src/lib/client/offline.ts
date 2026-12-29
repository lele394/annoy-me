// Small client helpers for the offline policy. Send and Chat both queue prepared work in the
// durable outbox (see client/send-outbox.ts and client/chat-outbox.ts); features that cannot be
// queued use isOfflineNow() to show explicit "needs a connection" messages.

import { online } from './online.svelte.ts';
import { session } from './session.svelte.ts';

/** True while the browser is offline, the server is unreachable, or the session is read-only. */
export function isOfflineNow(): boolean {
	if (online.offline || session.offline || session.readOnly) return true;
	return typeof navigator !== 'undefined' && navigator.onLine === false;
}

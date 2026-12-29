// Small client helpers for the "sending needs a connection" policy (Send section, map requests,
// etc.). Chat is the exception: its messages are queued instead — see client/chat-outbox.ts.

import { ApiError, errorMessage } from './api.ts';
import { online } from './online.svelte.ts';
import { session } from './session.svelte.ts';
import { OFFLINE_SEND_MESSAGE } from '#lib/shared/offline.ts';

/** True while the browser is offline, the server is unreachable, or the session is read-only. */
export function isOfflineNow(): boolean {
	if (online.offline || session.offline || session.readOnly) return true;
	return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/**
 * Error text for a failed Send-style action: transport failures (status 0) get the explicit
 * "you can't send this offline" copy instead of the generic "Can't reach the server.".
 */
export function sendFailureMessage(err: unknown, fallback: string): string {
	if (err instanceof ApiError && err.status === 0) return OFFLINE_SEND_MESSAGE;
	return errorMessage(err, fallback);
}

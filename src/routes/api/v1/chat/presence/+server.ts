import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { setChatPresence } from '#lib/server/services/chat-presence.ts';
import { cancelPendingChatPushesForUser } from '#lib/server/services/push.ts';
import { ChatPresenceSchema } from '#lib/shared/schemas.ts';

/**
 * Chat-tab presence heartbeat (every 8 s while visible, `active:false` on hide/unmount). While a
 * user has Chat open and visible, the server skips/cancels Chat push notifications for them so an
 * active conversation does not buzz; a missed heartbeat expires after 20 s.
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	// ~8 s heartbeat while Chat is open (450/h per active device) + visibility/unmount/mount pings.
	checkRateLimit(`chat:presence:${auth.user.id}`, 7200, 60 * 60 * 1000);
	const input = await parseJson(event.request, ChatPresenceSchema);
	setChatPresence(auth.user.id, auth.device.id, input.active);
	let cancelled = 0;
	if (input.active) cancelled = cancelPendingChatPushesForUser(auth.user.id);
	return json({ active: input.active, cancelled });
});

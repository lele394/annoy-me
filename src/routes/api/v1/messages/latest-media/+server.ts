import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { getLatestMediaMessage } from '#lib/server/services/messages.ts';

/**
 * The newest image or video message (picture or drawing) from either person, for Home's
 * "Last media" widget. `{ message: null }` when nothing visual has been sent yet.
 */
export const GET = api(async (event) => {
	const auth = requireAuth(event);
	return json({ message: getLatestMediaMessage(auth.user.role) });
});

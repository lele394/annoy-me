import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import {
	getMe,
	updateDisplayName,
	updateHistoryMapLimit,
	updateIncludeTripMedia,
	updateTripPhotoOrder
} from '#lib/server/services/auth.ts';
import { ProfilePatchSchema } from '#lib/shared/schemas.ts';

export const GET = api(async (event) => {
	const auth = requireAuth(event);
	return json(getMe(auth));
});

export const PATCH = api(async (event) => {
	const auth = requireAuth(event);
	const input = await parseJson(event.request, ProfilePatchSchema);
	if (input.historyMapLimit !== undefined) updateHistoryMapLimit(auth.user.id, input.historyMapLimit);
	if (input.tripPhotoOrder !== undefined) updateTripPhotoOrder(auth.user.id, input.tripPhotoOrder);
	if (input.includeTripMediaInTimeline !== undefined) {
		updateIncludeTripMedia(auth.user.id, input.includeTripMediaInTimeline);
	}
	let me = getMe(auth);
	if (input.displayName !== undefined) {
		const user = updateDisplayName(auth.user.id, input.displayName);
		me = { ...me, user };
	}
	return json({ user: me.user, config: me.config });
});

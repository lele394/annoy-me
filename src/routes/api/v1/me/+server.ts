import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import {
	getMe,
	updateAccentColor,
	updateDisplayName,
	updateHistoryMapLimit,
	updateIncludeTripMedia,
	updateSpicyLockMinutes,
	updateSpicyNotifications,
	updateTimelineStep,
	updateTimelineWindow,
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
	if (input.timelineWindow !== undefined) updateTimelineWindow(auth.user.id, input.timelineWindow);
	if (input.timelineStep !== undefined) updateTimelineStep(auth.user.id, input.timelineStep);
	if (input.spicyLockMinutes !== undefined) updateSpicyLockMinutes(auth.user.id, input.spicyLockMinutes);
	if (input.spicyNotifications !== undefined) {
		updateSpicyNotifications(auth.user.id, input.spicyNotifications);
	}
	if (input.accentColor !== undefined) updateAccentColor(auth.user.id, input.accentColor);
	let me = getMe(auth);
	if (input.displayName !== undefined) {
		const user = updateDisplayName(auth.user.id, input.displayName);
		me = { ...me, user };
	}
	return json({ user: me.user, config: me.config });
});

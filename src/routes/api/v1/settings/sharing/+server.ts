import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { updateSharing } from '#lib/server/services/telemetry.ts';
import { SharingPatchSchema } from '#lib/shared/schemas.ts';

export const PATCH = api(async (event) => {
	// Both people manage their own sharing switches.
	const auth = requireAuth(event);
	const input = await parseJson(event.request, SharingPatchSchema);
	return json(updateSharing(auth.user.id, input));
});

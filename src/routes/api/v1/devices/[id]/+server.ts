import { api, noContent } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { ApiError } from '#lib/server/http.ts';
import { clearSessionCookie, getDeviceOwner, removeDevice } from '#lib/server/services/auth.ts';

export const DELETE = api(async (event) => {
	// The owner (server admin) can remove any device; everyone else can remove only their own devices.
	const auth = requireAuth(event);
	const id = event.params.id;
	if (!id) throw new ApiError(404, 'not_found', 'Device not found.');
	const ownerId = getDeviceOwner(id);
	if (!ownerId) throw new ApiError(404, 'not_found', 'Device not found.');
	if (auth.user.role !== 'owner' && ownerId !== auth.user.id) {
		throw new ApiError(404, 'not_found', 'Device not found.');
	}
	const removed = removeDevice(id);
	if (!removed) throw new ApiError(404, 'not_found', 'Device not found.');
	if (id === auth.device.id) clearSessionCookie(event.cookies);
	return noContent();
});

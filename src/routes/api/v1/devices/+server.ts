import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { listDevices } from '#lib/server/services/auth.ts';

export const GET = api(async (event) => {
	// Owner (server admin) sees every device; everyone else sees only their own devices.
	const auth = requireAuth(event);
	return json({ devices: listDevices({ userId: auth.user.id, role: auth.user.role }) });
});

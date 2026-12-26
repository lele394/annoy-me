import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { getStatus } from '#lib/server/services/telemetry.ts';

export const GET = api(async (event) => {
	const auth = requireAuth(event);
	return json(getStatus(auth));
});

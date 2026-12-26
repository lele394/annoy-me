import { api, json, parseJson } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { heartbeat } from '#lib/server/services/telemetry.ts';
import { HeartbeatSchema } from '#lib/shared/schemas.ts';

export const POST = api(async (event) => {
	const auth = requireAuth(event);
	const input = await parseJson(event.request, HeartbeatSchema);
	return json(heartbeat(auth, input));
});

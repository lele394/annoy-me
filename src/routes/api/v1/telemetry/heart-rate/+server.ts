import { api, json, parseJson } from '#lib/server/http.ts';
import { requireOwner } from '#lib/server/guards.ts';
import { addHeartRateSample } from '#lib/server/services/telemetry.ts';
import { HeartRateCreateSchema } from '#lib/shared/schemas.ts';

export const POST = api(async (event) => {
	const auth = requireOwner(event);
	const input = await parseJson(event.request, HeartRateCreateSchema);
	const sample = addHeartRateSample(auth, input);
	return json({ sample }, 201);
});

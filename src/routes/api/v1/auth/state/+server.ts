import { api, json } from '#lib/server/http.ts';
import { clientIp } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { getInstallState } from '#lib/server/services/install.ts';

/** Public: does this install still need its first account? Drives the /join screen. */
export const GET = api((event) => {
	checkRateLimit(`install-state:${clientIp(event)}`, 120, 60 * 60 * 1000);
	return json(getInstallState());
});

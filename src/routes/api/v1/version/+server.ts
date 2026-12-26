import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { getVersionStatus } from '#lib/server/services/version.ts';

/**
 * Version info for Settings → Version: the build this server is running (version, commit,
 * commit subject, build time, build id) and the latest commit of the repo checkout on the server
 * (plus `rebuildNeeded` when the checkout is ahead of the running build). Any signed-in member.
 */
export const GET = api(async (event) => {
	requireAuth(event);
	return json(getVersionStatus());
});

import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { recomputeStorageUsage } from '#lib/server/services/storage.ts';

/**
 * Scan the server's DATA_DIR again, update the cached storage usage and return it. Any signed-in
 * member can ask for a fresh scan (Settings → Data & backups → Recompute).
 */
export const POST = api(async (event) => {
	const auth = requireAuth(event);
	checkRateLimit(`storage:recompute:${auth.user.id}`, 30, 60 * 60 * 1000);
	return json({ usage: await recomputeStorageUsage() });
});

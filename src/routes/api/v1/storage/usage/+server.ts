import { api, json } from '#lib/server/http.ts';
import { requireAuth } from '#lib/server/guards.ts';
import { getStorageUsage } from '#lib/server/services/storage.ts';

/**
 * Cached size of the server's DATA_DIR for Settings → Data & backups (any signed-in member).
 * Returns the last computed value ("computed X ago"); it computes once if nothing is cached yet.
 * Use POST /api/v1/storage/usage/recompute to scan the folder again.
 */
export const GET = api(async (event) => {
	requireAuth(event);
	return json({ usage: await getStorageUsage() });
});

import { api, json, parseJson } from '#lib/server/http.ts';
import { requireOwner } from '#lib/server/guards.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { logger } from '#lib/server/logger.ts';
import { clearSessionCookie } from '#lib/server/services/auth.ts';
import { resetInstall } from '#lib/server/services/install.ts';
import { InstallResetSchema } from '#lib/shared/schemas.ts';

/**
 * Owner only (user one / server admin): move the data directory into a backup set and start a
 * fresh install. Every session ends; the app returns to the "create the first account" screen.
 */
export const POST = api(async (event) => {
	const auth = requireOwner(event);
	checkRateLimit(`admin-reset:${auth.user.id}`, 3, 60 * 60 * 1000);
	await parseJson(event.request, InstallResetSchema);
	const result = resetInstall();
	clearSessionCookie(event.cookies);
	logger.warn('install_reset', {
		by: auth.user.role,
		backup: result.backupPath,
		counts: result.counts,
		mediaFiles: result.mediaFiles
	});
	return json({
		backupName: result.backupName,
		backupPath: result.backupPath,
		counts: result.counts,
		mediaFiles: result.mediaFiles
	});
});

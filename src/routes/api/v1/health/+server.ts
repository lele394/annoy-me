import { json } from '#lib/server/http.ts';
import { APP_BUILD } from '#lib/shared/version.ts';

/**
 * Public liveness check. `version` / `commit` / `buildId` identify the build the server is
 * running (the app polls this to notice a new deployment and to compare with its own build).
 */
export const GET = () =>
	json({
		status: 'ok',
		time: new Date().toISOString(),
		version: APP_BUILD.version,
		commit: APP_BUILD.commit,
		buildId: APP_BUILD.buildId
	});

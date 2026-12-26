// Build-time version info baked into this bundle by Vite (`define` in vite.config.ts /
// vitest.config.ts). The client bundle, the server build and the service worker of one build all
// carry the same values — so the app can compare "what this device is running" with
// `GET /api/v1/version` (the build the server is running right now).

import type { BuildInfo } from '#lib/shared/types.ts';

/** The build this code was compiled into. */
export const APP_BUILD: BuildInfo = {
	version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0-dev',
	commit: typeof __APP_COMMIT__ === 'string' ? __APP_COMMIT__ : '',
	commitSubject: typeof __APP_COMMIT_SUBJECT__ === 'string' ? __APP_COMMIT_SUBJECT__ : '',
	commitDate: typeof __APP_COMMIT_DATE__ === 'string' ? __APP_COMMIT_DATE__ : '',
	builtAt: typeof __APP_BUILT_AT__ === 'string' ? __APP_BUILT_AT__ : '',
	buildId: typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev',
	dirty: typeof __APP_DIRTY__ === 'boolean' ? __APP_DIRTY__ : false
};

/** "0.1.12 · 1fb8fa7" (or "0.1.12" when the build had no git info). */
export function formatBuild(build: Pick<BuildInfo, 'version' | 'commit'>): string {
	return build.commit ? `${build.version} · ${build.commit}` : build.version;
}

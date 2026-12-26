import { defineConfig } from 'vitest/config';
import { getBuildInfo } from './scripts/build-info.mjs';

const build = getBuildInfo();

export default defineConfig({
	define: {
		__BUILD_ID__: JSON.stringify(`test-${Date.now().toString(36)}`),
		__APP_VERSION__: JSON.stringify(build.version),
		__APP_COMMIT__: JSON.stringify(build.commit),
		__APP_COMMIT_SUBJECT__: JSON.stringify(build.commitSubject),
		__APP_COMMIT_DATE__: JSON.stringify(build.commitDate),
		__APP_DIRTY__: JSON.stringify(build.dirty),
		__APP_BUILT_AT__: JSON.stringify(build.builtAt)
	},
	test: {
		environment: 'node',
		include: ['tests/**/*.test.ts'],
		setupFiles: ['tests/setup.ts'],
		// Each test file gets its own temp DATA_DIR + module graph (see tests/setup.ts).
		isolate: true,
		testTimeout: 20_000,
		hookTimeout: 20_000
	}
});

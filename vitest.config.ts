import { defineConfig } from 'vitest/config';

export default defineConfig({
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

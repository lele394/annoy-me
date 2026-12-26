import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_BUILD } from '../src/lib/shared/version.ts';
import { getVersionStatus, readCheckout } from '../src/lib/server/services/version.ts';
import { bumpPatch } from '../scripts/bump-version.mjs';

describe('version info', () => {
	it('bakes the package version and build time into the app', () => {
		const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
			version: string;
		};
		expect(APP_BUILD.version).toBe(pkg.version);
		expect(APP_BUILD.version).toMatch(/^\d+\.\d+\.\d+/);
		expect(APP_BUILD.buildId).toBeTruthy();
		expect(Number.isNaN(Date.parse(APP_BUILD.builtAt))).toBe(false);
		expect(typeof APP_BUILD.dirty).toBe('boolean');
	});

	it('reports the running build and compares it with the repo checkout', () => {
		const status = getVersionStatus();
		expect(status.running).toEqual(APP_BUILD);
		if (status.checkout) {
			// In this repo the checkout is the commit the tests were built from → nothing to rebuild.
			expect(status.checkout.commit).toMatch(/^[0-9a-f]{4,}$/);
			expect(typeof status.checkout.commitSubject).toBe('string');
			expect(Number.isNaN(Date.parse(status.checkout.commitDate))).toBe(false);
			expect(status.rebuildNeeded).toBe(false);
		} else {
			// No git checkout (tarball / temp copy) → nothing to compare, no rebuild warning.
			expect(status.rebuildNeeded).toBe(false);
		}
	});

	it('reads the checkout commit from git when available', () => {
		const checkout = readCheckout();
		if (!checkout) return; // environments without git
		expect(checkout.commit).toMatch(/^[0-9a-f]{4,}$/);
		expect(checkout.commitSubject.length).toBeGreaterThan(0);
		expect(Number.isNaN(Date.parse(checkout.commitDate))).toBe(false);
	});

	it('bumps only the patch number', () => {
		expect(bumpPatch('0.1.0')).toBe('0.1.1');
		expect(bumpPatch('0.1.9')).toBe('0.1.10');
		expect(bumpPatch('1.2.3')).toBe('1.2.4');
		expect(bumpPatch('2.10.99')).toBe('2.10.100');
		expect(bumpPatch('1.2.3-rc.1')).toBe('1.2.4');
		expect(bumpPatch('')).toBe('0.1.0');
		expect(bumpPatch('not-a-version')).toBe('0.1.0');
	});
});

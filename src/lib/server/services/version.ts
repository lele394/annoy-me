import { execFileSync } from 'node:child_process';
import { findGit } from '../../../../scripts/build-info.mjs';
import { APP_BUILD } from '#lib/shared/version.ts';
import type { BuildInfo, CheckoutInfo, VersionResponse } from '#lib/shared/types.ts';

/** Info about the build the server is running (baked in at build time). */
export function getRunningBuild(): BuildInfo {
	return { ...APP_BUILD };
}

/**
 * Latest commit of the git checkout the server was started from (`WorkingDirectory` / cwd).
 * Returns null when there is no git checkout there (tarball/Docker deploys, no git installed…).
 * Runs `git log -1` on demand (cheap) so a `git pull` is noticed before the next rebuild.
 */
export function readCheckout(): CheckoutInfo | null {
	const git = findGit();
	if (!git) return null;
	try {
		const out = execFileSync(git, ['log', '-1', '--format=%h%x1f%s%x1f%cI'], {
			cwd: process.cwd(),
			encoding: 'utf8',
			timeout: 2500,
			stdio: ['ignore', 'pipe', 'ignore']
		}).trim();
		const [commit, commitSubject, commitDate] = out.split('\x1f');
		if (!commit) return null;
		return { commit, commitSubject: commitSubject ?? '', commitDate: commitDate ?? '' };
	} catch {
		return null;
	}
}

/**
 * What the server is running, what the checkout is on, and whether a rebuild is needed because
 * the checkout moved on (e.g. `git pull` + restart without running the build / `./install.sh`).
 */
export function getVersionStatus(): VersionResponse {
	const running = getRunningBuild();
	const checkout = readCheckout();
	const rebuildNeeded = Boolean(checkout && running.commit && checkout.commit !== running.commit);
	return { running, checkout, rebuildNeeded };
}

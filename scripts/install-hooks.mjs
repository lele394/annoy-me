#!/usr/bin/env node
// Point git's core.hooksPath at .githooks so the pre-commit version-bump hook is active.
// Safe to re-run; does nothing outside a git checkout. Runs automatically from `npm install`
// (the `prepare` script) and via `npm run hooks:install`.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

if (!fs.existsSync(path.join(ROOT, '.git')) || !fs.existsSync(path.join(ROOT, '.githooks', 'pre-commit'))) {
	console.log('install-hooks: no .git checkout / .githooks here — nothing to do.');
	process.exit(0);
}

// Under `sudo ./install.sh`, `npm ci` runs as root through sudo. Skip so we never leave a
// root-owned .git/config behind on the checkout (the hook is only a dev convenience; the
// checkout owner gets it by running `npm install` / `npm run hooks:install` as themselves).
if (typeof process.getuid === 'function' && process.getuid() === 0 && process.env.SUDO_USER) {
	console.log('install-hooks: sudo run — skipped (the checkout owner can run "npm run hooks:install").');
	process.exit(0);
}

/** `git` on PATH, or the usual Git for Windows install location when it is not on PATH. */
function findGit() {
	const probe = spawnSync('git', ['--version'], { cwd: ROOT, stdio: 'ignore' });
	if (!probe.error && probe.status === 0) return 'git';
	for (const candidate of [
		'C:\\Program Files\\Git\\cmd\\git.exe',
		'C:\\Program Files\\Git\\bin\\git.exe',
		'C:\\Program Files (x86)\\Git\\cmd\\git.exe'
	]) {
		if (fs.existsSync(candidate)) return candidate;
	}
	return null;
}

const git = findGit();
if (!git) {
	console.warn('install-hooks: git was not found — run "npm run hooks:install" after installing git.');
	process.exit(0);
}

const result = spawnSync(git, ['config', 'core.hooksPath', '.githooks'], { cwd: ROOT, stdio: 'inherit' });
if (result.error || result.status !== 0) {
	console.warn('install-hooks: could not set core.hooksPath — run "npm run hooks:install" later.');
	process.exit(0);
}
console.log('install-hooks: git hooks enabled (core.hooksPath = .githooks) — commits bump the patch version.');

// Build-time version info: package.json version + the current git commit (hash, subject, date,
// dirty flag). Used by vite.config.ts / vitest.config.ts (embedded into the app via `define`) and
// by standalone scripts (backup / reset manifests).
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let cachedGit;

/**
 * The git executable: `git` on PATH, or the usual Git for Windows install locations when Git is
 * not on PATH (common on Windows dev machines and in service environments).
 */
export function findGit() {
	if (cachedGit !== undefined) return cachedGit;
	const probe = spawnSync('git', ['--version'], { stdio: 'ignore', timeout: 3000 });
	if (!probe.error && probe.status === 0) {
		cachedGit = 'git';
		return cachedGit;
	}
	for (const candidate of [
		'C:\\Program Files\\Git\\cmd\\git.exe',
		'C:\\Program Files\\Git\\bin\\git.exe',
		'C:\\Program Files (x86)\\Git\\cmd\\git.exe'
	]) {
		if (fs.existsSync(candidate)) {
			cachedGit = candidate;
			return cachedGit;
		}
	}
	cachedGit = null;
	return cachedGit;
}

/** Version from package.json (the pre-commit hook bumps its patch part on every commit). */
export function readPackageVersion(root = ROOT) {
	try {
		const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
		return typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';
	} catch {
		return '0.0.0';
	}
}

function git(args, root) {
	const exe = findGit();
	if (!exe) return '';
	try {
		return execFileSync(exe, args, {
			cwd: root,
			encoding: 'utf8',
			timeout: 4000,
			stdio: ['ignore', 'pipe', 'ignore']
		}).trim();
	} catch {
		return '';
	}
}

/**
 * Build info for the current checkout. Without git (tarball/Docker build) the commit fields are
 * empty and `dirty` is false; the version still comes from package.json.
 */
export function getBuildInfo(root = ROOT) {
	const version = readPackageVersion(root);
	const commit = git(['rev-parse', '--short', 'HEAD'], root);
	const commitSubject = commit ? git(['log', '-1', '--format=%s'], root) : '';
	const commitDate = commit ? git(['log', '-1', '--format=%cI'], root) : '';
	const dirty = commit ? git(['status', '--porcelain', '--untracked-files=no'], root).length > 0 : false;
	return {
		version,
		commit,
		commitSubject,
		commitDate,
		dirty,
		builtAt: new Date().toISOString()
	};
}

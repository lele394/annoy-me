#!/usr/bin/env node
// Bump the patch version in package.json (+ package-lock.json). Runs from the .githooks/pre-commit
// hook on every commit, so the version shown in Settings / /api/v1/health / /api/v1/version
// increments automatically (the short commit hash is added at build time).
//
// Usage:
//   node scripts/bump-version.mjs --print   print the next version without writing anything
//   node scripts/bump-version.mjs           bump package.json + package-lock.json (hook mode; the
//                                           hook stages both files with `git add`)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** "0.1.9" → "0.1.10". Anything that isn't a plain x.y.z version becomes "0.1.0". */
export function bumpPatch(version) {
	const match = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? '').trim());
	if (!match) return '0.1.0';
	return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

/** Replace the first `count` occurrences of `"version": "<old>"` in a JSON text (keeps formatting). */
function replaceVersions(text, oldVersion, newVersion, count) {
	const needle = `"version": "${oldVersion}"`;
	let from = 0;
	let replaced = 0;
	let out = '';
	for (let i = 0; i < count; i += 1) {
		const idx = text.indexOf(needle, from);
		if (idx === -1) break;
		out += text.slice(from, idx) + `"version": "${newVersion}"`;
		from = idx + needle.length;
		replaced += 1;
	}
	out += text.slice(from);
	return { text: out, replaced };
}

function main(argv) {
	const pkgPath = path.join(ROOT, 'package.json');
	const lockPath = path.join(ROOT, 'package-lock.json');
	const pkgText = fs.readFileSync(pkgPath, 'utf8');
	const oldVersion = JSON.parse(pkgText).version;
	const newVersion = bumpPatch(oldVersion);

	if (argv.includes('--print')) {
		console.log(newVersion);
		return;
	}

	const pkg = replaceVersions(pkgText, oldVersion, newVersion, 1);
	if (pkg.replaced !== 1) throw new Error(`Could not find "version": "${oldVersion}" in package.json`);
	fs.writeFileSync(pkgPath, pkg.text, 'utf8');

	if (fs.existsSync(lockPath)) {
		const lockText = fs.readFileSync(lockPath, 'utf8');
		// package-lock.json carries the root version twice: top-level + packages[""].version.
		const lock = replaceVersions(lockText, oldVersion, newVersion, 2);
		if (lock.replaced > 0) fs.writeFileSync(lockPath, lock.text, 'utf8');
	}

	console.log(`  • version ${oldVersion} → ${newVersion}`);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
	try {
		main(process.argv.slice(2));
	} catch (err) {
		console.error(`bump-version: ${err instanceof Error ? err.message : String(err)}`);
		process.exit(1);
	}
}

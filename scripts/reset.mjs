#!/usr/bin/env node
// Reset the install: move the whole data directory into a backup set, then bootstrap a fresh
// install (same state as a brand-new `npm run setup`: two accounts, nobody joined yet).
// Usage: npm run reset -- --yes     (or run it in a terminal and type "reset")
//
// Stop the app server first if it is running (the data directory must not be in use).
// `.env` (VAPID keys, ORIGIN, retention settings) is never modified. Backup sets written here are
// named `reset-<stamp>/` and are never auto-pruned (unlike `npm run backup` sets).
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, dataDirFromEnv, loadEnv, openAppDb, seedInstall } from './_lib.mjs';
import { getBuildInfo } from './build-info.mjs';

loadEnv();

const args = process.argv.slice(2);
const assumeYes = args.includes('--yes') || args.includes('-y');
// Same table list as scripts/backup.mjs and the in-app reset manifest (install.ts COUNT_TABLES).
const COUNT_TABLES = [
	'users',
	'devices',
	'messages',
	'media',
	'location_samples',
	'heart_rate_samples',
	'countdown',
	'spicy_key',
	'spicy_items',
	'spicy_notes'
];

const dataDir = dataDirFromEnv();
const dbPath = path.join(dataDir, 'app.db');
if (!fs.existsSync(dbPath)) {
	console.error(`No install found at ${dbPath}. Nothing to reset (run "npm run setup" to create one).`);
	process.exit(1);
}

function stamp(date = new Date()) {
	return date.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
}

function allocateSetDir(backupRoot) {
	const base = `reset-${stamp()}`;
	for (let attempt = 1; attempt < 1000; attempt += 1) {
		const name = attempt === 1 ? base : `${base}-${attempt}`;
		const dir = path.join(backupRoot, name);
		if (!fs.existsSync(dir)) return { name, dir };
	}
	throw new Error('Could not allocate a backup folder');
}

function countFiles(dir) {
	if (!fs.existsSync(dir)) return 0;
	let files = 0;
	const walk = (current) => {
		for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
			const full = path.join(current, entry.name);
			if (entry.isDirectory()) walk(full);
			else files += 1;
		}
	};
	walk(dir);
	return files;
}

function moveDir(from, to) {
	try {
		fs.renameSync(from, to);
		return;
	} catch (err) {
		if (err.code !== 'EXDEV') throw err;
	}
	fs.cpSync(from, to, { recursive: true });
	fs.rmSync(from, { recursive: true, force: true });
}

// Snapshot what is being moved (read-only; safe while the server is running).
const counts = {};
let readDb;
try {
	readDb = new DatabaseSync(dbPath, { readOnly: true });
	for (const table of COUNT_TABLES) {
		try {
			counts[table] = readDb.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
		} catch {
			counts[table] = null;
		}
	}
	readDb.close();
} catch (err) {
	try {
		readDb?.close();
	} catch {
		// ignore
	}
	console.error(`Could not read the database: ${err.message}`);
	process.exit(1);
}

const backupRoot = path.resolve(ROOT, process.env.BACKUP_DIR || 'backups');
console.log('');
console.log('Reset this install?');
console.log(`  • Data:    ${dataDir}`);
console.log(
	`  • Moving:  ${counts.messages ?? '?'} message(s), ${counts.media ?? '?'} picture(s)/media, ${counts.devices ?? '?'} device(s), ${counts.users ?? '?'} account(s)`
);
console.log(`  • Backup:  ${backupRoot}\\reset-<timestamp>\\  (app.db, uploads/, trips/, manifest.json)`);
console.log('  • After:   fresh install — two accounts, nobody joined yet; .env is not changed');
console.log('  • Every device is signed out. Stop the app server before resetting if it is running.');
console.log('');

if (!assumeYes) {
	if (!process.stdin.isTTY) {
		console.error('Refusing to reset without confirmation. Re-run with: npm run reset -- --yes');
		process.exit(1);
	}
	const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
	const answer = (await rl.question('Type "reset" to continue: ')).trim().toLowerCase();
	rl.close();
	if (answer !== 'reset') {
		console.log('Cancelled — nothing was changed.');
		process.exit(1);
	}
}

let set;
try {
	fs.mkdirSync(backupRoot, { recursive: true });
	set = allocateSetDir(backupRoot);
	fs.mkdirSync(set.dir, { recursive: true });
} catch (err) {
	console.error(`Could not create the backup folder: ${err.message}`);
	process.exit(1);
}

const payloadDir = path.join(set.dir, 'data');
try {
	moveDir(dataDir, payloadDir);
} catch (err) {
	console.error(
		`Could not move the data directory into the backup: ${err.message}\n` +
			'Stop the app server that is using it and try again. Your data is unchanged.'
	);
	try {
		fs.rmSync(set.dir, { recursive: true, force: true });
	} catch {
		// ignore
	}
	process.exit(1);
}

let mediaFiles = 0;
try {
	mediaFiles =
		countFiles(path.join(payloadDir, 'uploads')) + countFiles(path.join(payloadDir, 'trips'));
	fs.mkdirSync(dataDir, { recursive: true });
	const fresh = openAppDb(dataDir);
	seedInstall(fresh);
	fresh.close();
	fs.writeFileSync(
		path.join(set.dir, 'manifest.json'),
		JSON.stringify(
			{
				createdAt: new Date().toISOString(),
				reason: 'install-reset',
				appVersion: getBuildInfo().version,
				appCommit: getBuildInfo().commit,
				counts,
				mediaFiles
			},
			null,
			2
		)
	);
} catch (err) {
	// Put the original data back if the fresh install could not be created.
	try {
		fs.rmSync(dataDir, { recursive: true, force: true });
		moveDir(payloadDir, dataDir);
		fs.rmSync(set.dir, { recursive: true, force: true });
	} catch {
		// keep the backup even if rollback fails
	}
	console.error(`Reset failed: ${err.message}\nYour data was left in place (or in ${set.dir}).`);
	process.exit(1);
}

console.log('Install reset.');
console.log(`  • Backup saved: ${path.relative(ROOT, set.dir) || set.dir}  (${mediaFiles} media file(s))`);
console.log('  • Fresh install ready: 2 accounts, nobody joined yet');
console.log('');
console.log('Next steps:');
console.log('  1. Start (or restart) the server: npm run dev  (or npm start)');
console.log("  2. Open the app and create the first account — you'll get a 24-hour invite link for your person.");
console.log('');

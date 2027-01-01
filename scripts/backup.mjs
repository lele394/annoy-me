#!/usr/bin/env node
// Consistent SQLite backup + uploads copy + manifest. Keeps the newest 14 backup sets.
// Usage: npm run backup            (BACKUP_DIR env or ./backups)
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { ROOT, dataDirFromEnv, loadEnv } from './_lib.mjs';
import { getBuildInfo } from './build-info.mjs';

loadEnv();

const dataDir = dataDirFromEnv();
const dbPath = path.join(dataDir, 'app.db');
const uploadsDir = path.join(dataDir, 'uploads');
// Trip uploads live in their own per-trip folders next to uploads/.
const tripsDir = path.join(dataDir, 'trips');
// Spicy ciphertext files: encrypted on the devices, so a backup only ever contains ciphertext.
const spicyDir = path.join(dataDir, 'spicy');
// Temporary encrypted Chat relay blobs (kept alongside the backup DB so pending envelopes stay consistent).
const chatDir = path.join(dataDir, 'chat');
if (!fs.existsSync(dbPath)) {
	console.error(`No database at ${dbPath}. Run "npm run setup" first.`);
	process.exit(1);
}
const backupRoot = path.resolve(ROOT, process.env.BACKUP_DIR || 'backups');
fs.mkdirSync(backupRoot, { recursive: true });

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
const setDir = path.join(backupRoot, `backup-${stamp}`);
fs.mkdirSync(setDir, { recursive: true });

const target = path.join(setDir, 'app.db');
const source = new DatabaseSync(dbPath, { readOnly: true });
const pages = await backup(source, target);
const counts = {};
// Same table list as scripts/reset.mjs and the in-app reset manifest (install.ts COUNT_TABLES).
for (const table of [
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
]) {
	try {
		counts[table] = source.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
	} catch {
		counts[table] = null;
	}
}
source.close();

function countFiles(dir) {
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

let mediaFiles = 0;
let uploadFiles = 0;
let tripFiles = 0;
if (fs.existsSync(uploadsDir)) {
	const destUploads = path.join(setDir, 'uploads');
	fs.cpSync(uploadsDir, destUploads, { recursive: true });
	uploadFiles = countFiles(destUploads);
}
if (fs.existsSync(tripsDir)) {
	const destTrips = path.join(setDir, 'trips');
	fs.cpSync(tripsDir, destTrips, { recursive: true });
	tripFiles = countFiles(destTrips);
}
mediaFiles = uploadFiles + tripFiles;
let spicyFiles = 0;
if (fs.existsSync(spicyDir)) {
	const destSpicy = path.join(setDir, 'spicy');
	fs.cpSync(spicyDir, destSpicy, { recursive: true });
	const walk = (dir) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else spicyFiles += 1;
		}
	};
	walk(destSpicy);
}
let chatFiles = 0;
if (fs.existsSync(chatDir)) {
	const destChat = path.join(setDir, 'chat');
	fs.cpSync(chatDir, destChat, { recursive: true });
	const walk = (dir) => {
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else chatFiles += 1;
		}
	};
	walk(destChat);
}
fs.writeFileSync(
	path.join(setDir, 'manifest.json'),
	JSON.stringify(
		{
			createdAt: new Date().toISOString(),
			pages,
			counts,
			mediaFiles,
			uploadFiles,
			tripFiles,
			spicyFiles,
			chatFiles,
			appVersion: getBuildInfo().version,
			appCommit: getBuildInfo().commit
		},
		null,
		2
	)
);

// Prune old backup sets (keep newest 14).
const sets = fs
	.readdirSync(backupRoot, { withFileTypes: true })
	.filter((e) => e.isDirectory() && e.name.startsWith('backup-'))
	.map((e) => e.name)
	.sort()
	.reverse();
for (const old of sets.slice(14)) {
	fs.rmSync(path.join(backupRoot, old), { recursive: true, force: true });
}

console.log(`Backup written to ${setDir}`);
console.log(`  ${JSON.stringify(counts)} · ${mediaFiles} media file(s) (${uploadFiles} uploads, ${tripFiles} trip files) · ${spicyFiles} Spicy file(s) (ciphertext) · ${chatFiles} Chat relay file(s) · ${pages} page(s)`);

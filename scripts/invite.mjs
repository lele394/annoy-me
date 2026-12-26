#!/usr/bin/env node
// Mint a one-time invite link (server admin / CLI).
// Usage: npm run invite -- --role owner|partner [--hours 24] [--kind person|device]
//
// There are only ever two people. A `person` invite lets someone join (claim their account)
// once; after that, links for that account can only be `device` links (add a device, never
// change the name). By default the CLI picks `person` while the account is unclaimed and
// `device` once it has joined.
import os from 'node:os';
import { loadEnv, newId, newToken, openAppDb, originFromEnv, sha256hex } from './_lib.mjs';

loadEnv();

function arg(name, fallback) {
	const index = process.argv.indexOf(`--${name}`);
	if (index !== -1 && process.argv[index + 1]) return process.argv[index + 1];
	return fallback;
}

const role = arg('role', 'partner');
if (role !== 'owner' && role !== 'partner') {
	console.error('Error: --role must be "owner" or "partner".');
	process.exit(1);
}
const kindArg = arg('kind', '');
if (kindArg && kindArg !== 'person' && kindArg !== 'device') {
	console.error('Error: --kind must be "person" or "device".');
	process.exit(1);
}
const hoursRaw = Number(arg('hours', '24'));
const hours = Number.isFinite(hoursRaw) ? Math.min(168, Math.max(1, Math.trunc(hoursRaw))) : 24;

let db;
try {
	db = openAppDb();
} catch (err) {
	console.error(`Could not open the database: ${err.message}`);
	process.exit(1);
}
const user = db.prepare('SELECT id, display_name, claimed_at FROM users WHERE role = ?').get(role);
if (!user) {
	console.error('No users found. Run "npm run setup" first.');
	process.exit(1);
}
const claimed = user.claimed_at !== null;
const kind = kindArg || (claimed ? 'device' : 'person');
if (kind === 'person' && claimed) {
	console.error(
		`${user.display_name} (${role}) has already joined — a person can only be invited once.\n` +
			'Create a device link for their account instead: npm run invite -- --role ' +
			role +
			' --kind device'
	);
	db.close();
	process.exit(1);
}

const now = Date.now();
const code = newToken();
const id = newId('inv');
const expiresAt = now + hours * 60 * 60 * 1000;
db.exec('BEGIN IMMEDIATE');
try {
	if (kind === 'person') {
		// Only one live person invite per account: a new link replaces older unused ones.
		db.prepare("DELETE FROM invites WHERE role = ? AND kind = 'person' AND used_at IS NULL").run(role);
	}
	db.prepare(
		'INSERT INTO invites (id, code_hash, role, kind, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, NULL, ?, ?)'
	).run(id, sha256hex(code), role, kind, now, expiresAt);
	db.exec('COMMIT');
} catch (err) {
	db.exec('ROLLBACK');
	db.close();
	console.error(`Could not create the invite: ${err.message}`);
	process.exit(1);
}
db.close();

const origin = originFromEnv();
const url = `${origin}/join/${code}`;
console.log('');
if (kind === 'person') {
	console.log(
		`One-time ${role} invite for ${user.display_name} — first join, valid for ${hours} h, single use:`
	);
} else {
	console.log(
		`Device link for ${role} (${user.display_name}) — adds one device to that account, valid for ${hours} h, single use:`
	);
	if (claimed) {
		console.log('They have already joined: this link cannot change their name or settings.');
	}
}
console.log('');
console.log(`  ${url}`);

// When ORIGIN points at localhost, also print links for this machine's LAN addresses so a
// phone on the same Wi-Fi can open the invite (dev server listens on all interfaces via --host).
try {
	const parsed = new URL(origin);
	if (['localhost', '127.0.0.1', '0.0.0.0', '[::]', '::'].includes(parsed.hostname)) {
		const lanAddresses = Object.values(os.networkInterfaces())
			.flat()
			.filter((iface) => iface && iface.family === 'IPv4' && !iface.internal)
			.map((iface) => iface.address);
		if (lanAddresses.length > 0) {
			console.log('');
			console.log('  On your phone (same Wi-Fi, dev only):');
			for (const address of lanAddresses) {
				console.log(`  ${parsed.protocol}//${address}:${parsed.port || 80}/join/${code}`);
			}
			console.log('');
			console.log('  LAN http is fine for joining and messaging. Geolocation, push notifications');
			console.log('  and the offline app need HTTPS (use a tunnel or the deployed server).');
		}
	}
} catch {
	// ignore malformed ORIGIN; the main URL above already used it
}

console.log('');
console.log('Send it privately. It cannot be shown again — create a new one if it leaks.');

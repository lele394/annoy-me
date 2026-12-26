#!/usr/bin/env node
// Create .env (with VAPID keys), the data directory, the SQLite database and the two users.
import fs from 'node:fs';
import path from 'node:path';
import { generateVAPIDKeys } from 'web-push';
import {
	ENV_FILE,
	ROOT,
	dataDirFromEnv,
	loadEnv,
	openAppDb,
	seedInstall
} from './_lib.mjs';

const fileEnv = loadEnv();
const changes = [];
const additions = {};

if (!fs.existsSync(ENV_FILE)) {
	additions.ORIGIN = 'http://localhost:5173';
	additions.DATA_DIR = './data';
	additions.LOCATION_RETENTION_DAYS = '30';
	additions.MESSAGE_RETENTION_COUNT = '200';
	additions.LOG_LEVEL = 'info';
	additions.PUSH_ENABLED = 'true';
	changes.push('Created .env');
}

const current = { ...fileEnv, ...additions };
if (!current.VAPID_PUBLIC_KEY || !current.VAPID_PRIVATE_KEY) {
	const keys = generateVAPIDKeys();
	additions.VAPID_PUBLIC_KEY = keys.publicKey;
	additions.VAPID_PRIVATE_KEY = keys.privateKey;
	changes.push('Generated VAPID keys');
}
if (!current.VAPID_SUBJECT) {
	additions.VAPID_SUBJECT = 'mailto:owner@example.com';
}
if (!current.PUSH_ENABLED) additions.PUSH_ENABLED = 'true';

if (Object.keys(additions).length > 0) {
	let text = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8') : '';
	if (text && !text.endsWith('\n')) text += '\n';
	for (const [key, value] of Object.entries(additions)) {
		if (!text.includes(`\n${key}=`) && !text.startsWith(`${key}=`)) {
			text += `${key}=${value}\n`;
			process.env[key] = value;
		}
	}
	fs.writeFileSync(ENV_FILE, text, { encoding: 'utf8', mode: 0o600 });
}

loadEnv();
const dataDir = dataDirFromEnv();
const db = openAppDb(dataDir);
const now = Date.now();

seedInstall(db, {
	ownerName: process.env.OWNER_NAME?.trim() || 'Me',
	partnerName: process.env.PARTNER_NAME?.trim() || 'Partner'
});

const rows = db.prepare('SELECT role, display_name, claimed_at FROM users ORDER BY role').all();
db.close();

console.log('Annoy Me setup');
for (const change of changes) console.log(`  • ${change}`);
console.log(`  • Data directory: ${path.relative(ROOT, dataDir) || '.'}`);
console.log(
	`  • Accounts: ${rows
		.map((u) => `${u.role}="${u.display_name}" (${u.claimed_at === null ? 'not joined yet' : 'joined'})`)
		.join(', ')}`
);
console.log('');
console.log('Next steps:');
if (rows.every((u) => u.claimed_at === null)) {
	console.log('  1. npm run dev  → open the app, create the first account (user one)');
	console.log('     → you get a 24-hour invite link for user two to send them.');
} else {
	console.log('  1. npm run invite -- --role owner   → device link / recovery link if you need one');
}
console.log('  (admin recovery: npm run invite -- --role owner|partner [--kind person|device])');

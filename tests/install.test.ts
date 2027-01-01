import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/lib/server/config.ts';
import { db } from '../src/lib/server/db/index.ts';
import { makeClientId, seedPair } from './helpers.ts';

let auth: typeof import('../src/lib/server/services/auth.ts');
let install: typeof import('../src/lib/server/services/install.ts');
let messages: typeof import('../src/lib/server/services/messages.ts');

beforeAll(async () => {
	auth = await import('../src/lib/server/services/auth.ts');
	install = await import('../src/lib/server/services/install.ts');
	messages = await import('../src/lib/server/services/messages.ts');
	seedPair('Alex', 'Sam');
});

function count(table: string): number {
	return (db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

function freshClaims(): void {
	db()
		.prepare(
			"UPDATE users SET claimed_at = NULL, display_name = CASE role WHEN 'owner' THEN 'Me' ELSE 'Partner' END"
		)
		.run();
	db().prepare('DELETE FROM invites').run();
}

describe('install reset (backup + fresh state)', () => {
	it('moves the whole data dir into a backup and leaves a fresh, unclaimed install', () => {
		freshClaims();
		const first = auth.registerFirstAccount({ displayName: 'Alex', deviceName: 'Pixel' }, null);
		const code = first.invite.url.split('/join/')[1];
		const second = auth.redeemInvite({ code, deviceName: 'iPhone', displayName: 'Sam' }, null);
		const ownerAuth = auth.resolveSession(first.token)!.auth;
		const partnerAuth = auth.resolveSession(second.token)!.auth;
		messages.createMessage(ownerAuth, { clientId: makeClientId(), kind: 'notify', body: 'hello' });
		messages.createMessage(partnerAuth, { clientId: makeClientId(), kind: 'silent', body: 'hi back' });
		fs.writeFileSync(path.join(config.uploadsDir, 'keep-me.webp'), 'fake-image-bytes');
		fs.mkdirSync(path.join(config.tripsDir, 'trip_keep'), { recursive: true });
		fs.writeFileSync(path.join(config.tripsDir, 'trip_keep', 'keep-me-trip.webp'), 'fake-trip-bytes');
		fs.mkdirSync(config.spicyDir, { recursive: true });
		fs.writeFileSync(path.join(config.spicyDir, 'keep-me-cipher.bin'), 'fake-ciphertext-bytes');

		const before = {
			users: count('users'),
			devices: count('devices'),
			messages: count('messages'),
			media: count('media')
		};
		expect(before.messages).toBe(2);
		expect(before.devices).toBe(2);
		expect(count('sessions')).toBe(2);
		expect(count('invites')).toBe(1);

		const result = install.resetInstall();
		expect(result.backupName.startsWith('reset-')).toBe(true);
		expect(result.backupDir).toBe(path.join(config.backupDir, result.backupName));
		expect(result.backupPath).toBe(
			path.relative(process.cwd(), result.backupDir).split(path.sep).join('/')
		);
		expect(result.counts).toMatchObject(before);
		expect(result.mediaFiles).toBe(2);

		// --- the backup holds the complete old install: DB, uploads, trips and a manifest
		const backupData = path.join(result.backupDir, 'data');
		expect(fs.existsSync(path.join(backupData, 'app.db'))).toBe(true);
		expect(fs.readFileSync(path.join(backupData, 'uploads', 'keep-me.webp'), 'utf8')).toBe(
			'fake-image-bytes'
		);
		expect(fs.readFileSync(path.join(backupData, 'trips', 'trip_keep', 'keep-me-trip.webp'), 'utf8')).toBe(
			'fake-trip-bytes'
		);
		// Spicy ciphertext files are moved into the backup too (still ciphertext — never plaintext).
		expect(fs.readFileSync(path.join(backupData, 'spicy', 'keep-me-cipher.bin'), 'utf8')).toBe(
			'fake-ciphertext-bytes'
		);
		const manifest = JSON.parse(fs.readFileSync(path.join(result.backupDir, 'manifest.json'), 'utf8'));
		expect(manifest).toMatchObject({ reason: 'install-reset', mediaFiles: 2 });
		expect(manifest.counts.messages).toBe(2);
		const oldDb = new DatabaseSync(path.join(backupData, 'app.db'), { readOnly: true });
		const oldMessages = oldDb.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number };
		const oldNames = oldDb.prepare('SELECT role, display_name FROM users ORDER BY role').all() as Array<{
			role: string;
			display_name: string;
		}>;
		oldDb.close();
		expect(oldMessages.n).toBe(2);
		expect(oldNames).toEqual([
			{ role: 'owner', display_name: 'Alex' },
			{ role: 'partner', display_name: 'Sam' }
		]);

		// --- the fresh install: migrations applied, two unclaimed placeholder accounts, no data
		for (const table of ['devices', 'sessions', 'invites', 'messages', 'media', 'stickers', 'push_subscriptions', 'push_jobs']) {
			expect(count(table), table).toBe(0);
		}
		const users = db()
			.prepare('SELECT id, role, display_name, claimed_at FROM users ORDER BY role')
			.all() as Array<{ id: string; role: string; display_name: string; claimed_at: number | null }>;
		expect(users).toEqual([
			{ id: 'usr_owner', role: 'owner', display_name: 'Me', claimed_at: null },
			{ id: 'usr_partner', role: 'partner', display_name: 'Partner', claimed_at: null }
		]);
		expect(count('sharing_settings')).toBe(2);
		expect(count('schema_migrations')).toBe(22);
		expect(count('countdown')).toBe(0);
		expect(count('spicy_items')).toBe(0);
		expect(count('spicy_notes')).toBe(0);
		expect(count('spicy_key')).toBe(0);
		// Fresh installs include trip media in the timeline and start with the 50 / 25 window.
		const defaults = db()
			.prepare('SELECT include_trip_media, timeline_window, timeline_step, accent_color FROM users')
			.all() as Array<{
			include_trip_media: number;
			timeline_window: number;
			timeline_step: number;
			accent_color: string | null;
		}>;
		expect(defaults.every((row) => row.include_trip_media === 1)).toBe(true);
		expect(defaults.every((row) => row.timeline_window === 50 && row.timeline_step === 25)).toBe(true);
		expect(defaults.every((row) => row.accent_color === null)).toBe(true);
		expect(fs.existsSync(config.uploadsDir)).toBe(true);
		expect(fs.readdirSync(config.uploadsDir)).toEqual([]);
		expect(fs.existsSync(config.tripsDir)).toBe(true);
		expect(fs.readdirSync(config.tripsDir)).toEqual([]);

		// --- old sessions are dead; the install is back at the first-account screen
		expect(auth.resolveSession(first.token)).toBeNull();
		expect(auth.resolveSession(second.token)).toBeNull();
		expect(install.getInstallState().firstAccountAvailable).toBe(true);

		// --- and onboarding works again from scratch
		const again = auth.registerFirstAccount({ displayName: 'Riley', deviceName: 'New phone' }, null);
		expect(again.user).toEqual({
			id: 'usr_owner',
			role: 'owner',
			displayName: 'Riley',
			accentColor: '#6b9bff'
		});
		expect(again.invite.kind).toBe('person');
		expect(install.getInstallState().firstAccountAvailable).toBe(false);
		const againCode = again.invite.url.split('/join/')[1];
		const joined = auth.redeemInvite({ code: againCode, deviceName: 'Second phone', displayName: 'Jules' }, null);
		expect(joined.user).toEqual({
			id: 'usr_partner',
			role: 'partner',
			displayName: 'Jules',
			accentColor: '#ff6b5c'
		});

		// A second reset never overwrites the first backup.
		const secondReset = install.resetInstall();
		expect(secondReset.backupDir).not.toBe(result.backupDir);
		expect(fs.existsSync(path.join(result.backupDir, 'manifest.json'))).toBe(true);
		expect(fs.existsSync(path.join(secondReset.backupDir, 'manifest.json'))).toBe(true);
		expect(install.getInstallState().firstAccountAvailable).toBe(true);
	});
});

import crypto from 'node:crypto';
import { db } from '../src/lib/server/db/index.ts';
import { resolveAccentColor } from '../src/lib/shared/accents.ts';
import type { AuthContext } from '../src/lib/server/services/auth.ts';

export const OWNER = 'usr_owner';
export const PARTNER = 'usr_partner';

let seeded = false;

/** Create the two users and the default sharing row once per test file. */
export function seedPair(ownerName = 'Alex', partnerName = 'Sam'): void {
	if (seeded) return;
	seeded = true;
	const now = Date.now();
	const d = db();
	d.prepare(
		'INSERT OR IGNORE INTO users (id, role, display_name, created_at, include_trip_media) VALUES (?, ?, ?, ?, 1)'
	).run(OWNER, 'owner', ownerName, now);
	d.prepare(
		'INSERT OR IGNORE INTO users (id, role, display_name, created_at, include_trip_media) VALUES (?, ?, ?, ?, 1)'
	).run(PARTNER, 'partner', partnerName, now);
	const insertSharing = d.prepare(
		`INSERT OR IGNORE INTO sharing_settings
		   (user_id, location_enabled, share_history, history_hours, share_battery, share_heart_rate, telemetry_epoch, updated_at)
		 VALUES (?, 1, 1, 24, 1, 1, 0, ?)`
	);
	insertSharing.run(OWNER, now);
	insertSharing.run(PARTNER, now);
}

/** Insert a device with one active session (and return its id) without going through the invite flow. */
export function makeDevice(userId: string, name = 'Test device', platform: 'ios' | 'android' | 'other' = 'android'): string {
	const id = `dev_${crypto.randomBytes(8).toString('base64url')}`;
	const now = Date.now();
	db()
		.prepare(
			'INSERT INTO devices (id, user_id, name, platform, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)'
		)
		.run(id, userId, name, platform, now, now);
	db()
		.prepare(
			'INSERT INTO sessions (id, user_id, device_id, created_at, last_used_at, expires_at) VALUES (?, ?, ?, ?, ?, 0)'
		)
		.run(`sess_${crypto.randomBytes(12).toString('base64url')}`, userId, id, now, now);
	return id;
}

/** Build an AuthContext for a role (fresh device + session id that does not need to exist). */
export function authFor(role: 'owner' | 'partner'): AuthContext {
	seedPair();
	const isOwner = role === 'owner';
	const deviceId = makeDevice(isOwner ? OWNER : PARTNER);
	const user = db()
		.prepare('SELECT id, role, display_name, accent_color FROM users WHERE role = ?')
		.get(role) as {
		id: string;
		role: 'owner' | 'partner';
		display_name: string;
		accent_color: string | null;
	};
	return {
		user: {
			id: user.id,
			role: user.role,
			displayName: user.display_name,
			accentColor: resolveAccentColor(user.role, user.accent_color)
		},
		device: { id: deviceId, name: 'Test device', platform: isOwner ? 'android' : 'ios' },
		sessionId: 'test-session',
		token: 'test-token'
	};
}

export function makeClientId(): string {
	return crypto.randomUUID();
}

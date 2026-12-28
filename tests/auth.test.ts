import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../src/lib/server/db/index.ts';
import { ApiError } from '../src/lib/server/http.ts';
import { sha256hex } from '../src/lib/server/ids.ts';
import { ProfilePatchSchema } from '../src/lib/shared/schemas.ts';
import { seedPair } from './helpers.ts';

let auth: typeof import('../src/lib/server/services/auth.ts');
let installSvc: typeof import('../src/lib/server/services/install.ts');

beforeAll(async () => {
	seedPair('Alex', 'Sam');
	auth = await import('../src/lib/server/services/auth.ts');
	installSvc = await import('../src/lib/server/services/install.ts');
});

function expectApiError(fn: () => unknown, status: number, code: string): void {
	try {
		fn();
	} catch (err) {
		expect(err).toBeInstanceOf(ApiError);
		expect((err as ApiError).status).toBe(status);
		expect((err as ApiError).code).toBe(code);
		return;
	}
	throw new Error('expected ApiError');
}

/** Put the pair back into "nobody has joined yet" and drop all invites (devices stay). */
function resetClaims(): void {
	db().prepare('UPDATE users SET claimed_at = NULL').run();
	db().prepare('DELETE FROM invites').run();
}

function claimedAt(role: 'owner' | 'partner'): number | null {
	return (db().prepare('SELECT claimed_at FROM users WHERE role = ?').get(role) as { claimed_at: number | null })
		.claimed_at;
}

describe('invites', () => {
	it('creates a one-time person invite with a URL and stores only a hash', () => {
		resetClaims();
		const invite = auth.createInvite({
			role: 'partner',
			createdBy: 'usr_owner',
			actorRole: 'owner',
			expiresInHours: 24
		});
		expect(invite.kind).toBe('person');
		expect(invite.url).toBe(`http://localhost:5173/join/${invite.code}`);
		expect(invite.role).toBe('partner');
		expect(invite.code.length).toBeGreaterThanOrEqual(40);
		const row = db().prepare('SELECT code_hash, kind FROM invites WHERE id = ?').get(invite.id) as {
			code_hash: string;
			kind: string;
		};
		expect(row.kind).toBe('person');
		expect(row.code_hash).not.toContain(invite.code);
		expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/);
	});

	it('redeems a person invite into a device + session, claims the account, and resolves the session', () => {
		resetClaims();
		const invite = auth.createInvite({ role: 'partner', createdBy: null });
		expect(invite.kind).toBe('person');
		const result = auth.redeemInvite(
			{ code: invite.code, deviceName: 'Sam iPhone', platform: 'ios', displayName: 'Sammy' },
			'TestAgent/1.0'
		);
		expect(result.user).toEqual({
			id: 'usr_partner',
			role: 'partner',
			displayName: 'Sammy',
			accentColor: '#ff6b5c'
		});
		expect(result.device.platform).toBe('ios');
		expect(result.kind).toBe('person');
		expect(claimedAt('partner')).not.toBeNull();
		const resolved = auth.resolveSession(result.token);
		expect(resolved).not.toBeNull();
		expect(resolved!.auth.user.role).toBe('partner');
		expect(resolved!.auth.device.id).toBe(result.device.id);
		// The raw token is never stored as the session id.
		const sessions = db().prepare('SELECT id FROM sessions').all() as Array<{ id: string }>;
		expect(sessions.some((s) => s.id === result.token)).toBe(false);
	});

	it('rejects reuse, expiry and unknown codes', () => {
		resetClaims();
		const invite = auth.createInvite({ role: 'partner', createdBy: null });
		auth.redeemInvite({ code: invite.code, deviceName: 'Once' }, null);
		expectApiError(
			() => auth.redeemInvite({ code: invite.code, deviceName: 'Twice' }, null),
			410,
			'invite_used'
		);

		const now = Date.now();
		db()
			.prepare(
				'INSERT INTO invites (id, code_hash, role, created_at, expires_at) VALUES (?, ?, ?, ?, ?)'
			)
			.run('inv_expired', sha256hex('expired-code-1234567890'), 'partner', now - 2000, now - 1000);
		expectApiError(
			() => auth.redeemInvite({ code: 'expired-code-1234567890', deviceName: 'Late' }, null),
			410,
			'invite_expired'
		);
		expectApiError(
			() => auth.redeemInvite({ code: 'not-a-real-code-000000', deviceName: 'Nope' }, null),
			400,
			'invite_invalid'
		);
	});

	it('infers platform from the user agent when not supplied', () => {
		resetClaims();
		const invite = auth.createInvite({ role: 'owner', createdBy: null });
		const result = auth.redeemInvite(
			{ code: invite.code, deviceName: 'UA device' },
			'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'
		);
		expect(result.device.platform).toBe('ios');
	});

	it('locks each person after their first join: no more person invites, ever', () => {
		resetClaims();
		const invite = auth.createInvite({ role: 'partner', createdBy: null });
		auth.redeemInvite({ code: invite.code, deviceName: 'First phone', displayName: 'Sam' }, null);
		expect(claimedAt('partner')).not.toBeNull();

		// The other person can no longer mint a person invite for them (default or explicit).
		expectApiError(
			() => auth.createInvite({ role: 'partner', createdBy: 'usr_owner', actorRole: 'owner' }),
			409,
			'already_claimed'
		);
		expectApiError(
			() =>
				auth.createInvite({
					role: 'partner',
					kind: 'person',
					createdBy: 'usr_owner',
					actorRole: 'owner'
				}),
			409,
			'already_claimed'
		);
		// The server admin CLI cannot create a second person invite either.
		expectApiError(() => auth.createInvite({ role: 'partner', kind: 'person', createdBy: null }), 409, 'already_claimed');

		// Even a hand-crafted person invite cannot re-claim the account.
		const now = Date.now();
		const staleCode = 'stale-person-invite-code-1234567890';
		db()
			.prepare(
				"INSERT INTO invites (id, code_hash, role, kind, created_by, created_at, expires_at) VALUES ('inv_stale', ?, 'partner', 'person', NULL, ?, ?)"
			)
			.run(sha256hex(staleCode), now, now + 60_000);
		expectApiError(
			() => auth.redeemInvite({ code: staleCode, deviceName: 'New B', displayName: 'Not Sam' }, null),
			409,
			'already_claimed'
		);
		// Name unchanged, claimed timestamp unchanged.
		const row = db().prepare("SELECT display_name FROM users WHERE role = 'partner'").get() as {
			display_name: string;
		};
		expect(row.display_name).toBe('Sam');
	});

	it('lets each person add devices to their own account; device links never change the name', () => {
		resetClaims();
		const first = auth.createInvite({ role: 'partner', createdBy: null });
		auth.redeemInvite({ code: first.code, deviceName: 'Her iPhone', displayName: 'Sam' }, null);

		// Partner adds a device to her own account.
		const ownLink = auth.createInvite({
			role: 'partner',
			createdBy: 'usr_partner',
			actorRole: 'partner'
		});
		expect(ownLink.kind).toBe('device');
		const added = auth.redeemInvite(
			{ code: ownLink.code, deviceName: 'Her iPad', displayName: 'Renamed By Device' },
			null
		);
		expect(added.user.displayName).toBe('Sam');
		expect(added.kind).toBe('device');
		expect(claimedAt('partner')).not.toBeNull();

		// Owner tries to mint a device link for the partner's account → forbidden.
		expectApiError(
			() =>
				auth.createInvite({
					role: 'partner',
					kind: 'device',
					createdBy: 'usr_owner',
					actorRole: 'owner'
				}),
			403,
			'forbidden'
		);
		// Partner tries to mint a device link for the owner's account → forbidden.
		expectApiError(
			() =>
				auth.createInvite({
					role: 'owner',
					kind: 'device',
					createdBy: 'usr_partner',
					actorRole: 'partner'
				}),
			403,
			'forbidden'
		);
		// A person invite for your own role is rejected.
		expectApiError(
			() =>
				auth.createInvite({
					role: 'owner',
					kind: 'person',
					createdBy: 'usr_owner',
					actorRole: 'owner'
				}),
			400,
			'validation_error'
		);
		// The partner can invite the owner while the owner has never joined (other direction).
		expect(claimedAt('owner')).toBeNull();
		const inviteOwner = auth.createInvite({
			role: 'owner',
			createdBy: 'usr_partner',
			actorRole: 'partner'
		});
		expect(inviteOwner.kind).toBe('person');
		// Owner's own device link (CLI-style/explicit) adds a device and never renames the account.
		const ownerLink = auth.createInvite({
			role: 'owner',
			createdBy: 'usr_owner',
			actorRole: 'owner'
		});
		expect(ownerLink.kind).toBe('device');
		const ownerAdded = auth.redeemInvite(
			{ code: ownerLink.code, deviceName: 'Owner desktop', displayName: 'Ignored' },
			null
		);
		expect(ownerAdded.user.id).toBe('usr_owner');
		expect(ownerAdded.user.displayName).toBe('Alex');
		expect(claimedAt('owner')).not.toBeNull();
	});

	it('replaces an unused person invite when a newer one is created', () => {
		resetClaims();
		const older = auth.createInvite({
			role: 'partner',
			createdBy: 'usr_owner',
			actorRole: 'owner'
		});
		const newer = auth.createInvite({
			role: 'partner',
			createdBy: 'usr_owner',
			actorRole: 'owner'
		});
		expectApiError(
			() => auth.redeemInvite({ code: older.code, deviceName: 'Old link' }, null),
			400,
			'invite_invalid'
		);
		const ok = auth.redeemInvite({ code: newer.code, deviceName: 'New link' }, null);
		expect(ok.user.role).toBe('partner');
	});

	it('CLI defaults: person while unclaimed, device once claimed', () => {
		resetClaims();
		const first = auth.createInvite({ role: 'partner', createdBy: null });
		expect(first.kind).toBe('person');
		auth.redeemInvite({ code: first.code, deviceName: 'Phone' }, null);
		const second = auth.createInvite({ role: 'partner', createdBy: null });
		expect(second.kind).toBe('device');
	});

	it('previews a link as person or device without revealing anything else', () => {
		resetClaims();
		const person = auth.createInvite({ role: 'partner', createdBy: null });
		const preview = auth.previewInvite(person.code);
		expect(preview.kind).toBe('person');
		expect(preview.role).toBe('partner');
		expect(JSON.stringify(preview)).not.toContain(person.code);

		auth.redeemInvite({ code: person.code, deviceName: 'Phone' }, null);
		const device = auth.createInvite({
			role: 'partner',
			createdBy: 'usr_partner',
			actorRole: 'partner'
		});
		expect(auth.previewInvite(device.code).kind).toBe('device');

		expectApiError(() => auth.previewInvite(person.code), 410, 'invite_used');
		expectApiError(() => auth.previewInvite('not-a-real-code-000000'), 400, 'invite_invalid');
	});

	it('lists invites without leaking codes, scoped by role', () => {
		resetClaims();
		const person = auth.createInvite({ role: 'partner', createdBy: null });
		auth.redeemInvite({ code: person.code, deviceName: 'Phone' }, null);
		const device = auth.createInvite({
			role: 'partner',
			createdBy: 'usr_partner',
			actorRole: 'partner'
		});

		const all = auth.listInvites();
		expect(all.length).toBeGreaterThan(0);
		expect(JSON.stringify(all)).not.toContain(person.code);
		expect(JSON.stringify(all)).not.toContain(device.code);
		expect(all.some((i) => i.kind === 'person' && i.usedByDevice === 'Phone')).toBe(true);
		expect(all.some((i) => i.kind === 'device' && i.usedAt === null)).toBe(true);

		const asPartner = auth.listInvites({ userId: 'usr_partner', role: 'partner' });
		expect(asPartner.length).toBeGreaterThan(0);
		expect(asPartner.every((i) => i.role === 'partner')).toBe(true);
	});
});

describe('first-account onboarding (fresh install)', () => {
	it('gives the first account to user one and a 24-hour invite link for user two', () => {
		resetClaims();
		expect(installSvc.getInstallState().firstAccountAvailable).toBe(true);

		const before = Date.now();
		const first = auth.registerFirstAccount(
			{ displayName: 'Alex', deviceName: 'Pixel 9', platform: 'android' },
			'TestAgent/1.0'
		);
		expect(first.user).toEqual({
			id: 'usr_owner',
			role: 'owner',
			displayName: 'Alex',
			accentColor: '#6b9bff'
		});
		expect(first.device.platform).toBe('android');
		expect(first.invite.role).toBe('partner');
		expect(first.invite.kind).toBe('person');
		expect(claimedAt('owner')).not.toBeNull();
		expect(claimedAt('partner')).toBeNull();
		const ttl = Date.parse(first.invite.expiresAt) - before;
		expect(ttl).toBeGreaterThan(23.9 * 60 * 60 * 1000);
		expect(ttl).toBeLessThanOrEqual(24 * 60 * 60 * 1000 + 1000);
		expect(installSvc.getInstallState().firstAccountAvailable).toBe(false);

		// The session works right away and resolves to user one.
		const resolved = auth.resolveSession(first.token);
		expect(resolved?.auth.user.role).toBe('owner');
		expect(resolved?.auth.device.id).toBe(first.device.id);

		// The returned link is a real single-use person invite for user two.
		const code = first.invite.url.split('/join/')[1];
		expect(first.invite.url).toBe(`http://localhost:5173/join/${code}`);
		expect(auth.previewInvite(code)).toMatchObject({ kind: 'person', role: 'partner' });
		const second = auth.redeemInvite(
			{ code, deviceName: 'iPhone', platform: 'ios', displayName: 'Sam' },
			null
		);
		expect(second.user).toEqual({
			id: 'usr_partner',
			role: 'partner',
			displayName: 'Sam',
			accentColor: '#ff6b5c'
		});
		expect(claimedAt('partner')).not.toBeNull();

		// No more first accounts, ever — and the link cannot be reused.
		expectApiError(
			() => auth.registerFirstAccount({ displayName: 'Mallory', deviceName: 'Sneaky' }, null),
			409,
			'already_claimed'
		);
		expectApiError(
			() => auth.redeemInvite({ code, deviceName: 'Again' }, null),
			410,
			'invite_used'
		);
		expect(installSvc.getInstallState().firstAccountAvailable).toBe(false);
	});

	it('exposes only the live person invite (id + expiry) on partner while the other has not joined', () => {
		resetClaims();
		const first = auth.registerFirstAccount({ displayName: 'Alex', deviceName: 'Pixel' }, null);
		const ownerAuth = auth.resolveSession(first.token)!.auth;
		const me = auth.getMe(ownerAuth);
		expect(me.partner?.claimed).toBe(false);
		expect(me.partner?.invite).toEqual({ id: first.invite.id, expiresAt: first.invite.expiresAt });
		// Never the invite code/URL — only the row id and expiry.
		expect(JSON.stringify(me)).not.toContain(first.invite.url.split('/join/')[1]);

		// A newer link replaces the old one: Home can notice the link it held is no longer live.
		const newer = auth.createInvite({ role: 'partner', createdBy: 'usr_owner', actorRole: 'owner' });
		expect(auth.getMe(ownerAuth).partner?.invite).toEqual({ id: newer.id, expiresAt: newer.expiresAt });

		// Expired links are not reported as live (→ Home shows the "expired" popup).
		db().prepare('UPDATE invites SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, newer.id);
		expect(auth.getMe(ownerAuth).partner?.invite).toBeNull();

		// Once user two joins, there is no person invite info any more.
		const finalInvite = auth.createInvite({ role: 'partner', createdBy: 'usr_owner', actorRole: 'owner' });
		auth.redeemInvite(
			{ code: finalInvite.url.split('/join/')[1], deviceName: 'Their phone', displayName: 'Sam' },
			null
		);
		const after = auth.getMe(ownerAuth);
		expect(after.partner?.claimed).toBe(true);
		expect(after.partner?.invite).toBeNull();
		// The same info is available from user two's side (partner → owner while the owner is unclaimed).
		resetClaims();
		const partnerInvite = auth.createInvite({ role: 'partner', createdBy: null });
		const partner = auth.redeemInvite({ code: partnerInvite.code, deviceName: 'Sam phone', displayName: 'Sam' }, null);
		const partnerMe = auth.getMe(auth.resolveSession(partner.token)!.auth);
		expect(partnerMe.partner?.claimed).toBe(false);
		expect(partnerMe.partner?.invite).toBeNull();
		const ownerLink = auth.createInvite({ role: 'owner', createdBy: 'usr_partner', actorRole: 'partner' });
		expect(auth.getMe(auth.resolveSession(partner.token)!.auth).partner?.invite?.id).toBe(ownerLink.id);
	});

	it('replaces any older unused invite with the first account’s fresh link', () => {
		resetClaims();
		const stale = auth.createInvite({ role: 'partner', createdBy: null });
		expect(stale.kind).toBe('person');
		const first = auth.registerFirstAccount({ displayName: 'Alex', deviceName: 'Pixel' }, null);
		const freshCode = first.invite.url.split('/join/')[1];
		expectApiError(
			() => auth.redeemInvite({ code: stale.code, deviceName: 'Old link' }, null),
			400,
			'invite_invalid'
		);
		expect(auth.previewInvite(freshCode).kind).toBe('person');
	});

	it('refuses first-account creation when the other account already joined via a CLI link', () => {
		resetClaims();
		const partnerInvite = auth.createInvite({ role: 'partner', createdBy: null });
		auth.redeemInvite(
			{ code: partnerInvite.code, deviceName: 'Partner phone', displayName: 'Sam' },
			null
		);
		expect(installSvc.getInstallState().firstAccountAvailable).toBe(false);
		expectApiError(
			() => auth.registerFirstAccount({ displayName: 'Alex', deviceName: 'Pixel' }, null),
			409,
			'already_claimed'
		);
		// The signed-in partner can still invite the owner (Settings → Invite your person).
		const ownerInvite = auth.createInvite({
			role: 'owner',
			createdBy: 'usr_partner',
			actorRole: 'partner'
		});
		expect(ownerInvite.kind).toBe('person');
		const owner = auth.redeemInvite(
			{ code: ownerInvite.code, deviceName: 'Owner phone', displayName: 'Alex' },
			null
		);
		expect(owner.user).toEqual({
			id: 'usr_owner',
			role: 'owner',
			displayName: 'Alex',
			accentColor: '#6b9bff'
		});
	});
});

describe('sessions', () => {
	it('revoking a session makes it unresolvable', () => {
		resetClaims();
		const invite = auth.createInvite({ role: 'partner', createdBy: null });
		const { token } = auth.redeemInvite({ code: invite.code, deviceName: 'Temp' }, null);
		const resolved = auth.resolveSession(token)!;
		auth.revokeSession(resolved.auth.sessionId);
		expect(auth.resolveSession(token)).toBeNull();
	});

	it('returns null for garbage tokens', () => {
		expect(auth.resolveSession(undefined)).toBeNull();
		expect(auth.resolveSession('nope')).toBeNull();
	});

	it('never expires: an old session with a past expiry still resolves, and the cookie is re-issued on use', () => {
		resetClaims();
		const invite = auth.createInvite({ role: 'partner', createdBy: null });
		const { token } = auth.redeemInvite({ code: invite.code, deviceName: 'Forever' }, null);
		const id = sha256hex(token);
		const row = db().prepare('SELECT expires_at, last_used_at FROM sessions WHERE id = ?').get(id) as {
			expires_at: number;
			last_used_at: number;
		};
		expect(row.expires_at).toBe(0); // 0 = never expires

		// Even if expires_at is in the past and the session hasn't been used for days, it lives.
		const old = Date.now() - 30 * 24 * 60 * 60 * 1000;
		db()
			.prepare('UPDATE sessions SET last_used_at = ?, expires_at = ? WHERE id = ?')
			.run(old, Date.now() - 1000, id);
		const resolved = auth.resolveSession(token)!;
		expect(resolved).not.toBeNull();
		expect(resolved.extended).toBe(true); // hook re-issues the cookie for another 400 days
		expect(resolved.auth.user.role).toBe('partner');

		// Freshly used sessions are not re-extended on every request.
		db().prepare('UPDATE sessions SET last_used_at = ? WHERE id = ?').run(Date.now(), id);
		expect(auth.resolveSession(token)!.extended).toBe(false);

		// Cookie lifetime is the browser maximum (400 days).
		expect(auth.sessionMaxAgeSec()).toBe(400 * 24 * 60 * 60);
	});

	it('removing a device cascades its sessions', () => {
		resetClaims();
		const invite = auth.createInvite({ role: 'owner', createdBy: null });
		const { token, device } = auth.redeemInvite({ code: invite.code, deviceName: 'Doomed' }, null);
		expect(auth.resolveSession(token)).not.toBeNull();
		expect(auth.getDeviceOwner(device.id)).toBe('usr_owner');
		auth.removeDevice(device.id);
		expect(auth.resolveSession(token)).toBeNull();
		expect(auth.getDeviceOwner(device.id)).toBeNull();
		expect(auth.removeDevice('dev_does_not_exist')).toBeNull();
	});
});

describe('profile', () => {
	it('renames a user and builds the bootstrap payload, including whether the other person has joined', () => {
		resetClaims();
		// Both people claim their accounts.
		const ownerInvite = auth.createInvite({ role: 'owner', createdBy: null });
		auth.redeemInvite({ code: ownerInvite.code, deviceName: 'Owner phone' }, null);
		const partnerInvite = auth.createInvite({ role: 'partner', createdBy: null });
		const { token } = auth.redeemInvite({ code: partnerInvite.code, deviceName: 'Me page' }, null);
		const ctx = auth.resolveSession(token)!.auth;
		const updated = auth.updateDisplayName(ctx.user.id, 'Samantha');
		expect(updated.displayName).toBe('Samantha');
		const me = auth.getMe({ ...ctx, user: updated });
		expect(me.user.role).toBe('partner');
		expect(me.partner?.displayName).toBe('Alex');
		expect(me.partner?.claimed).toBe(true);
		expect(me.config.pushEnabled).toBe(false);
		expect(me.config.vapidPublicKey).toBeNull();
		expect(me.config.locationIntervalMinutes).toBe(5);
		expect(me.config.drawingEnabled).toBe(true);
		expect(me.config.historyMapLimit).toBe(30);
		// The History map limit is per user (1–100, clamped) and only changes the caller's config.
		expect(auth.updateHistoryMapLimit('usr_partner', 12)).toBe(12);
		expect(auth.getMe({ ...ctx, user: updated }).config.historyMapLimit).toBe(12);
		expect(auth.getMe({
			user: { id: 'usr_owner', role: 'owner', displayName: 'Alex' },
			device: ctx.device,
			sessionId: ctx.sessionId,
			token: ctx.token
		}).config.historyMapLimit).toBe(30);
		expect(auth.updateHistoryMapLimit('usr_partner', 500)).toBe(100);
		expect(auth.updateHistoryMapLimit('usr_partner', 0)).toBe(1);
		auth.updateHistoryMapLimit('usr_partner', 30);

		// Trip photo order is per user too: 'oldest' (default) or 'newest'; anything else is rejected.
		expect(me.config.tripPhotoOrder).toBe('oldest');
		expect(auth.updateTripPhotoOrder('usr_partner', 'newest')).toBe('newest');
		expect(auth.getMe({ ...ctx, user: updated }).config.tripPhotoOrder).toBe('newest');
		expect(auth.getMe({
			user: { id: 'usr_owner', role: 'owner', displayName: 'Alex' },
			device: ctx.device,
			sessionId: ctx.sessionId,
			token: ctx.token
		}).config.tripPhotoOrder).toBe('oldest');
		expect(() => auth.updateTripPhotoOrder('usr_partner', 'sideways' as never)).toThrow(/oldest.*newest/);
		expect(auth.getMe({ ...ctx, user: updated }).config.tripPhotoOrder).toBe('newest');
		auth.updateTripPhotoOrder('usr_partner', 'oldest');

		// Include-trips-in-the-timeline is per user and ON by default; either person can opt out.
		expect(me.config.includeTripMediaInTimeline).toBe(true);
		expect(auth.updateIncludeTripMedia('usr_partner', false)).toBe(false);
		expect(auth.getMe({ ...ctx, user: updated }).config.includeTripMediaInTimeline).toBe(false);
		expect(auth.getMe({
			user: { id: 'usr_owner', role: 'owner', displayName: 'Alex' },
			device: ctx.device,
			sessionId: ctx.sessionId,
			token: ctx.token
		}).config.includeTripMediaInTimeline).toBe(true);
		expect(auth.updateIncludeTripMedia('usr_partner', true)).toBe(true);
		expect(auth.getMe({ ...ctx, user: updated }).config.includeTripMediaInTimeline).toBe(true);

		// Timeline windowing is per user: 50 rendered tiles and 25 per scroll by default (clamped).
		expect(me.config.timelineWindow).toBe(50);
		expect(me.config.timelineStep).toBe(25);
		expect(auth.updateTimelineWindow('usr_partner', 80)).toBe(80);
		expect(auth.getMe({ ...ctx, user: updated }).config.timelineWindow).toBe(80);
		expect(auth.updateTimelineWindow('usr_partner', 1)).toBe(10);
		expect(auth.updateTimelineWindow('usr_partner', 500)).toBe(200);
		expect(auth.updateTimelineWindow('usr_partner', 50)).toBe(50);
		expect(auth.updateTimelineStep('usr_partner', 12)).toBe(12);
		expect(auth.getMe({ ...ctx, user: updated }).config.timelineStep).toBe(12);
		expect(auth.updateTimelineStep('usr_partner', 1)).toBe(5);
		expect(auth.updateTimelineStep('usr_partner', 500)).toBe(100);
		expect(auth.updateTimelineStep('usr_partner', 25)).toBe(25);
		expect(auth.getMe({
			user: { id: 'usr_owner', role: 'owner', displayName: 'Alex' },
			device: ctx.device,
			sessionId: ctx.sessionId,
			token: ctx.token
		}).config).toMatchObject({ timelineWindow: 50, timelineStep: 25 });

		// Spicy auto-lock grace period: 3 minutes by default, per user, 0–60 (clamped).
		expect(me.config.spicyLockMinutes).toBe(3);
		expect(auth.updateSpicyLockMinutes('usr_partner', 0)).toBe(0);
		expect(auth.getMe({ ...ctx, user: updated }).config.spicyLockMinutes).toBe(0);
		expect(auth.updateSpicyLockMinutes('usr_partner', 15)).toBe(15);
		expect(auth.getMe({ ...ctx, user: updated }).config.spicyLockMinutes).toBe(15);
		expect(auth.updateSpicyLockMinutes('usr_partner', 500)).toBe(60);
		expect(auth.updateSpicyLockMinutes('usr_partner', -5)).toBe(0);
		expect(auth.updateSpicyLockMinutes('usr_partner', 7.6)).toBe(8);
		expect(auth.getMe({ ...ctx, user: updated }).config.spicyLockMinutes).toBe(8);
		expect(auth.getMe({
			user: { id: 'usr_owner', role: 'owner', displayName: 'Alex' },
			device: ctx.device,
			sessionId: ctx.sessionId,
			token: ctx.token
		}).config.spicyLockMinutes).toBe(3);
		auth.updateSpicyLockMinutes('usr_partner', 3);

		// Spicy notifications: per user, ON by default; either person can turn theirs off.
		expect(me.config.spicyNotifications).toBe(true);
		expect(auth.updateSpicyNotifications('usr_partner', false)).toBe(false);
		expect(auth.getMe({ ...ctx, user: updated }).config.spicyNotifications).toBe(false);
		expect(auth.getMe({
			user: { id: 'usr_owner', role: 'owner', displayName: 'Alex' },
			device: ctx.device,
			sessionId: ctx.sessionId,
			token: ctx.token
		}).config.spicyNotifications).toBe(true);
		expect(auth.updateSpicyNotifications('usr_partner', true)).toBe(true);
		expect(auth.getMe({ ...ctx, user: updated }).config.spicyNotifications).toBe(true);

		// Accent colours: defaults are sky (owner) / coral (partner); each person picks their own.
		const ownerCtx = {
			user: { id: 'usr_owner', role: 'owner' as const, displayName: 'Alex', accentColor: '#6b9bff' },
			device: ctx.device,
			sessionId: ctx.sessionId,
			token: ctx.token
		};
		expect(me.user.accentColor).toBe('#ff6b5c');
		expect(me.partner?.accentColor).toBe('#6b9bff');
		expect(auth.updateAccentColor('usr_partner', '#B18CFF')).toBe('#b18cff');
		const partnerMe = auth.getMe({ ...ctx, user: { ...updated, accentColor: '#b18cff' } });
		expect(partnerMe.user.accentColor).toBe('#b18cff');
		expect(partnerMe.partner?.accentColor).toBe('#6b9bff');
		expect(auth.getMe(ownerCtx).partner?.accentColor).toBe('#b18cff');
		expect(auth.updateAccentColor('usr_owner', '#5bd69b')).toBe('#5bd69b');
		expect(auth.getMe({ ...ownerCtx, user: { ...ownerCtx.user, accentColor: '#5bd69b' } }).user.accentColor).toBe(
			'#5bd69b'
		);
		expect(auth.getMe({ ...ctx, user: updated }).partner?.accentColor).toBe('#5bd69b');
		expect(() => auth.updateAccentColor('usr_owner', 'blue')).toThrow(/hex/);
		expect(() => auth.updateAccentColor('usr_owner', '#12345')).toThrow(/hex/);
		// Restore defaults for later reads.
		auth.updateAccentColor('usr_owner', '#6b9bff');
		auth.updateAccentColor('usr_partner', '#ff6b5c');

		// Spicy auto-lock setting: only integers 0–60 are accepted by the profile patch schema.
		expect(ProfilePatchSchema.safeParse({ spicyLockMinutes: 0 }).success).toBe(true);
		expect(ProfilePatchSchema.safeParse({ spicyLockMinutes: 60 }).success).toBe(true);
		expect(ProfilePatchSchema.safeParse({ spicyLockMinutes: 61 }).success).toBe(false);
		expect(ProfilePatchSchema.safeParse({ spicyLockMinutes: -1 }).success).toBe(false);
		expect(ProfilePatchSchema.safeParse({ spicyLockMinutes: 2.5 }).success).toBe(false);
		expect(ProfilePatchSchema.safeParse({ spicyNotifications: false }).success).toBe(true);
		expect(ProfilePatchSchema.safeParse({ spicyNotifications: 'no' }).success).toBe(false);
		expect(ProfilePatchSchema.safeParse({}).success).toBe(false);

		// While the partner hasn't joined, the owner sees claimed: false.
		db().prepare("UPDATE users SET claimed_at = NULL WHERE role = 'partner'").run();
		const ownerAuth = {
			user: { id: 'usr_owner', role: 'owner' as const, displayName: 'Alex' },
			device: ctx.device,
			sessionId: ctx.sessionId,
			token: ctx.token
		};
		expect(auth.getMe(ownerAuth).partner?.claimed).toBe(false);
	});

	it('lists devices with push health info, all for the owner and own-only for the partner', () => {
		resetClaims();
		const ownerInvite = auth.createInvite({ role: 'owner', createdBy: null });
		auth.redeemInvite({ code: ownerInvite.code, deviceName: 'Owner device' }, null);
		const partnerInvite = auth.createInvite({ role: 'partner', createdBy: null });
		auth.redeemInvite({ code: partnerInvite.code, deviceName: 'Partner device' }, null);

		const asOwner = auth.listDevices({ userId: 'usr_owner', role: 'owner' });
		const asPartner = auth.listDevices({ userId: 'usr_partner', role: 'partner' });
		expect(asOwner.some((d) => d.userRole === 'owner')).toBe(true);
		expect(asOwner.some((d) => d.userRole === 'partner')).toBe(true);
		expect(asPartner.length).toBeGreaterThan(0);
		expect(asPartner.every((d) => d.userRole === 'partner')).toBe(true);
		for (const device of asOwner) {
			expect(device.pushSubscriptions).toBe(0);
			expect(device.pushHealthy).toBe(false);
		}
	});
});

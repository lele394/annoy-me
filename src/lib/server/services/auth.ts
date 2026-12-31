import type { Cookies } from '@sveltejs/kit';
import { config } from '../config';
import { db, tx, type Db } from '../db';
import { newId, newToken, sha256hex } from '../ids';
import { ApiError } from '../http';
import { ensureInstallRows } from './install';
import { LIMITS, USER_IDS } from '#lib/shared/constants.ts';
import { normalizeAccentColor, resolveAccentColor } from '#lib/shared/accents.ts';
import type { InviteKind, Me, Platform, Role, TripPhotoOrder, User } from '#lib/shared/types.ts';

export interface AuthContext {
	user: User;
	device: { id: string; name: string; platform: Platform };
	sessionId: string;
	token: string;
}

interface UserRow {
	id: string;
	role: Role;
	display_name: string;
	claimed_at: number | null;
	history_map_limit: number;
	trip_photo_order: TripPhotoOrder;
	include_trip_media: number;
	timeline_window: number;
	timeline_step: number;
	spicy_lock_minutes: number;
	spicy_notifications: number;
	accent_color: string | null;
}

const USER_COLUMNS =
	'id, role, display_name, claimed_at, history_map_limit, trip_photo_order, include_trip_media, timeline_window, timeline_step, spicy_lock_minutes, spicy_notifications, accent_color';

export function sessionCookieName(): string {
	return config.isProd ? '__Host-session' : 'session';
}

/**
 * Cookie lifetime. Sessions themselves never expire server-side — the cookie is simply
 * re-issued (sliding, at most once a day on use) for the longest lifetime browsers accept.
 */
export function sessionMaxAgeSec(): number {
	return LIMITS.cookieMaxAgeSec;
}

export function setSessionCookie(cookies: Cookies, token: string): void {
	cookies.set(sessionCookieName(), token, {
		path: '/',
		httpOnly: true,
		secure: config.isProd,
		sameSite: 'lax',
		maxAge: sessionMaxAgeSec()
	});
}

export function clearSessionCookie(cookies: Cookies): void {
	cookies.delete(sessionCookieName(), { path: '/' });
}

export function userToApi(
	row: Pick<UserRow, 'id' | 'role' | 'display_name'> & { accent_color?: string | null }
): User {
	return {
		id: row.id,
		role: row.role,
		displayName: row.display_name,
		accentColor: resolveAccentColor(row.role, row.accent_color)
	};
}

function getUserByRole(role: Role): UserRow | undefined {
	return db().prepare(`SELECT ${USER_COLUMNS} FROM users WHERE role = ?`).get(role) as
		| UserRow
		| undefined;
}

export function getUserById(id: string): UserRow | undefined {
	return db().prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(id) as
		| UserRow
		| undefined;
}

// ---------------------------------------------------------------------------
// Invites
// ---------------------------------------------------------------------------

export interface CreatedInvite {
	id: string;
	code: string;
	url: string;
	role: Role;
	kind: InviteKind;
	expiresAt: string;
}

export interface CreateInviteOptions {
	/** Which account the link is for. */
	role: Role;
	/**
	 * `person` = the other person joins (allowed only while that account has never been claimed);
	 * `device` = adds one device to an existing account (own account when created in-app).
	 * Omitted: in-app → other role is `person`, own role is `device`; CLI → `person` until claimed,
	 * `device` afterwards.
	 */
	kind?: InviteKind;
	createdBy: string | null;
	/** Role of the signed-in person creating the link in-app. Omit for CLI/server-admin links. */
	actorRole?: Role | null;
	expiresInHours?: number;
}

interface MintInviteOptions {
	role: Role;
	kind: InviteKind;
	createdBy: string | null;
	now: number;
	hours: number;
}

/**
 * Insert one invite row (inside a transaction) and return its one-time URL. A new `person`
 * invite replaces older unused person invites for that account.
 */
function mintInvite(database: Db, opts: MintInviteOptions): CreatedInvite {
	if (opts.kind === 'person') {
		database
			.prepare("DELETE FROM invites WHERE role = ? AND kind = 'person' AND used_at IS NULL")
			.run(opts.role);
	}
	const code = newToken();
	const id = newId('inv', 12);
	const expiresAt = opts.now + opts.hours * 60 * 60 * 1000;
	database
		.prepare(
			'INSERT INTO invites (id, code_hash, role, kind, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
		)
		.run(id, sha256hex(code), opts.role, opts.kind, opts.createdBy, opts.now, expiresAt);
	return {
		id,
		code,
		url: `${config.origin}/join/${code}`,
		role: opts.role,
		kind: opts.kind,
		expiresAt: new Date(expiresAt).toISOString()
	};
}

/**
 * The pair is fixed: two people, ever. A `person` invite can only claim an account that has
 * never been claimed (`users.claimed_at IS NULL`), and creating a new one invalidates any older
 * unused person invite for that account. After that, links only add devices to an existing
 * account: in-app callers may only create `device` links for their own role; the server admin
 * (CLI) can create device links for either account.
 */
export function createInvite(opts: CreateInviteOptions): CreatedInvite {
	const hours = Math.min(
		LIMITS.inviteTtlHoursMax,
		Math.max(1, opts.expiresInHours ?? LIMITS.inviteTtlHoursDefault)
	);
	const now = Date.now();
	const actor = opts.actorRole ?? null;

	return tx((database) => {
		const target = database
			.prepare('SELECT id, role, display_name, claimed_at FROM users WHERE role = ?')
			.get(opts.role) as UserRow | undefined;
		if (!target) {
			throw new ApiError(500, 'setup_required', 'Server is not set up yet. Run npm run setup.');
		}
		const kind: InviteKind =
			opts.kind ??
			(actor
				? opts.role === actor
					? 'device'
					: 'person'
				: target.claimed_at === null
					? 'person'
					: 'device');

		if (kind === 'device') {
			if (actor && opts.role !== actor) {
				throw new ApiError(
					403,
					'forbidden',
					'You can only create device links for your own account.'
				);
			}
		} else {
			if (actor && opts.role === actor) {
				throw new ApiError(
					400,
					'validation_error',
					'Person invites are only for the other person. Create a device link for your own account instead.'
				);
			}
			if (target.claimed_at !== null) {
				throw new ApiError(
					409,
					'already_claimed',
					`${target.display_name} has already joined. You can only create links to add devices to your own account.`
				);
			}
		}

		return mintInvite(database, {
			role: opts.role,
			kind,
			createdBy: opts.createdBy,
			now,
			hours
		});
	});
}

/** List invites without codes. The owner sees every invite; everyone else sees their own account's invites. */
export function listInvites(scope?: { userId: string; role: Role }) {
	const filterByRole = Boolean(scope && scope.role !== 'owner');
	const rows = db()
		.prepare(
			`SELECT i.id, i.role, i.kind, i.created_at, i.expires_at, i.used_at, d.name AS device_name
			 FROM invites i LEFT JOIN devices d ON d.id = i.used_by_device_id
			 ${filterByRole ? 'WHERE i.role = ?' : ''}
			 ORDER BY i.created_at DESC LIMIT 50`
		)
		.all(...(filterByRole && scope ? [scope.role] : [])) as Array<{
		id: string;
		role: Role;
		kind: InviteKind;
		created_at: number;
		expires_at: number;
		used_at: number | null;
		device_name: string | null;
	}>;
	return rows.map((r) => ({
		id: r.id,
		role: r.role,
		kind: r.kind === 'device' ? ('device' as const) : ('person' as const),
		createdAt: new Date(r.created_at).toISOString(),
		expiresAt: new Date(r.expires_at).toISOString(),
		usedAt: r.used_at ? new Date(r.used_at).toISOString() : null,
		usedByDevice: r.device_name
	}));
}

/** Public check for the join page: is this link a person invite or a device link? Throws like redeem. */
export interface InvitePreview {
	kind: InviteKind;
	role: Role;
	expiresAt: string;
}

export function previewInvite(code: string): InvitePreview {
	const invite = db()
		.prepare('SELECT role, kind, expires_at, used_at FROM invites WHERE code_hash = ?')
		.get(sha256hex(code)) as
		| { role: Role; kind: InviteKind; expires_at: number; used_at: number | null }
		| undefined;
	if (!invite) throw new ApiError(400, 'invite_invalid', 'That invite link is not valid.');
	if (invite.used_at !== null) {
		throw new ApiError(410, 'invite_used', 'That invite link has already been used.');
	}
	if (invite.expires_at <= Date.now()) {
		throw new ApiError(410, 'invite_expired', 'That invite link has expired.');
	}
	return {
		kind: invite.kind === 'device' ? 'device' : 'person',
		role: invite.role,
		expiresAt: new Date(invite.expires_at).toISOString()
	};
}

function platformFromUserAgent(ua: string | null): Platform {
	if (!ua) return 'other';
	if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
	if (/Android/i.test(ua)) return 'android';
	return 'other';
}

export interface RedeemResult {
	user: User;
	device: { id: string; name: string; platform: Platform };
	kind: InviteKind;
	token: string;
}

export function redeemInvite(
	input: {
		code: string;
		deviceName: string;
		platform?: Platform;
		displayName?: string;
	},
	userAgent: string | null
): RedeemResult {
	const codeHash = sha256hex(input.code);
	return tx((database) => {
		const invite = database
			.prepare('SELECT id, role, kind, expires_at, used_at FROM invites WHERE code_hash = ?')
			.get(codeHash) as
			| { id: string; role: Role; kind: InviteKind; expires_at: number; used_at: number | null }
			| undefined;
		if (!invite) throw new ApiError(400, 'invite_invalid', 'That invite link is not valid.');
		if (invite.used_at !== null) {
			throw new ApiError(410, 'invite_used', 'That invite link has already been used.');
		}
		const now = Date.now();
		if (invite.expires_at <= now) {
			throw new ApiError(410, 'invite_expired', 'That invite link has expired.');
		}
		const user = database
			.prepare('SELECT id, role, display_name, claimed_at, accent_color FROM users WHERE role = ?')
			.get(invite.role) as UserRow | undefined;
		if (!user) {
			throw new ApiError(500, 'setup_required', 'Server is not set up yet. Run npm run setup.');
		}
		const kind: InviteKind = invite.kind === 'device' ? 'device' : 'person';

		if (kind === 'person') {
			// A person can join only once, ever. Later links must be device links from that account.
			if (user.claimed_at !== null) {
				throw new ApiError(
					409,
					'already_claimed',
					'That person has already joined. Ask them for a device link to add another device.'
				);
			}
			database
				.prepare('UPDATE users SET claimed_at = ? WHERE id = ? AND claimed_at IS NULL')
				.run(now, user.id);
			// The joining person picks their own name; the invite creator can never set it.
			if (input.displayName) {
				database
					.prepare('UPDATE users SET display_name = ? WHERE id = ?')
					.run(input.displayName, user.id);
				user.display_name = input.displayName;
			}
		} else if (user.claimed_at === null) {
			// Device link redeemed before any person invite (server-admin link): claim now, keep the name.
			database
				.prepare('UPDATE users SET claimed_at = ? WHERE id = ? AND claimed_at IS NULL')
				.run(now, user.id);
		}
		// Device links never touch the display name (no renaming via an added device).

		const platform: Platform = input.platform ?? platformFromUserAgent(userAgent);
		const session = createDeviceSession(database, user.id, input.deviceName, platform, userAgent, now);
		database.prepare('UPDATE invites SET used_at = ?, used_by_device_id = ? WHERE id = ?').run(
			now,
			session.deviceId,
			invite.id
		);
		return {
			user: userToApi(user),
			device: session.device,
			kind,
			token: session.token
		};
	});
}

interface DeviceSession {
	deviceId: string;
	device: { id: string; name: string; platform: Platform };
	token: string;
}

/** Insert a device and its never-expiring session (inside a transaction). */
function createDeviceSession(
	database: Db,
	userId: string,
	deviceName: string,
	platform: Platform,
	userAgent: string | null,
	now: number
): DeviceSession {
	const deviceId = newId('dev', 12);
	database
		.prepare(
			'INSERT INTO devices (id, user_id, name, platform, user_agent, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
		)
		.run(deviceId, userId, deviceName, platform, userAgent?.slice(0, 300) ?? null, now, now);
	const token = newToken();
	const sessionId = sha256hex(token);
	// expires_at = 0 → session never expires (ended only by sign-out, device removal or revoke).
	database
		.prepare(
			'INSERT INTO sessions (id, user_id, device_id, created_at, last_used_at, expires_at) VALUES (?, ?, ?, ?, ?, 0)'
		)
		.run(sessionId, userId, deviceId, now, now);
	return { deviceId, device: { id: deviceId, name: deviceName, platform }, token };
}

export interface FirstAccountInput {
	displayName: string;
	deviceName: string;
	platform?: Platform;
}

export interface FirstAccountResult {
	user: User;
	device: { id: string; name: string; platform: Platform };
	invite: { id: string; url: string; expiresAt: string; role: Role; kind: InviteKind };
	token: string;
}

/**
 * Fresh-install onboarding: the first person to create an account becomes user one (`owner`) and,
 * in the same transaction, gets a 24-hour single-use invite link for user two (`partner`). Once
 * the first account exists this is refused (`409 already_claimed`) — later joins need a link.
 */
export function registerFirstAccount(
	input: FirstAccountInput,
	userAgent: string | null
): FirstAccountResult {
	return tx((database) => {
		ensureInstallRows(database);
		const owner = database
			.prepare('SELECT id, role, display_name, claimed_at, accent_color FROM users WHERE role = ?')
			.get('owner') as UserRow | undefined;
		const partner = database
			.prepare('SELECT id, role, display_name, claimed_at, accent_color FROM users WHERE role = ?')
			.get('partner') as UserRow | undefined;
		if (!owner || !partner) {
			throw new ApiError(500, 'setup_required', 'Could not prepare this install. Try again.');
		}
		if (owner.claimed_at !== null || partner.claimed_at !== null) {
			throw new ApiError(
				409,
				'already_claimed',
				'This install already has its first account. Open your invite link or ask for a new one.'
			);
		}
		const now = Date.now();
		database
			.prepare('UPDATE users SET display_name = ?, claimed_at = ? WHERE id = ? AND claimed_at IS NULL')
			.run(input.displayName, now, owner.id);
		owner.display_name = input.displayName;
		owner.claimed_at = now;
		const session = createDeviceSession(
			database,
			owner.id,
			input.deviceName,
			input.platform ?? platformFromUserAgent(userAgent),
			userAgent,
			now
		);
		const invite = mintInvite(database, {
			role: 'partner',
			kind: 'person',
			createdBy: owner.id,
			now,
			hours: LIMITS.inviteTtlHoursDefault
		});
		return {
			user: userToApi(owner),
			device: session.device,
			invite: { id: invite.id, url: invite.url, expiresAt: invite.expiresAt, role: 'partner', kind: 'person' },
			token: session.token
		};
	});
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export interface ResolvedSession {
	auth: AuthContext;
	extended: boolean;
}

export function resolveSession(rawToken: string | undefined): ResolvedSession | null {
	if (!rawToken) return null;
	const id = sha256hex(rawToken);
	const row = db()
		.prepare(
			`SELECT s.id AS session_id, s.last_used_at, s.revoked_at,
			        u.id AS user_id, u.role, u.display_name, u.accent_color,
			        d.id AS device_id, d.name AS device_name, d.platform
			 FROM sessions s
			 JOIN users u ON u.id = s.user_id
			 JOIN devices d ON d.id = s.device_id
			 WHERE s.id = ?`
		)
		.get(id) as
		| {
				session_id: string;
				last_used_at: number;
				revoked_at: number | null;
				user_id: string;
				role: Role;
				display_name: string;
				accent_color: string | null;
				device_id: string;
				device_name: string;
				platform: Platform;
		  }
		| undefined;
	if (!row) return null;
	// Logins never expire. A session ends only when it is revoked (sign-out / device removed).
	if (row.revoked_at !== null) return null;

	const now = Date.now();
	// Sliding cookie: whenever the session has not been used for a day, tell the hook to
	// re-issue the cookie (for the browser's maximum lifetime) and refresh last_used_at.
	let extended = false;
	if (now - row.last_used_at > LIMITS.sessionTouchMs) {
		db().prepare('UPDATE sessions SET last_used_at = ? WHERE id = ?').run(now, row.session_id);
		extended = true;
	}
	// Opportunistic presence touch (throttled to once per 30 s per device).
	db()
		.prepare(
			'UPDATE devices SET last_seen_at = ? WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < ?)'
		)
		.run(now, row.device_id, now - 30_000);

	return {
		extended,
		auth: {
			user: {
				id: row.user_id,
				role: row.role,
				displayName: row.display_name,
				accentColor: resolveAccentColor(row.role, row.accent_color)
			},
			device: { id: row.device_id, name: row.device_name, platform: row.platform },
			sessionId: row.session_id,
			token: rawToken
		}
	};
}

export function revokeSession(sessionId: string): void {
	db().prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(
		Date.now(),
		sessionId
	);
}

export function updateDisplayName(userId: string, displayName: string): User {
	db().prepare('UPDATE users SET display_name = ? WHERE id = ?').run(displayName, userId);
	const row = getUserById(userId);
	if (!row) throw new ApiError(404, 'not_found', 'User not found');
	return userToApi(row);
}

/** How many of the newest located pictures the caller's History map shows (1–100). */
export function updateHistoryMapLimit(userId: string, limit: number): number {
	const value = Math.min(LIMITS.historyMapLimitMax, Math.max(LIMITS.historyMapLimitMin, Math.round(limit)));
	db().prepare('UPDATE users SET history_map_limit = ? WHERE id = ?').run(value, userId);
	return value;
}

/** Per-user order of the trip photo wall: 'oldest' first (default) or 'newest' first. */
export function updateTripPhotoOrder(userId: string, order: TripPhotoOrder): TripPhotoOrder {
	if (order !== 'oldest' && order !== 'newest') {
		throw new ApiError(400, 'validation_error', 'Trip photo order must be "oldest" or "newest".');
	}
	db().prepare('UPDATE users SET trip_photo_order = ? WHERE id = ?').run(order, userId);
	return order;
}

/** Per-user setting: also list trip photos & videos in the History timeline (default ON). */
export function updateIncludeTripMedia(userId: string, include: boolean): boolean {
	const value = include === true;
	db().prepare('UPDATE users SET include_trip_media = ? WHERE id = ?').run(value ? 1 : 0, userId);
	return value;
}

/** Per-user timeline / trip-wall window: max tiles rendered at once (10–200, default 50). */
export function updateTimelineWindow(userId: string, value: number): number {
	const next = Math.min(
		LIMITS.timelineWindowMax,
		Math.max(LIMITS.timelineWindowMin, Math.round(value))
	);
	db().prepare('UPDATE users SET timeline_window = ? WHERE id = ?').run(next, userId);
	return next;
}

/** Per-user timeline / trip-wall scroll step: tiles loaded & unloaded per scroll (5–100, default 25). */
export function updateTimelineStep(userId: string, value: number): number {
	const next = Math.min(
		LIMITS.timelineStepMax,
		Math.max(LIMITS.timelineStepMin, Math.round(value))
	);
	db().prepare('UPDATE users SET timeline_step = ? WHERE id = ?').run(next, userId);
	return next;
}

/**
 * Per-user Spicy auto-lock grace period in minutes (0–60, default 3): how long the unlocked Spicy
 * key survives leaving the section or switching away from the app. 0 = lock immediately.
 */
export function updateSpicyLockMinutes(userId: string, minutes: number): number {
	const next = Math.min(
		LIMITS.spicyLockMinutesMax,
		Math.max(LIMITS.spicyLockMinutesMin, Math.round(minutes))
	);
	db().prepare('UPDATE users SET spicy_lock_minutes = ? WHERE id = ?').run(next, userId);
	return next;
}

/** Per-user setting: notify me when the other person adds a Spicy photo or note (default ON). */
export function updateSpicyNotifications(userId: string, enabled: boolean): boolean {
	const value = enabled === true;
	db().prepare('UPDATE users SET spicy_notifications = ? WHERE id = ?').run(value ? 1 : 0, userId);
	return value;
}

/** Per-person accent colour ("#rrggbb"). Invalid values are refused with 400 validation_error. */
export function updateAccentColor(userId: string, color: string): string {
	const normalized = normalizeAccentColor(color);
	if (!normalized) {
		throw new ApiError(400, 'validation_error', 'Color must be a hex value like #6b9bff.');
	}
	db().prepare('UPDATE users SET accent_color = ? WHERE id = ?').run(normalized, userId);
	return normalized;
}

/**
 * The live (unused, unexpired) person invite for a role, if any: id + expiry only, never the code.
 * A newer person invite replaces older unused ones, so this is always the only link that works.
 */
function getLivePersonInvite(role: Role, now = Date.now()): { id: string; expiresAt: string } | null {
	const row = db()
		.prepare(
			`SELECT id, expires_at FROM invites
			 WHERE role = ? AND kind = 'person' AND used_at IS NULL AND expires_at > ?
			 ORDER BY created_at DESC LIMIT 1`
		)
		.get(role, now) as { id: string; expires_at: number } | undefined;
	return row ? { id: row.id, expiresAt: new Date(row.expires_at).toISOString() } : null;
}

export function getMe(auth: AuthContext): Me {
	const otherRole: Role = auth.user.role === 'owner' ? 'partner' : 'owner';
	const other = getUserByRole(otherRole);
	const self = getUserById(auth.user.id);
	const historyMapLimit = Math.min(
		LIMITS.historyMapLimitMax,
		Math.max(LIMITS.historyMapLimitMin, self?.history_map_limit ?? LIMITS.historyMapLimitDefault)
	);
	const tripPhotoOrder: TripPhotoOrder = self?.trip_photo_order === 'newest' ? 'newest' : 'oldest';
	const timelineWindow = Math.min(
		LIMITS.timelineWindowMax,
		Math.max(
			LIMITS.timelineWindowMin,
			self?.timeline_window ?? LIMITS.timelineWindowDefault
		)
	);
	const timelineStep = Math.min(
		LIMITS.timelineStepMax,
		Math.max(LIMITS.timelineStepMin, self?.timeline_step ?? LIMITS.timelineStepDefault)
	);
	const spicyLockMinutes = Math.min(
		LIMITS.spicyLockMinutesMax,
		Math.max(
			LIMITS.spicyLockMinutesMin,
			self?.spicy_lock_minutes ?? LIMITS.spicyLockMinutesDefault
		)
	);
	const partnerInvite =
		other && other.claimed_at === null ? getLivePersonInvite(otherRole) : null;
	return {
		user: userToApi(
			self ?? {
				id: auth.user.id,
				role: auth.user.role,
				display_name: auth.user.displayName,
				accent_color: null
			}
		),
		device: auth.device,
		partner: other
			? {
					displayName: other.display_name,
					accentColor: resolveAccentColor(otherRole, other.accent_color),
					claimed: other.claimed_at !== null,
					invite: partnerInvite
				}
			: null,
		config: {
			vapidPublicKey: config.pushEnabled ? config.vapidPublicKey : null,
			pushEnabled: config.pushEnabled,
			drawingEnabled: true,
			locationIntervalMinutes: LIMITS.locationIntervalMinutes,
			historyMapLimit,
			tripPhotoOrder,
			// Default ON: only an explicit opt-out (0) hides trip media from the timeline.
			includeTripMediaInTimeline: self ? self.include_trip_media !== 0 : true,
			timelineWindow,
			timelineStep,
			spicyLockMinutes,
			// Default ON: only an explicit opt-out (0) silences Spicy notifications for this user.
			spicyNotifications: self ? self.spicy_notifications !== 0 : true,
			maxTextLength: LIMITS.maxTextLength,
			maxCaptionLength: LIMITS.maxCaptionLength,
			maxUploadBytes: LIMITS.maxUploadBytes,
			bodySizeLimitBytes: config.bodySizeLimitBytes,
			serverTime: new Date().toISOString()
		}
	};
}

// ---------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------

/** Device list with push health. Owner sees every device; everyone else sees only their own devices. */
export function listDevices(scope?: { userId: string; role: Role }) {
	const filterByUser = Boolean(scope && scope.role !== 'owner');
	const rows = db()
		.prepare(
			`SELECT d.id, d.name, d.platform, d.created_at, d.last_seen_at, d.app_state, d.battery_pct,
			        u.role,
			        (SELECT COUNT(*) FROM push_subscriptions p WHERE p.device_id = d.id AND p.disabled_at IS NULL) AS push_count,
			        (SELECT COUNT(*) FROM push_subscriptions p WHERE p.device_id = d.id AND p.disabled_at IS NULL AND p.failure_count = 0) AS push_ok,
			        (SELECT p.last_error FROM push_jobs p JOIN push_subscriptions s ON s.id = p.subscription_id
			          WHERE s.device_id = d.id AND p.status = 'failed' ORDER BY p.id DESC LIMIT 1) AS last_error
			 FROM devices d JOIN users u ON u.id = d.user_id
			 ${filterByUser ? 'WHERE d.user_id = ?' : ''}
			 ORDER BY d.created_at ASC`
		)
		.all(...(filterByUser && scope ? [scope.userId] : [])) as Array<{
		id: string;
		name: string;
		platform: Platform;
		created_at: number;
		last_seen_at: number | null;
		app_state: 'foreground' | 'background' | null;
		battery_pct: number | null;
		role: Role;
		push_count: number;
		push_ok: number;
		last_error: string | null;
	}>;
	return rows.map((r) => ({
		id: r.id,
		userRole: r.role,
		name: r.name,
		platform: r.platform,
		createdAt: new Date(r.created_at).toISOString(),
		lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at).toISOString() : null,
		appState: r.app_state,
		batteryPct: r.battery_pct,
		pushSubscriptions: r.push_count,
		pushHealthy: r.push_ok > 0,
		pushLastError: r.push_count > 0 && r.push_ok === 0 ? r.last_error : null
	}));
}

/** Which user owns this device (null if it does not exist). */
export function getDeviceOwner(deviceId: string): string | null {
	const row = db().prepare('SELECT user_id FROM devices WHERE id = ?').get(deviceId) as
		| { user_id: string }
		| undefined;
	return row?.user_id ?? null;
}

/** Delete a device (cascades sessions, push subscriptions, queued jobs). Returns the device id. */
export function removeDevice(deviceId: string): string | null {
	const row = db().prepare('SELECT id FROM devices WHERE id = ?').get(deviceId) as
		| { id: string }
		| undefined;
	if (!row) return null;
	db().prepare('DELETE FROM devices WHERE id = ?').run(deviceId);
	return deviceId;
}

export { USER_IDS };

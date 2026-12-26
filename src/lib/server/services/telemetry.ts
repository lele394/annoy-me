import { config } from '../config';
import { db, tx } from '../db';
import { ApiError } from '../http';
import { LIMITS, USER_IDS } from '#lib/shared/constants.ts';
import type {
	HeartRateInfo,
	LocationInfo,
	PersonStatus,
	Role,
	SharingSettings,
	StatusResponse
} from '#lib/shared/types.ts';
import type { AuthContext } from './auth';
import { getUnreadCount } from './messages';

interface SharingRow {
	user_id: string;
	location_enabled: number;
	share_battery: number;
	share_heart_rate: number;
	telemetry_epoch: number;
	updated_at: number;
}

const DEFAULT_SHARING: Omit<SharingRow, 'user_id' | 'updated_at'> = {
	location_enabled: 1,
	share_battery: 1,
	share_heart_rate: 1,
	telemetry_epoch: 0
};

function otherRoleOf(role: Role): Role {
	return role === 'owner' ? 'partner' : 'owner';
}

function getUserByRole(role: Role): { id: string; display_name: string } | undefined {
	return db().prepare('SELECT id, display_name FROM users WHERE role = ?').get(role) as
		| { id: string; display_name: string }
		| undefined;
}

/** Both people have their own row; created lazily with the same defaults if missing. */
function ensureSharingRow(userId: string): SharingRow {
	let row = db().prepare('SELECT * FROM sharing_settings WHERE user_id = ?').get(userId) as
		| SharingRow
		| undefined;
	if (!row) {
		const now = Date.now();
		db()
			.prepare(
				`INSERT OR IGNORE INTO sharing_settings
				   (user_id, location_enabled, share_battery, share_heart_rate, telemetry_epoch, updated_at)
				 VALUES (?, 1, 1, 1, 0, ?)`
			)
			.run(userId, now);
		row = { ...DEFAULT_SHARING, user_id: userId, updated_at: now };
	}
	return row;
}

function sharingToApi(row: SharingRow): SharingSettings {
	return {
		locationEnabled: row.location_enabled === 1,
		shareBattery: row.share_battery === 1,
		shareHeartRate: row.share_heart_rate === 1,
		telemetryEpoch: row.telemetry_epoch,
		updatedAt: new Date(row.updated_at).toISOString()
	};
}

export function getSharing(userId: string): SharingSettings {
	return sharingToApi(ensureSharingRow(userId));
}

export interface SharingPatch {
	locationEnabled?: boolean;
	shareBattery?: boolean;
	shareHeartRate?: boolean;
}

/** Update the caller's own sharing switches. */
export function updateSharing(userId: string, patch: SharingPatch): SharingSettings {
	return tx((database) => {
		const current = ensureSharingRow(userId);
		const next = {
			location_enabled:
				patch.locationEnabled === undefined ? current.location_enabled : patch.locationEnabled ? 1 : 0,
			share_battery:
				patch.shareBattery === undefined ? current.share_battery : patch.shareBattery ? 1 : 0,
			share_heart_rate:
				patch.shareHeartRate === undefined ? current.share_heart_rate : patch.shareHeartRate ? 1 : 0
		};
		database
			.prepare(
				`UPDATE sharing_settings
				 SET location_enabled = ?, share_battery = ?, share_heart_rate = ?, updated_at = ?
				 WHERE user_id = ?`
			)
			.run(next.location_enabled, next.share_battery, next.share_heart_rate, Date.now(), userId);
		return sharingToApi(ensureSharingRow(userId));
	});
}

/** Delete the caller's own location samples and bump their telemetry epoch so stale outbox uploads are dropped. */
export function deleteLocationHistory(userId: string): SharingSettings {
	return tx((database) => {
		ensureSharingRow(userId);
		database.prepare('DELETE FROM location_samples WHERE user_id = ?').run(userId);
		database
			.prepare(
				'UPDATE sharing_settings SET telemetry_epoch = telemetry_epoch + 1, updated_at = ? WHERE user_id = ?'
			)
			.run(Date.now(), userId);
		return sharingToApi(ensureSharingRow(userId));
	});
}

// ---------------------------------------------------------------------------
// Heartbeat
// ---------------------------------------------------------------------------

/** Presence + battery for either person; returns the caller's own sharing settings. */
export function heartbeat(
	auth: AuthContext,
	input: { appState: 'foreground' | 'background'; batteryPct?: number | null; charging?: boolean | null }
): { serverTime: string; sharing: SharingSettings } {
	const now = Date.now();
	if (input.batteryPct !== undefined || input.charging !== undefined) {
		db()
			.prepare(
				'UPDATE devices SET last_seen_at = ?, app_state = ?, battery_pct = ?, charging = ?, battery_updated_at = ? WHERE id = ?'
			)
			.run(
				now,
				input.appState,
				input.batteryPct ?? null,
				input.charging === undefined || input.charging === null ? null : input.charging ? 1 : 0,
				now,
				auth.device.id
			);
	} else {
		db()
			.prepare('UPDATE devices SET last_seen_at = ?, app_state = ? WHERE id = ?')
			.run(now, input.appState, auth.device.id);
	}
	return { serverTime: new Date(now).toISOString(), sharing: getSharing(auth.user.id) };
}

// ---------------------------------------------------------------------------
// Location samples
// ---------------------------------------------------------------------------

export interface LocationBatchResult {
	accepted: number;
	duplicates: number;
	dropped: number;
	reason?: 'location_disabled' | 'stale_epoch';
}

export function insertLocationBatch(
	auth: AuthContext,
	input: {
		epoch: number;
		samples: Array<{
			clientId: string;
			recordedAt: string;
			lat: number;
			lon: number;
			accuracyM?: number | null;
			altitudeM?: number | null;
			speedMps?: number | null;
			headingDeg?: number | null;
		}>;
	}
): LocationBatchResult {
	const now = Date.now();
	const sharing = ensureSharingRow(auth.user.id);
	if (sharing.location_enabled !== 1) {
		return { accepted: 0, duplicates: 0, dropped: input.samples.length, reason: 'location_disabled' };
	}
	if (input.epoch !== sharing.telemetry_epoch) {
		return { accepted: 0, duplicates: 0, dropped: input.samples.length, reason: 'stale_epoch' };
	}
	let accepted = 0;
	let duplicates = 0;
	let dropped = 0;
	const insert = db().prepare(
		`INSERT OR IGNORE INTO location_samples
		   (user_id, device_id, client_id, recorded_at, received_at, lat, lon, accuracy_m, altitude_m, speed_mps, heading_deg, source)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pwa')`
	);
	tx(() => {
		for (const s of input.samples) {
			let recordedAt = Date.parse(s.recordedAt);
			if (!Number.isFinite(recordedAt)) {
				dropped += 1;
				continue;
			}
			if (recordedAt > now + 5 * 60 * 1000) recordedAt = now; // clamp future clock skew
			if (recordedAt < now - LIMITS.sampleMaxAgeMs) {
				dropped += 1;
				continue;
			}
			const result = insert.run(
				auth.user.id,
				auth.device.id,
				s.clientId,
				recordedAt,
				now,
				s.lat,
				s.lon,
				s.accuracyM ?? null,
				s.altitudeM ?? null,
				s.speedMps ?? null,
				s.headingDeg ?? null
			);
			if (Number(result.changes) > 0) accepted += 1;
			else duplicates += 1;
		}
	});
	return { accepted, duplicates, dropped };
}

// ---------------------------------------------------------------------------
// Heart rate slot (UI hidden; owner-only ingest kept for the future COROS slot)
// ---------------------------------------------------------------------------

export function addHeartRateSample(
	auth: AuthContext,
	input: { bpm: number; recordedAt?: string; source: 'manual' }
): { bpm: number; recordedAt: string; source: 'manual' } {
	const now = Date.now();
	let recordedAt = input.recordedAt ? Date.parse(input.recordedAt) : now;
	if (!Number.isFinite(recordedAt)) recordedAt = now;
	if (recordedAt > now + 5 * 60 * 1000) recordedAt = now;
	db()
		.prepare(
			'INSERT INTO heart_rate_samples (user_id, bpm, recorded_at, source, created_at) VALUES (?, ?, ?, ?, ?)'
		)
		.run(auth.user.id, input.bpm, recordedAt, input.source, now);
	return { bpm: input.bpm, recordedAt: new Date(recordedAt).toISOString(), source: input.source };
}

function latestHeartRate(userId: string, share: boolean): HeartRateInfo | null {
	if (!share) return null;
	const row = db()
		.prepare(
			`SELECT bpm, recorded_at, source FROM heart_rate_samples
			 WHERE user_id = ? ORDER BY recorded_at DESC, id DESC LIMIT 1`
		)
		.get(userId) as { bpm: number; recorded_at: number; source: 'manual' | 'coros' } | undefined;
	if (!row) return null;
	return {
		bpm: row.bpm,
		recordedAt: new Date(row.recorded_at).toISOString(),
		source: row.source
	};
}

// ---------------------------------------------------------------------------
// Status card — symmetric: one person's status as seen by themselves or by the other person
// ---------------------------------------------------------------------------

/**
 * Status for `targetRole`. When `viewerIsSelf` is true the data is raw/unfiltered; otherwise
 * everything is filtered by the target's own sharing settings (pausing location hides the whole
 * card: location, battery, heart rate, sample count).
 */
export function getPersonStatus(targetRole: Role, viewerIsSelf: boolean): PersonStatus {
	const now = Date.now();
	const target = getUserByRole(targetRole);
	const targetId = target?.id ?? USER_IDS[targetRole];
	const sharingRow = ensureSharingRow(targetId);
	const sharing = sharingToApi(sharingRow);
	const device = db()
		.prepare(
			`SELECT last_seen_at, app_state, battery_pct, charging, battery_updated_at
			 FROM devices WHERE user_id = ?
			 ORDER BY (last_seen_at IS NULL) ASC, last_seen_at DESC, battery_updated_at DESC LIMIT 1`
		)
		.get(targetId) as
		| {
				last_seen_at: number | null;
				app_state: 'foreground' | 'background' | null;
				battery_pct: number | null;
				charging: number | null;
				battery_updated_at: number | null;
		  }
		| undefined;

	const canSeeLocation = viewerIsSelf || sharing.locationEnabled;
	const canSeeBattery = viewerIsSelf || (sharing.locationEnabled && sharing.shareBattery);
	const canSeeHeartRate = viewerIsSelf || (sharing.locationEnabled && sharing.shareHeartRate);

	let batteryPct: number | null = null;
	let charging: boolean | null = null;
	if (canSeeBattery && device && device.battery_pct !== null) {
		const fresh = device.battery_updated_at !== null && now - device.battery_updated_at <= LIMITS.batteryFreshMs;
		if (fresh) {
			batteryPct = device.battery_pct;
			charging = device.charging === null ? null : device.charging === 1;
		}
	}

	let location: LocationInfo | null = null;
	let sampleCount24h = 0;
	if (canSeeLocation) {
		const sample = db()
			.prepare(
				`SELECT lat, lon, accuracy_m, recorded_at FROM location_samples
				 WHERE user_id = ? ORDER BY recorded_at DESC, id DESC LIMIT 1`
			)
			.get(targetId) as { lat: number; lon: number; accuracy_m: number | null; recorded_at: number } | undefined;
		if (sample) {
			location = {
				lat: sample.lat,
				lon: sample.lon,
				accuracyM: sample.accuracy_m,
				recordedAt: new Date(sample.recorded_at).toISOString()
			};
		}
		const count = db()
			.prepare('SELECT COUNT(*) AS n FROM location_samples WHERE user_id = ? AND recorded_at >= ?')
			.get(targetId, now - 24 * 60 * 60 * 1000) as { n: number };
		sampleCount24h = count.n;
	}

	return {
		displayName: target?.display_name ?? '',
		lastSeenAt: device?.last_seen_at ? new Date(device.last_seen_at).toISOString() : null,
		appState: device?.app_state ?? null,
		batteryPct,
		charging,
		heartRate: latestHeartRate(targetId, canSeeHeartRate),
		location,
		sampleCount24h,
		sharing
	};
}

export function getStatus(auth: AuthContext): StatusResponse {
	return {
		self: getPersonStatus(auth.user.role, true),
		other: getPersonStatus(otherRoleOf(auth.user.role), false),
		unreadCount: getUnreadCount(auth.user.id),
		serverTime: new Date().toISOString()
	};
}

// ---------------------------------------------------------------------------
// Retention
// ---------------------------------------------------------------------------

export function purgeLocationRetention(now = Date.now()): number {
	const cutoff = now - config.locationRetentionDays * 24 * 60 * 60 * 1000;
	const result = db().prepare('DELETE FROM location_samples WHERE recorded_at < ?').run(cutoff);
	return Number(result.changes);
}

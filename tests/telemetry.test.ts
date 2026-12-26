import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../src/lib/server/db/index.ts';
import { authFor, seedPair } from './helpers.ts';

let telemetry: typeof import('../src/lib/server/services/telemetry.ts');

const OWNER = 'usr_owner';
const PARTNER = 'usr_partner';

beforeAll(async () => {
	seedPair('Alex', 'Sam');
	telemetry = await import('../src/lib/server/services/telemetry.ts');
});

function iso(ms: number): string {
	return new Date(ms).toISOString();
}

function sampleCount(userId: string): number {
	return (db().prepare('SELECT COUNT(*) AS n FROM location_samples WHERE user_id = ?').get(userId) as { n: number }).n;
}

describe('sharing settings (per person, symmetric)', () => {
	it('both people start with the same safe defaults', () => {
		for (const userId of [OWNER, PARTNER]) {
			expect(telemetry.getSharing(userId)).toMatchObject({
				locationEnabled: true,
				shareBattery: true,
				shareHeartRate: true,
				telemetryEpoch: 0
			});
		}
	});

	it('patches only the person whose settings change and bumps updatedAt', async () => {
		const before = telemetry.getSharing(PARTNER);
		await new Promise((resolve) => setTimeout(resolve, 5));
		const next = telemetry.updateSharing(PARTNER, { shareBattery: false, shareHeartRate: false });
		expect(next.shareBattery).toBe(false);
		expect(next.shareHeartRate).toBe(false);
		expect(next.locationEnabled).toBe(true);
		expect(Date.parse(next.updatedAt)).toBeGreaterThanOrEqual(Date.parse(before.updatedAt));
		// The other person's settings are untouched.
		expect(telemetry.getSharing(OWNER)).toMatchObject({ shareBattery: true, shareHeartRate: true });
		telemetry.updateSharing(PARTNER, { shareBattery: true, shareHeartRate: true });
	});
});

describe('heartbeat', () => {
	it('stores presence and battery for either person and returns their own sharing', () => {
		const owner = authFor('owner');
		const before = Date.now();
		const ownerResult = telemetry.heartbeat(owner, {
			appState: 'foreground',
			batteryPct: 78,
			charging: false
		});
		expect(ownerResult.sharing).toEqual(telemetry.getSharing(OWNER));
		expect(Date.parse(ownerResult.serverTime)).toBeGreaterThanOrEqual(before);
		const ownerDevice = db()
			.prepare('SELECT last_seen_at, app_state, battery_pct, charging, battery_updated_at FROM devices WHERE id = ?')
			.get(owner.device.id) as {
			last_seen_at: number;
			app_state: string;
			battery_pct: number;
			charging: number;
			battery_updated_at: number;
		};
		expect(ownerDevice.app_state).toBe('foreground');
		expect(ownerDevice.battery_pct).toBe(78);
		expect(ownerDevice.charging).toBe(0);
		expect(ownerDevice.last_seen_at).toBeGreaterThanOrEqual(before);

		// The partner's device now reports battery too, and gets back the partner's own sharing.
		const partner = authFor('partner');
		const partnerResult = telemetry.heartbeat(partner, {
			appState: 'foreground',
			batteryPct: 55,
			charging: true
		});
		expect(partnerResult.sharing).toEqual(telemetry.getSharing(PARTNER));
		const partnerDevice = db()
			.prepare('SELECT battery_pct, charging, app_state FROM devices WHERE id = ?')
			.get(partner.device.id) as { battery_pct: number | null; charging: number | null; app_state: string };
		expect(partnerDevice.battery_pct).toBe(55);
		expect(partnerDevice.charging).toBe(1);
		expect(partnerDevice.app_state).toBe('foreground');

		// One person's sharing switches never leak into the other person's heartbeat response.
		telemetry.updateSharing(PARTNER, { shareBattery: false });
		expect(telemetry.heartbeat(owner, { appState: 'foreground' }).sharing.shareBattery).toBe(true);
		expect(telemetry.heartbeat(partner, { appState: 'foreground' }).sharing.shareBattery).toBe(false);
		telemetry.updateSharing(PARTNER, { shareBattery: true });
	});
});

describe('location batches', () => {
	it('accepts new samples and dedupes by clientId', () => {
		const owner = authFor('owner');
		const now = Date.now();
		const samples = [
			{ clientId: 'dup-1', recordedAt: iso(now - 10 * 60_000), lat: 48.85, lon: 2.35, accuracyM: 10 },
			{ clientId: 'dup-2', recordedAt: iso(now - 5 * 60_000), lat: 48.86, lon: 2.36, accuracyM: 12 }
		];
		const first = telemetry.insertLocationBatch(owner, { epoch: telemetry.getSharing(OWNER).telemetryEpoch, samples });
		expect(first).toEqual({ accepted: 2, duplicates: 0, dropped: 0 });
		const second = telemetry.insertLocationBatch(owner, { epoch: telemetry.getSharing(OWNER).telemetryEpoch, samples });
		expect(second).toEqual({ accepted: 0, duplicates: 2, dropped: 0 });
	});

	it('lets the partner upload with their own epoch too', () => {
		const partner = authFor('partner');
		const now = Date.now();
		const result = telemetry.insertLocationBatch(partner, {
			epoch: telemetry.getSharing(PARTNER).telemetryEpoch,
			samples: [{ clientId: 'partner-1', recordedAt: iso(now - 60_000), lat: 51.5, lon: -0.12 }]
		});
		expect(result).toEqual({ accepted: 1, duplicates: 0, dropped: 0 });
		const row = db()
			.prepare('SELECT user_id FROM location_samples WHERE client_id = ?')
			.get('partner-1') as { user_id: string };
		expect(row.user_id).toBe(PARTNER);
	});

	it('clamps future timestamps to now and drops samples older than 7 days', () => {
		const owner = authFor('owner');
		const now = Date.now();
		const result = telemetry.insertLocationBatch(owner, {
			epoch: telemetry.getSharing(OWNER).telemetryEpoch,
			samples: [
				{ clientId: 'future-1', recordedAt: iso(now + 60 * 60_000), lat: 1, lon: 1 },
				{ clientId: 'stale-1', recordedAt: iso(now - 8 * 24 * 60 * 60 * 1000), lat: 1, lon: 1 }
			]
		});
		expect(result.accepted).toBe(1);
		expect(result.dropped).toBe(1);
		const row = db()
			.prepare('SELECT recorded_at, received_at FROM location_samples WHERE client_id = ?')
			.get('future-1') as { recorded_at: number; received_at: number };
		expect(row.recorded_at).toBeLessThanOrEqual(now + 1000);
		expect(row.recorded_at).toBeGreaterThanOrEqual(now - 1000);
	});

	it('drops the whole batch when that person’s sharing is disabled or their epoch is stale', () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const now = Date.now();
		telemetry.updateSharing(OWNER, { locationEnabled: false });
		const disabled = telemetry.insertLocationBatch(owner, {
			epoch: telemetry.getSharing(OWNER).telemetryEpoch,
			samples: [{ clientId: 'off-1', recordedAt: iso(now), lat: 1, lon: 1 }]
		});
		expect(disabled).toEqual({ accepted: 0, duplicates: 0, dropped: 1, reason: 'location_disabled' });
		// The partner is unaffected by the owner's pause.
		const partnerOk = telemetry.insertLocationBatch(partner, {
			epoch: telemetry.getSharing(PARTNER).telemetryEpoch,
			samples: [{ clientId: 'partner-ok-during-owner-pause', recordedAt: iso(now), lat: 2, lon: 2 }]
		});
		expect(partnerOk.accepted).toBe(1);
		telemetry.updateSharing(OWNER, { locationEnabled: true });

		const staleEpoch = telemetry.insertLocationBatch(owner, {
			epoch: 999,
			samples: [{ clientId: 'epoch-1', recordedAt: iso(now), lat: 1, lon: 1 }]
		});
		expect(staleEpoch).toEqual({ accepted: 0, duplicates: 0, dropped: 1, reason: 'stale_epoch' });

		telemetry.updateSharing(PARTNER, { locationEnabled: false });
		const partnerPaused = telemetry.insertLocationBatch(partner, {
			epoch: telemetry.getSharing(PARTNER).telemetryEpoch,
			samples: [{ clientId: 'partner-paused', recordedAt: iso(now), lat: 2, lon: 2 }]
		});
		expect(partnerPaused.reason).toBe('location_disabled');
		telemetry.updateSharing(PARTNER, { locationEnabled: true });
	});
});

describe('status cards (symmetric)', () => {
	it('gives each person their own raw data and the other person filtered by their sharing settings', async () => {
		const owner = authFor('owner'); // viewer
		const partner = authFor('partner'); // viewer
		const ownerAuth = authFor('owner'); // heartbeat/upload target (newest device)
		const partnerAuth = authFor('partner'); // heartbeat/upload target (newest device)
		await new Promise((resolve) => setTimeout(resolve, 5));
		telemetry.heartbeat(ownerAuth, { appState: 'foreground', batteryPct: 64, charging: true });
		telemetry.heartbeat(partnerAuth, { appState: 'foreground', batteryPct: 52, charging: false });
		telemetry.addHeartRateSample(ownerAuth, { bpm: 71, source: 'manual' });
		const now = Date.now();
		telemetry.insertLocationBatch(ownerAuth, {
			epoch: telemetry.getSharing(OWNER).telemetryEpoch,
			samples: [{ clientId: 'status-owner', recordedAt: iso(now), lat: 48.85, lon: 2.35 }]
		});
		telemetry.insertLocationBatch(partnerAuth, {
			epoch: telemetry.getSharing(PARTNER).telemetryEpoch,
			samples: [{ clientId: 'status-partner', recordedAt: iso(now), lat: 51.5, lon: -0.12 }]
		});
		telemetry.updateSharing(OWNER, { locationEnabled: true, shareBattery: true, shareHeartRate: true });
		telemetry.updateSharing(PARTNER, { locationEnabled: true, shareBattery: true, shareHeartRate: true });

		// Owner's /status: self raw (Alex), other = partner filtered by her sharing (Sam).
		const ownerStatus = telemetry.getStatus(owner);
		expect(ownerStatus.self.displayName).toBe('Alex');
		expect(ownerStatus.self.batteryPct).toBe(64);
		expect(ownerStatus.self.charging).toBe(true);
		expect(ownerStatus.self.heartRate?.bpm).toBe(71);
		expect(ownerStatus.self.location).not.toBeNull();
		expect(ownerStatus.self.sampleCount24h).toBeGreaterThan(0);
		expect(ownerStatus.other.displayName).toBe('Sam');
		expect(ownerStatus.other.batteryPct).toBe(52);
		expect(ownerStatus.other.charging).toBe(false);
		expect(ownerStatus.other.location).not.toBeNull();
		expect(ownerStatus.other.sharing.locationEnabled).toBe(true);
		expect(ownerStatus.unreadCount).toBeGreaterThanOrEqual(0);

		// Partner's /status: self raw (Sam), other = owner filtered by his sharing (Alex).
		const partnerStatus = telemetry.getStatus(partner);
		expect(partnerStatus.self.displayName).toBe('Sam');
		expect(partnerStatus.self.batteryPct).toBe(52);
		expect(partnerStatus.other.displayName).toBe('Alex');
		expect(partnerStatus.other.batteryPct).toBe(64);
		expect(partnerStatus.other.heartRate?.bpm).toBe(71);
		expect(partnerStatus.other.location).not.toBeNull();

		// Partner hides battery + heart rate from the owner.
		telemetry.updateSharing(PARTNER, { shareBattery: false, shareHeartRate: false });
		const ownerSeesPartnerHidden = telemetry.getStatus(owner).other;
		expect(ownerSeesPartnerHidden.location).not.toBeNull();
		expect(ownerSeesPartnerHidden.batteryPct).toBeNull();
		expect(ownerSeesPartnerHidden.charging).toBeNull();
		expect(ownerSeesPartnerHidden.heartRate).toBeNull();
		// Her own card still shows her own raw data.
		expect(telemetry.getStatus(partner).self.batteryPct).toBe(52);

		// Owner hides battery + heart rate from the partner; his own card is still raw.
		telemetry.updateSharing(OWNER, { shareBattery: false, shareHeartRate: false });
		const partnerSeesOwnerHidden = telemetry.getStatus(partner).other;
		expect(partnerSeesOwnerHidden.location).not.toBeNull();
		expect(partnerSeesOwnerHidden.batteryPct).toBeNull();
		expect(partnerSeesOwnerHidden.heartRate).toBeNull();
		expect(telemetry.getStatus(owner).self.batteryPct).toBe(64);
		telemetry.updateSharing(OWNER, { shareBattery: true, shareHeartRate: true });
		telemetry.updateSharing(PARTNER, { shareBattery: true, shareHeartRate: true });

		// Partner pauses location → owner sees her whole card paused; she still sees her own data.
		telemetry.updateSharing(PARTNER, { locationEnabled: false });
		const ownerSeesPartnerPaused = telemetry.getStatus(owner).other;
		expect(ownerSeesPartnerPaused.location).toBeNull();
		expect(ownerSeesPartnerPaused.batteryPct).toBeNull();
		expect(ownerSeesPartnerPaused.charging).toBeNull();
		expect(ownerSeesPartnerPaused.heartRate).toBeNull();
		expect(ownerSeesPartnerPaused.sampleCount24h).toBe(0);
		expect(ownerSeesPartnerPaused.sharing.locationEnabled).toBe(false);
		expect(telemetry.getStatus(partner).self.location).not.toBeNull();
		expect(telemetry.getStatus(partner).self.batteryPct).toBe(52);
		// Owner pausing symmetrically hides the owner's card from the partner, not from himself.
		telemetry.updateSharing(OWNER, { locationEnabled: false });
		expect(telemetry.getStatus(partner).other.location).toBeNull();
		expect(telemetry.getStatus(partner).other.batteryPct).toBeNull();
		expect(telemetry.getStatus(owner).self.location).not.toBeNull();
		telemetry.updateSharing(OWNER, { locationEnabled: true });
		telemetry.updateSharing(PARTNER, { locationEnabled: true });
	});

	it('hides stale battery readings from the other person', () => {
		const ownerAuth = authFor('owner');
		telemetry.heartbeat(ownerAuth, { appState: 'foreground', batteryPct: 42, charging: false });
		db()
			.prepare('UPDATE devices SET battery_updated_at = ? WHERE id = ?')
			.run(Date.now() - 45 * 60_000, ownerAuth.device.id);
		const partner = authFor('partner');
		const view = telemetry.getStatus(partner).other;
		expect(view.batteryPct).toBeNull();
		expect(view.charging).toBeNull();
	});
});

describe('deletion and retention', () => {
	it('deleting history clears only that person’s samples and bumps only their epoch', () => {
		const partner = authFor('partner');
		const owner = authFor('owner');
		const ownerBefore = telemetry.getSharing(OWNER);
		const partnerBefore = telemetry.getSharing(PARTNER);
		// Make sure both people have samples right now.
		telemetry.insertLocationBatch(partner, {
			epoch: partnerBefore.telemetryEpoch,
			samples: [{ clientId: 'p-del-1', recordedAt: iso(Date.now()), lat: 2, lon: 2 }]
		});
		telemetry.insertLocationBatch(owner, {
			epoch: ownerBefore.telemetryEpoch,
			samples: [{ clientId: 'o-del-1', recordedAt: iso(Date.now()), lat: 3, lon: 3 }]
		});

		const next = telemetry.deleteLocationHistory(PARTNER);
		expect(next.telemetryEpoch).toBe(partnerBefore.telemetryEpoch + 1);
		expect(telemetry.getSharing(OWNER).telemetryEpoch).toBe(ownerBefore.telemetryEpoch);
		expect(sampleCount(PARTNER)).toBe(0);
		expect(sampleCount(OWNER)).toBeGreaterThan(0);

		// Late uploads from the partner's old epoch are dropped; the owner's epoch is still accepted.
		const late = telemetry.insertLocationBatch(partner, {
			epoch: partnerBefore.telemetryEpoch,
			samples: [{ clientId: 'late-1', recordedAt: iso(Date.now()), lat: 1, lon: 1 }]
		});
		expect(late.reason).toBe('stale_epoch');
		const ownerStillOk = telemetry.insertLocationBatch(owner, {
			epoch: ownerBefore.telemetryEpoch,
			samples: [{ clientId: 'o-after-del', recordedAt: iso(Date.now()), lat: 4, lon: 4 }]
		});
		expect(ownerStillOk.accepted).toBe(1);

		// Deleting the owner's history leaves the partner's settings/epoch alone.
		const ownerNext = telemetry.deleteLocationHistory(OWNER);
		expect(ownerNext.telemetryEpoch).toBe(ownerBefore.telemetryEpoch + 1);
		expect(sampleCount(OWNER)).toBe(0);
		expect(next.telemetryEpoch).toBe(telemetry.getSharing(PARTNER).telemetryEpoch);
	});

	it('purges samples older than the retention window for both people', () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		const now = Date.now();
		telemetry.insertLocationBatch(owner, {
			epoch: telemetry.getSharing(OWNER).telemetryEpoch,
			samples: [{ clientId: 'fresh-o', recordedAt: iso(now - 2 * 24 * 60 * 60_000), lat: 5, lon: 5 }]
		});
		telemetry.insertLocationBatch(partner, {
			epoch: telemetry.getSharing(PARTNER).telemetryEpoch,
			samples: [{ clientId: 'fresh-p', recordedAt: iso(now - 2 * 24 * 60 * 60_000), lat: 6, lon: 6 }]
		});
		// Force the rows to look ancient, then purge with an injected clock.
		db()
			.prepare('UPDATE location_samples SET recorded_at = ? WHERE client_id IN (?, ?)')
			.run(now - 40 * 24 * 60 * 60_000, 'fresh-o', 'fresh-p');
		const purged = telemetry.purgeLocationRetention(now);
		expect(purged).toBe(2);
		expect(sampleCount(OWNER)).toBe(0);
		expect(sampleCount(PARTNER)).toBe(0);
	});
});

import { logger } from './logger';
import { db } from './db';
import { cleanupChatRelay } from './services/chat';
import { pollTrackedFlights } from './services/flights';
import { cleanupExpiredMediaCache, cleanupOrphanMedia } from './services/media';
import { pruneOldInteractions } from './services/messages';
import { drainPushQueue, enablePushKick } from './services/push';
import { purgeLocationRetention } from './services/telemetry';

// New jobs are drained immediately via `notifyPushQueued()`; this timer is only the safety net
// for retries (backoff) and anything missed.
const TWO_SECONDS = 2_000;
const THIRTY_SECONDS = 30_000;
const ONE_HOUR = 60 * 60 * 1000;
const ONE_DAY = 24 * ONE_HOUR;

let started = false;

async function pushTick(): Promise<void> {
	try {
		await drainPushQueue();
	} catch (err) {
		logger.error('push_tick_failed', { error: (err as Error).message });
	}
}

async function flightTick(): Promise<void> {
	try {
		// The service itself checks eligibility + the configured poll interval, so this tick only
		// needs to wake up often enough; one batched upstream request covers every tracked flight.
		await pollTrackedFlights();
	} catch (err) {
		logger.warn('flight_tick_failed', { error: (err as Error).message });
	}
}

async function maintenanceTick(): Promise<void> {
	try {
		const now = Date.now();
		const database = db();
		const purgedLocations = purgeLocationRetention(now);
		const prunedInteractions = pruneOldInteractions();
		const purgedMedia = await cleanupOrphanMedia(now);
		const expiredMediaCache = await cleanupExpiredMediaCache(now);
		const chatRelay = await cleanupChatRelay(now);
		const prunedJobs = database
			.prepare(
				"DELETE FROM push_jobs WHERE status IN ('sent', 'failed', 'cancelled') AND created_at < ?"
			)
			.run(now - 30 * ONE_DAY);
		database.prepare('DELETE FROM invites WHERE expires_at < ?').run(now - 7 * ONE_DAY);
		// Sessions never expire; only revoked ones are cleaned up after 30 days.
		database
			.prepare('DELETE FROM sessions WHERE revoked_at IS NOT NULL AND revoked_at < ?')
			.run(now - 30 * ONE_DAY);
		if (
			purgedLocations ||
			prunedInteractions > 0 ||
			purgedMedia ||
			expiredMediaCache > 0 ||
			chatRelay.envelopes > 0 ||
			chatRelay.blobs > 0 ||
			Number(prunedJobs.changes) > 0
		) {
			logger.info('maintenance', {
				purgedLocations,
				prunedInteractions,
				purgedMedia,
				expiredMediaCache,
				chatRelayEnvelopes: chatRelay.envelopes,
				chatRelayBlobs: chatRelay.blobs,
				prunedJobs: Number(prunedJobs.changes)
			});
		}
	} catch (err) {
		logger.error('maintenance_failed', { error: (err as Error).message });
	}
}

/** Start the in-process workers (push queue + retention). Idempotent. */
export function startJobs(): void {
	if (started) return;
	started = true;
	enablePushKick();
	const pushTimer = setInterval(() => void pushTick(), TWO_SECONDS);
	const maintenanceTimer = setInterval(() => void maintenanceTick(), ONE_HOUR);
	const flightTimer = setInterval(() => void flightTick(), THIRTY_SECONDS);
	pushTimer.unref?.();
	maintenanceTimer.unref?.();
	flightTimer.unref?.();
	void pushTick();
	void maintenanceTick();
	void flightTick();
}

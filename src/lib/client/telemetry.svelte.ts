import { api, ApiError } from './api.ts';
import { newUuid } from './uuid.ts';
import {
	kvSet,
	outboxAll,
	outboxClear,
	outboxCount,
	outboxDelete,
	outboxPut,
	type OutboxSample
} from './idb.ts';
import type { SharingSettings } from '#lib/shared/types.ts';

export type GeoStatus = 'idle' | 'ok' | 'denied' | 'unavailable' | 'timeout' | 'error';

const HEARTBEAT_MS = 60_000;
const SAMPLE_CHECK_MS = 15_000;
const FLUSH_CHECK_MS = 30_000;

type BatteryLike = { level: number; charging: boolean };

class TelemetryService {
	sharing = $state<SharingSettings | null>(null);
	geoStatus = $state<GeoStatus>('idle');
	lastSampleAt = $state<number | null>(null);
	outboxCount = $state(0);
	lastUploadAt = $state<number | null>(null);
	uploading = $state(false);

	private intervalMs = 5 * 60_000;
	private started = false;
	private sampling = false;
	private flushing = false;
	private pendingRequest = false;
	private timers: number[] = [];
	private battery: BatteryLike | null = null;
	private onSharingChanged: ((settings: SharingSettings) => void) | null = null;

	/** Both people sample location, report battery and upload their own track. */
	start(opts: {
		intervalMinutes: number;
		sharing: SharingSettings | null;
		onSharing?: (settings: SharingSettings) => void;
	}): void {
		if (this.started) return;
		this.started = true;
		this.intervalMs = Math.max(1, opts.intervalMinutes) * 60_000;
		this.onSharingChanged = opts.onSharing ?? null;
		this.applySharing(opts.sharing, false);

		document.addEventListener('visibilitychange', this.handleVisibility);
		window.addEventListener('online', this.handleOnline);

		if (typeof navigator !== 'undefined' && 'getBattery' in navigator) {
			const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryLike> };
			nav
				.getBattery?.()
				.then((battery) => {
					this.battery = battery;
				})
				.catch(() => {});
		}

		this.timers.push(
			window.setInterval(() => {
				if (document.visibilityState === 'visible') void this.heartbeat('foreground');
			}, HEARTBEAT_MS)
		);
		this.timers.push(
			window.setInterval(() => {
				if (document.visibilityState === 'visible') this.sampleIfDue();
			}, SAMPLE_CHECK_MS)
		);
		this.timers.push(
			window.setInterval(() => {
				if (document.visibilityState === 'visible') void this.flushOutbox();
			}, FLUSH_CHECK_MS)
		);

		void this.refreshCount();
		void this.heartbeat('foreground');
		this.sampleIfDue();
		void this.flushOutbox();
	}

	stop(): void {
		this.started = false;
		for (const timer of this.timers) clearInterval(timer);
		this.timers = [];
		document.removeEventListener('visibilitychange', this.handleVisibility);
		window.removeEventListener('online', this.handleOnline);
	}

	get running(): boolean {
		return this.started;
	}

	/** Take a sample right now (the "Share now" button). */
	shareNow(): void {
		if (!this.sharing?.locationEnabled) return;
		this.sampleIfDue(true);
	}

	/**
	 * The other person pressed "Request update!": refresh presence/battery and take a fresh
	 * location fix now. If the app is in the background, the request is remembered and honoured
	 * as soon as it becomes visible (e.g. tapping the notification).
	 */
	refreshNow(): void {
		this.pendingRequest = true;
		if (document.visibilityState !== 'visible') return;
		this.pendingRequest = false;
		void this.heartbeat('foreground');
		this.sampleIfDue(true);
	}

	/** Push sharing settings in from a PATCH response (Settings page). */
	applyExternalSharing(settings: SharingSettings): void {
		this.applySharing(settings, false);
		if (settings.locationEnabled) this.sampleIfDue();
	}

	private handleVisibility = (): void => {
		if (document.visibilityState === 'visible') {
			void this.heartbeat('foreground');
			if (this.pendingRequest) {
				this.pendingRequest = false;
				this.sampleIfDue(true);
			} else {
				this.sampleIfDue();
			}
			void this.flushOutbox();
		} else {
			void this.heartbeat('background', true);
		}
	};

	private handleOnline = (): void => {
		void this.heartbeat('foreground');
		this.sampleIfDue();
		void this.flushOutbox();
	};

	private applySharing(next: SharingSettings | null, notify: boolean): void {
		const prev = this.sharing;
		this.sharing = next;
		if (next) void kvSet('telemetryEpoch', next.telemetryEpoch);
		if (prev && next && prev.telemetryEpoch !== next.telemetryEpoch) {
			// History was deleted elsewhere: samples still waiting in the outbox are stale.
			void this.clearOutbox();
		}
		if (next && !next.locationEnabled) {
			// Paused: never resurrect old samples when sharing is turned back on later.
			void this.clearOutbox();
		}
		if (notify && next) this.onSharingChanged?.(next);
		if (notify && next?.locationEnabled && document.visibilityState === 'visible') {
			this.sampleIfDue();
		}
	}

	private async heartbeat(appState: 'foreground' | 'background', keepalive = false): Promise<void> {
		if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
		const payload: Record<string, unknown> = { appState };
		if (this.battery) {
			payload.batteryPct = Math.round(this.battery.level * 100);
			payload.charging = this.battery.charging;
		}
		if (keepalive) {
			try {
				await fetch('/api/v1/devices/self/heartbeat', {
					method: 'POST',
					credentials: 'same-origin',
					keepalive: true,
					headers: { 'content-type': 'application/json', accept: 'application/json' },
					body: JSON.stringify(payload)
				});
			} catch {
				// best effort while hiding
			}
			return;
		}
		try {
			const result = await api.post<{ serverTime: string; sharing: SharingSettings }>(
				'/api/v1/devices/self/heartbeat',
				payload
			);
			this.applySharing(result.sharing, true);
		} catch {
			// offline / 401 (handled globally)
		}
	}

	private sampleIfDue(force = false): void {
		if (!this.started) return;
		if (document.visibilityState !== 'visible') return;
		if (!this.sharing?.locationEnabled) return;
		if (this.sampling) return;
		const now = Date.now();
		if (!force && this.lastSampleAt && now - this.lastSampleAt < this.intervalMs) return;
		if (!('geolocation' in navigator)) {
			this.geoStatus = 'unavailable';
			return;
		}
		this.sampling = true;
		this.lastSampleAt = now;
		navigator.geolocation.getCurrentPosition(
			(position) => {
				this.sampling = false;
				this.geoStatus = 'ok';
				const sample: OutboxSample = {
					clientId: newUuid(),
					recordedAt: new Date(position.timestamp || Date.now()).toISOString(),
					lat: position.coords.latitude,
					lon: position.coords.longitude,
					accuracyM: position.coords.accuracy ?? null,
					altitudeM: position.coords.altitude ?? null,
					speedMps: position.coords.speed ?? null,
					headingDeg: position.coords.heading ?? null,
					attempts: 0,
					nextAttemptAt: 0
				};
				void this.enqueue(sample);
			},
			(error) => {
				this.sampling = false;
				this.geoStatus =
					error.code === 1
						? 'denied'
						: error.code === 2
							? 'unavailable'
							: error.code === 3
								? 'timeout'
								: 'error';
				// Retry in about a minute rather than waiting the full interval.
				this.lastSampleAt = Date.now() - this.intervalMs + 60_000;
			},
			{ enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 }
		);
	}

	private async enqueue(sample: OutboxSample): Promise<void> {
		await outboxPut(sample);
		await this.refreshCount();
		void this.flushOutbox();
	}

	private async refreshCount(): Promise<void> {
		this.outboxCount = await outboxCount();
	}

	private async clearOutbox(): Promise<void> {
		await outboxClear();
		this.outboxCount = 0;
	}

	private async flushOutbox(): Promise<void> {
		if (!this.started || this.flushing) return;
		if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
		this.flushing = true;
		try {
			const all = await outboxAll();
			const now = Date.now();
			const due = all.filter((sample) => sample.nextAttemptAt <= now).slice(0, 50);
			if (due.length === 0) return;
			const epoch = this.sharing?.telemetryEpoch ?? 0;
			this.uploading = true;
			try {
				const result = await api.post<{
					accepted: number;
					duplicates: number;
					dropped: number;
					reason?: string;
				}>('/api/v1/telemetry/locations', {
					epoch,
					samples: due.map((sample) => ({
						clientId: sample.clientId,
						recordedAt: sample.recordedAt,
						lat: sample.lat,
						lon: sample.lon,
						accuracyM: sample.accuracyM,
						altitudeM: sample.altitudeM,
						speedMps: sample.speedMps,
						headingDeg: sample.headingDeg
					}))
				});
				if (result.reason) {
					// Sharing was paused or history was deleted: drop everything queued.
					await outboxClear();
					await this.refreshCount();
					return;
				}
				await outboxDelete(due.map((sample) => sample.clientId));
				this.lastUploadAt = Date.now();
			} catch (err) {
				if (err instanceof ApiError && err.status === 401) return;
				const retryAt = Date.now();
				for (const sample of due) {
					const attempts = sample.attempts + 1;
					await outboxPut({
						...sample,
						attempts,
						nextAttemptAt: retryAt + Math.min(30_000 * 2 ** Math.min(attempts, 6), 30 * 60_000)
					});
				}
			} finally {
				this.uploading = false;
			}
		} finally {
			this.flushing = false;
			await this.refreshCount();
		}
	}
}

export const telemetry = new TelemetryService();

// App-wide client store for the pair's flights: active tracking list + browsable history. Reads
// only from the server (`GET /api/v1/flights`); live tracking itself runs server-side in the
// background job, and SSE `flight` hints / the visible poller refresh this snapshot.
import { api, errorMessage } from './api.ts';
import { online } from './online.svelte.ts';
import type { Flight, FlightsResponse } from '#lib/shared/flights.ts';

class FlightsStore {
	flights = $state<Flight[]>([]);
	loading = $state(false);
	loaded = $state(false);
	error = $state<string | null>(null);

	/** Scheduled + active flights (at most MAX_TRACKED_FLIGHTS). */
	tracked = $derived(this.flights.filter((flight) => flight.status !== 'landed'));
	/** Landed / history-only flights, already sorted newest first by the server. */
	history = $derived(this.flights.filter((flight) => flight.status === 'landed'));

	private refreshing = false;
	private version = 0;

	async refresh(): Promise<void> {
		if (online.offline || this.refreshing) return;
		this.refreshing = true;
		const startedAt = this.version;
		if (!this.loaded) this.loading = true;
		try {
			const res = await api.get<FlightsResponse>('/api/v1/flights');
			if (startedAt === this.version) {
				this.flights = res.flights;
				this.loaded = true;
				this.error = null;
			}
		} catch (err) {
			if (startedAt === this.version && !this.loaded) {
				this.error = errorMessage(err, "Couldn't load flights.");
			}
		} finally {
			if (startedAt === this.version) this.loading = false;
			this.refreshing = false;
		}
	}

	/** Replace the snapshot from a mutation/refresh response without a second round-trip. */
	apply(flights: Flight[]): void {
		this.version += 1;
		this.flights = flights;
		this.loaded = true;
		this.error = null;
	}

	reset(): void {
		this.version += 1;
		this.flights = [];
		this.loading = false;
		this.loaded = false;
		this.error = null;
	}
}

export const flightsStore = new FlightsStore();

// Durable outgoing queue ("outbox") for operations that must survive being offline and an app
// restart. Each feature registers a handler for its `kind`; the manager processes items oldest
// first, one at a time, and stops at the first retryable failure so per-feature ordering holds.
// Handlers return:
//   { status: 'done' }                      → remove the item;
//   { status: 'drop', error? }              → permanent failure: remove + let feature clean up;
//   { status: 'retry', error?, payload? }   → keep it and stop this pass (network still down etc.);
//   { status: 'failed', error, payload? }   → permanent failure kept in the list for the feature's
//                                             UI (e.g. Send queue) to show + let the person dismiss.
// A handler may return an updated `payload` with retry/failed (e.g. an already-uploaded media id)
// so the next attempt does not repeat work.
//
// It flushes on launch, on `am:reconnected` (connectivity restored), on `am:resumed` (after the
// session re-booted), when the tab becomes visible, and every 15 s while online.
//
// `items`, `pendingCount`, `failedCount` and `activeId` are reactive so pages can render the
// queue (Send tab) and badges/banners can count waiting work.

import { online } from './online.svelte.ts';
import {
	sendOutboxAll,
	sendOutboxDelete,
	sendOutboxPut,
	type OutboxRecord
} from './idb.ts';

export interface OutboxEnqueueInput {
	/** Globally unique id (Chat uses the local message id; Send uses the message clientId). */
	id: string;
	kind: string;
	/** Feature-specific data; defaults to {}. */
	payload?: Record<string, unknown>;
	/** Ordering timestamp (Chat uses the local message createdAt). Defaults to now. */
	createdAt?: number;
}

export type OutboxOutcome =
	| { status: 'done' }
	| { status: 'drop'; error?: string }
	| { status: 'retry'; error?: string; payload?: Record<string, unknown> }
	| { status: 'failed'; error: string; payload?: Record<string, unknown> };

export type OutboxHandler = (item: OutboxRecord) => Promise<OutboxOutcome>;
/** Optional feature cleanup when a waiting/failed item is cancelled from the UI. */
export type OutboxCancelHandler = (item: OutboxRecord) => void | Promise<void>;

const FLUSH_INTERVAL_MS = 15_000;

class OutboxManager {
	/**
	 * All outbox records, oldest first (including failed items awaiting dismissal). Raw state:
	 * the list is always replaced wholesale from IndexedDB, and record payloads (Blobs, nested
	 * objects) must never become deep proxies or IDB structured-clone writes would fail.
	 */
	items = $state.raw<OutboxRecord[]>([]);
	/** Id of the record currently being processed by a handler, or null. */
	activeId = $state<string | null>(null);
	/** Live upload progress (0–100) for the record currently uploading media, keyed by item id. */
	progress = $state<Record<string, number>>({});
	/** Waiting/sending items (failed items are excluded — they need a decision, not a retry). */
	pendingCount = $derived(this.items.reduce((count, item) => count + (item.failedAt ? 0 : 1), 0));
	/** Items a handler marked as permanently failed and are still shown until cancelled. */
	failedCount = $derived(this.items.reduce((count, item) => count + (item.failedAt ? 1 : 0), 0));

	private handlers = new Map<string, OutboxHandler>();
	private cancelHandlers = new Map<string, OutboxCancelHandler>();
	private processing = false;
	private started = false;

	register(kind: string, handler: OutboxHandler, onCancel?: OutboxCancelHandler): void {
		this.handlers.set(kind, handler);
		if (onCancel) this.cancelHandlers.set(kind, onCancel);
	}

	hasHandler(kind: string): boolean {
		return this.handlers.has(kind);
	}

	/** Update the upload progress (0–100) shown by Send queue / Chat bubbles for one item. */
	setProgress(id: string, percent: number): void {
		const next = Math.max(0, Math.min(100, Math.round(percent)));
		if (this.progress[id] === next) return;
		this.progress = { ...this.progress, [id]: next };
	}

	clearProgress(id: string): void {
		if (!(id in this.progress)) return;
		const next = { ...this.progress };
		delete next[id];
		this.progress = next;
	}

	/** Number of waiting/sending items, optionally only one kind (Chat uses this for its banner). */
	pendingFor(kind?: string): number {
		return this.items.reduce(
			(count, item) =>
				count + (!item.failedAt && (kind === undefined || item.kind === kind) ? 1 : 0),
			0
		);
	}

	/** Reload the reactive item list from IndexedDB. */
	async refresh(): Promise<void> {
		this.items = await sendOutboxAll();
	}

	/** Backwards-compatible alias used by older call sites. */
	async refreshCount(): Promise<void> {
		await this.refresh();
	}

	/** Persist a new outgoing item. Triggers a flush immediately unless `flush: false`. */
	async enqueue(input: OutboxEnqueueInput, options: { flush?: boolean } = {}): Promise<void> {
		const now = Date.now();
		const record: OutboxRecord = {
			id: input.id,
			kind: input.kind,
			createdAt: input.createdAt ?? now,
			enqueuedAt: now,
			attempts: 0,
			lastAttemptAt: null,
			lastError: null,
			failedAt: null,
			// Snapshot removes any Svelte state proxies so IDB structured clone always succeeds.
			payload: input.payload ? ($state.snapshot(input.payload) as Record<string, unknown>) : {}
		};
		await sendOutboxPut(record);
		await this.refresh();
		if (options.flush !== false && !online.offline) void this.flush();
	}

	/** Process waiting items in order (failed items are skipped). Safe to call often. */
	async flush(): Promise<void> {
		if (this.processing) return;
		if (online.offline) {
			await this.refresh();
			return;
		}
		this.processing = true;
		try {
			for (let guard = 0; guard < 500; guard += 1) {
				if (online.offline) break;
				await this.refresh();
				const next = this.items.find((item) => !item.failedAt && this.handlers.has(item.kind));
				if (!next) break;
				const handler = this.handlers.get(next.kind)!;
				let outcome: OutboxOutcome;
				this.activeId = next.id;
				try {
					outcome = await handler(next);
				} catch (err) {
					outcome = { status: 'retry', error: err instanceof Error ? err.message : String(err) };
				} finally {
					this.clearProgress(next.id);
					this.activeId = null;
				}
				if (outcome.status === 'done' || outcome.status === 'drop') {
					await sendOutboxDelete(next.id);
					continue;
				}
				const payload = outcome.payload ?? next.payload;
				if (outcome.status === 'failed') {
					await sendOutboxPut({
						...next,
						attempts: next.attempts + 1,
						lastAttemptAt: Date.now(),
						lastError: outcome.error,
						failedAt: Date.now(),
						payload
					});
					// Keep going: a failed item must not block the rest of the queue.
					continue;
				}
				await sendOutboxPut({
					...next,
					attempts: next.attempts + 1,
					lastAttemptAt: Date.now(),
					lastError: outcome.error ?? null,
					payload
				});
				break;
			}
		} finally {
			this.activeId = null;
			this.processing = false;
			await this.refresh();
		}
	}

	/**
	 * Cancel one waiting (or failed) item. Returns false when it is already being sent or no longer
	 * exists. The feature's optional cleanup hook runs after the record is removed.
	 */
	async cancel(id: string): Promise<boolean> {
		const item = this.items.find((entry) => entry.id === id);
		if (!item || this.activeId === id) return false;
		await sendOutboxDelete(id);
		this.clearProgress(id);
		await this.refresh();
		const cleanup = this.cancelHandlers.get(item.kind);
		if (cleanup) {
			try {
				await cleanup(item);
			} catch {
				// cancellation already succeeded locally; cleanup is best-effort
			}
		}
		return true;
	}

	start(): void {
		if (this.started || typeof window === 'undefined') return;
		this.started = true;
		const kick = () => void this.flush();
		window.addEventListener('am:reconnected', kick);
		window.addEventListener('am:resumed', kick);
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'visible') kick();
		});
		window.setInterval(kick, FLUSH_INTERVAL_MS);
		void this.refresh().then(kick);
	}
}

export const outbox = new OutboxManager();

/** Start the queue's automatic flush triggers once (called from the root layout on the client). */
export function startOutboxSync(): void {
	outbox.start();
}

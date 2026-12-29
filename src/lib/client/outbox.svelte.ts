// Durable outgoing queue ("outbox") for operations that must survive being offline and an app
// restart. Each feature registers a handler for its `kind`; the manager processes items oldest
// first, one at a time, and stops at the first retryable failure so per-feature ordering holds.
// Handlers return:
//   { status: 'done' }                      → remove the item;
//   { status: 'drop', error? }              → permanent failure: remove + let feature clean up;
//   { status: 'retry', error? }             → keep it and stop this pass (network still down etc.).
//
// It flushes on launch, on `am:reconnected` (connectivity restored), on `am:resumed` (after the
// session re-booted), when the tab becomes visible, and every 15 s while online.

import { online } from './online.svelte.ts';
import {
	sendOutboxAll,
	sendOutboxCount,
	sendOutboxDelete,
	sendOutboxPut,
	type OutboxRecord
} from './idb.ts';

export interface OutboxEnqueueInput {
	/** Globally unique id (Chat uses the local message id). */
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
	| { status: 'retry'; error?: string };

export type OutboxHandler = (item: OutboxRecord) => Promise<OutboxOutcome>;

const FLUSH_INTERVAL_MS = 15_000;

class OutboxManager {
	/** Number of queued items (reactive for badges/banners). */
	pendingCount = $state(0);

	private handlers = new Map<string, OutboxHandler>();
	private processing = false;
	private started = false;

	register(kind: string, handler: OutboxHandler): void {
		this.handlers.set(kind, handler);
	}

	hasHandler(kind: string): boolean {
		return this.handlers.has(kind);
	}

	async refreshCount(): Promise<void> {
		const count = await sendOutboxCount();
		if (count !== this.pendingCount) this.pendingCount = count;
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
			payload: input.payload ?? {}
		};
		await sendOutboxPut(record);
		await this.refreshCount();
		if (options.flush !== false && !online.offline) void this.flush();
	}

	/** Process queued items in order. Safe to call often — overlapping calls are ignored. */
	async flush(): Promise<void> {
		if (this.processing) return;
		if (online.offline) {
			await this.refreshCount();
			return;
		}
		this.processing = true;
		try {
			for (let guard = 0; guard < 500; guard += 1) {
				if (online.offline) break;
				const items = await sendOutboxAll();
				const next = items.find((item) => this.handlers.has(item.kind));
				if (!next) break;
				const handler = this.handlers.get(next.kind)!;
				let outcome: OutboxOutcome;
				try {
					outcome = await handler(next);
				} catch (err) {
					outcome = { status: 'retry', error: err instanceof Error ? err.message : String(err) };
				}
				if (outcome.status === 'done' || outcome.status === 'drop') {
					await sendOutboxDelete(next.id);
					continue;
				}
				await sendOutboxPut({
					...next,
					attempts: next.attempts + 1,
					lastAttemptAt: Date.now(),
					lastError: outcome.error ?? null
				});
				break;
			}
		} finally {
			this.processing = false;
			await this.refreshCount();
		}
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
		void this.refreshCount().then(kick);
	}
}

export const outbox = new OutboxManager();

/** Start the queue's automatic flush triggers once (called from the root layout on the client). */
export function startOutboxSync(): void {
	outbox.start();
}

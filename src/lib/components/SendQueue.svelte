<script lang="ts">
	// Send tab queue visualization: everything prepared and waiting in the durable outbox (Notify,
	// Picture, Draw, Voice), with its live status and a cancel action. Failed items stay visible
	// until dismissed so the reason is never lost.
	import { formatClock } from '#lib/client/format.ts';
	import { outbox } from '#lib/client/outbox.svelte.ts';
	import {
		describeSendQueueItem,
		type SendQueueKind
	} from '#lib/client/send-outbox.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import Icon from './Icon.svelte';

	type QueueStatus = 'sending' | 'queued' | 'retry' | 'failed';

	interface QueueEntry {
		id: string;
		kind: SendQueueKind;
		title: string;
		summary: string;
		detail: string;
		createdAt: number;
		status: QueueStatus;
		error: string | null;
	}

	const KIND_STYLE: Record<SendQueueKind, { icon: string; tile: string }> = {
		notify: { icon: 'bell', tile: 'bg-[var(--coral)]' },
		silent: { icon: 'bell', tile: 'bg-[var(--sky)]' },
		picture: { icon: 'image', tile: 'bg-[var(--sky)]' },
		drawing: { icon: 'pencil', tile: 'bg-[var(--mint)]' },
		voice: { icon: 'mic', tile: 'bg-[var(--butter)]' }
	};

	let cancelling = $state<string | null>(null);

	let entries = $derived.by(() => {
		const rows: QueueEntry[] = [];
		for (const item of outbox.items) {
			const display = describeSendQueueItem(item);
			if (!display) continue;
			const status: QueueStatus = item.failedAt
				? 'failed'
				: outbox.activeId === item.id
					? 'sending'
					: item.lastError
						? 'retry'
						: 'queued';
			rows.push({
				id: item.id,
				kind: display.kind,
				title: display.title,
				summary: display.summary,
				detail: display.detail,
				createdAt: item.createdAt,
				status,
				error: item.lastError
			});
		}
		return rows;
	});

	let waitingCount = $derived(entries.reduce((count, entry) => count + (entry.status === 'failed' ? 0 : 1), 0));
	let failedCount = $derived(entries.reduce((count, entry) => count + (entry.status === 'failed' ? 1 : 0), 0));
	let summaryText = $derived.by(() => {
		if (entries.length === 0) return 'Empty';
		if (failedCount === 0) return `${waitingCount} queued`;
		if (waitingCount === 0) return `${failedCount} failed`;
		return `${waitingCount} queued · ${failedCount} failed`;
	});

	function clockOf(ms: number): string {
		return formatClock(new Date(ms).toISOString());
	}

	function metaLine(entry: QueueEntry): string {
		return `${entry.detail ? `${entry.detail} · ` : ''}queued ${clockOf(entry.createdAt)}`;
	}

	function statusLabel(entry: QueueEntry): string {
		if (entry.status === 'sending') {
			const percent = outbox.progress[entry.id];
			return percent !== undefined ? `Uploading ${percent}%…` : 'Sending…';
		}
		if (entry.status === 'failed') return 'Failed';
		if (entry.status === 'retry') return 'Waiting to retry';
		return 'Queued';
	}

	function statusPill(status: QueueStatus): string {
		if (status === 'failed') return 'pill-coral';
		if (status === 'queued') return 'pill-soft';
		return 'pill-butter';
	}

	async function cancel(entry: QueueEntry): Promise<void> {
		if (cancelling !== null || entry.status === 'sending') return;
		cancelling = entry.id;
		try {
			const cancelled = await outbox.cancel(entry.id);
			if (!cancelled) {
				toasts.show("That one is already sending — it can't be cancelled now.", 'error');
			} else {
				toasts.show(entry.status === 'failed' ? 'Failed send dismissed' : 'Queued send cancelled');
			}
		} finally {
			cancelling = null;
		}
	}
</script>

<section
	id="send-queue"
	class="card-pop mt-4 p-4"
	aria-labelledby="send-queue-heading"
	data-send-queue
>
	<div class="flex items-start gap-3">
		<span
			class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
			aria-hidden="true"
		>
			<Icon name="clock" size={21} />
		</span>
		<div class="min-w-0 flex-1">
			<p class="eyebrow">waiting to send</p>
			<h2 id="send-queue-heading" class="mt-0.5 font-display text-[19px] leading-tight">Send queue</h2>
		</div>
		<span
			class="pill shrink-0 {failedCount > 0 && waitingCount === 0 ? 'pill-coral' : waitingCount > 0 ? 'pill-butter' : 'pill-soft'}"
			data-send-queue-summary
		>
			{summaryText}
		</span>
	</div>

	{#if entries.length === 0}
		<p class="mt-3 text-sm leading-relaxed text-[var(--ink-soft)]">
			Nothing queued. Sends you prepare while offline wait here and go out automatically when you're
			back online.
		</p>
	{:else}
		<ul class="mt-3 space-y-2" data-send-queue-list>
			{#each entries as entry (entry.id)}
				<li
					class="rounded-[16px] border-2 border-[var(--hairline)] bg-[var(--paper)] px-3 py-2.5"
					data-send-queue-item={entry.id}
					data-send-queue-status={entry.status}
				>
					<div class="flex items-start gap-2.5">
						<span
							class="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] border-2 border-[var(--pop-border)] {KIND_STYLE[
								entry.kind
							].tile} text-[var(--on-accent)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
							aria-hidden="true"
						>
							<Icon
								name={entry.kind === 'picture' && entry.title === 'Video'
									? 'video'
									: KIND_STYLE[entry.kind].icon}
								size={17}
							/>
						</span>
						<div class="min-w-0 flex-1">
							<div class="flex flex-wrap items-center gap-1.5">
								<p class="break-words font-display text-[15px] font-semibold leading-tight">{entry.title}</p>
								<span
									class="pill {statusPill(entry.status)} !px-2 !py-0.5 !text-[10px]"
									data-send-queue-progress={outbox.progress[entry.id] ?? ''}
								>
									{statusLabel(entry)}
								</span>
							</div>
							{#if entry.summary}
								<p class="mt-1 break-words text-sm leading-snug text-[var(--ink-soft)]">{entry.summary}</p>
							{/if}
							<p class="mt-1 text-[11px] leading-snug text-[var(--ink-soft)]">{metaLine(entry)}</p>
							{#if entry.status === 'failed' && entry.error}
								<p class="mt-1.5 break-words text-xs font-medium leading-snug text-[var(--cherry)]" role="alert">
									{entry.error}
								</p>
							{/if}
						</div>
						<button
							type="button"
							class="btn btn-sm btn-quiet !min-h-[36px] shrink-0 !px-2.5"
							disabled={cancelling !== null || entry.status === 'sending'}
							aria-label={entry.status === 'failed'
								? `Dismiss failed ${entry.title}`
								: `Cancel queued ${entry.title}`}
							data-cancel-send={entry.id}
							onclick={() => void cancel(entry)}
						>
							{#if cancelling === entry.id}
								<span
									class="inline-block h-3.5 w-3.5 animate-spin rounded-full border-[2px] border-current border-t-transparent"
									aria-hidden="true"
								></span>
							{:else}
								<Icon name="x" size={14} />
							{/if}
							{entry.status === 'failed' ? 'Dismiss' : 'Cancel'}
						</button>
					</div>
				</li>
			{/each}
		</ul>
		<p class="mt-2.5 text-xs leading-relaxed text-[var(--ink-soft)]">
			Queued sends leave in order as soon as you're online. Something already being sent can't be
			cancelled.
		</p>
	{/if}
</section>

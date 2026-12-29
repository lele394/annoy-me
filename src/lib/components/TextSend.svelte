<script lang="ts">
	import type { Message } from '#lib/shared/types.ts';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { isOfflineNow } from '#lib/client/offline.ts';
	import { online } from '#lib/client/online.svelte.ts';
	import {
		isQueueableSendError,
		queueSend,
		type SendQueuePayload
	} from '#lib/client/send-outbox.ts';
	import { noteSent } from '#lib/client/send-state.svelte.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { shortQueueSummary } from '#lib/shared/offline.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { newUuid } from '#lib/client/uuid.ts';
	import Icon from './Icon.svelte';
	import SendSuccess from './SendSuccess.svelte';
	import Switch from './Switch.svelte';

	interface Props {
		/** "notify" buzzes their phone; "silent" is the hidden Quiet note (no notification). */
		mode: 'notify' | 'silent';
	}

	let { mode }: Props = $props();

	let config = $derived(session.me?.config);
	let quiet = $derived(mode === 'silent');
	let maxLength = $derived(config?.maxTextLength ?? 2000);

	let text = $state('');
	let preview = $state(true);
	let stage = $state<'idle' | 'sending'>('idle');
	let error = $state<string | null>(null);
	let pendingClientId = $state<string | null>(null);
	let sentLabel = $state<string | null>(null);
	let sentQueued = $state(false);

	let offline = $derived(online.offline || session.offline || session.readOnly);
	let busy = $derived(stage !== 'idle');
	let trimmedText = $derived(text.trim());
	let valid = $derived(trimmedText.length >= 1 && trimmedText.length <= maxLength);
	let senderName = $derived(session.me?.user.displayName ?? 'You');
	let notificationPreviewLine = $derived(
		trimmedText
			? trimmedText.length > 90
				? trimmedText.slice(0, 89).trimEnd() + '…'
				: trimmedText
			: 'Sent you something 🙃'
	);

	function onInput(value: string): void {
		text = value;
		// Edited text is a new message: don't reuse the previous attempt's idempotency key.
		pendingClientId = null;
		error = null;
	}

	function buildQueuePayload(): SendQueuePayload {
		return {
			kind: mode,
			title: quiet ? 'Quiet note' : 'Notify',
			summary: shortQueueSummary(trimmedText, quiet ? 'Quiet note' : 'Notification'),
			detail: quiet ? 'Quiet note' : preview ? 'Shows text' : 'Hidden notification text',
			body: trimmedText,
			preview: quiet ? false : preview
		};
	}

	/** Prepare local text → queue it; used offline and when an online attempt loses connectivity. */
	async function queueAndFinish(clientId: string, payload: SendQueuePayload): Promise<void> {
		await queueSend(clientId, payload);
		stage = 'idle';
		pendingClientId = null;
		sentQueued = true;
		sentLabel = quiet ? 'Quiet note queued' : 'Notify queued';
		noteSent(sentLabel, true);
		toasts.show("Queued — sends when you're back online", 'success');
	}

	async function send(): Promise<void> {
		if (busy || !valid) return;
		error = null;
		if (!pendingClientId) pendingClientId = newUuid();
		const clientId = pendingClientId;
		const payload = buildQueuePayload();
		if (isOfflineNow()) {
			stage = 'sending';
			try {
				await queueAndFinish(clientId, payload);
			} catch {
				stage = 'idle';
				error = "Couldn't save that to the send queue. Try again.";
			}
			return;
		}
		stage = 'sending';
		try {
			await api.post<{ message: Message }>('/api/v1/messages', {
				clientId,
				kind: mode,
				body: trimmedText,
				preview: quiet ? false : preview
			});
			stage = 'idle';
			pendingClientId = null;
			sentQueued = false;
			const label = quiet ? 'Quiet note sent' : 'Notify sent';
			noteSent(label);
			toasts.show(quiet ? 'Sent quietly 🤫' : 'Sent — go annoy them 💥', 'success');
			sentLabel = label;
		} catch (err) {
			if (isQueueableSendError(err)) {
				try {
					await queueAndFinish(clientId, payload);
					return;
				} catch {
					stage = 'idle';
					error = "Couldn't save that to the send queue. Try again.";
					return;
				}
			}
			stage = 'idle';
			error = errorMessage(err, 'Could not send that. Try again.');
		}
	}

	function sendAnother(): void {
		sentLabel = null;
		sentQueued = false;
		text = '';
		preview = true;
		error = null;
		pendingClientId = null;
	}
</script>

{#if sentLabel}
	<SendSuccess label={sentLabel} queued={sentQueued} onanother={sendAnother} />
{:else}
	<form
		class="mt-4"
		onsubmit={(event) => {
			event.preventDefault();
			void send();
		}}
	>
		<label class="field-label" for="send-text-{mode}">{quiet ? 'Quiet note' : 'Notification'}</label>
		<textarea
			id="send-text-{mode}"
			class="input textarea !min-h-[168px]"
			placeholder={quiet ? 'a little nothing, just because…' : 'something that deserves a buzz…'}
			maxlength={maxLength}
			value={text}
			oninput={(event) => onInput(event.currentTarget.value)}
			disabled={busy}
		></textarea>
		<div class="mt-1.5 flex items-center justify-between gap-2 text-xs text-[var(--ink-soft)]">
			{#if quiet}
				<span>Arrives quietly — no notification.</span>
			{/if}
			<span class="ml-auto tabular-nums">{text.length}/{maxLength}</span>
		</div>

		{#if !quiet}
			<div
				class="mt-3 flex items-center justify-between gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3"
			>
				<div>
					<p class="font-display text-[15px] leading-tight">Show text in notification</p>
					<p class="text-xs text-[var(--ink-soft)]">Off = just "Sent you something".</p>
				</div>
				<Switch
					checked={preview}
					onchange={(next) => (preview = next)}
					label="Show text in notification"
					tone="coral"
					disabled={busy}
				/>
			</div>
			<div
				class="mt-3 rounded-[18px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] px-3.5 py-2.5"
				aria-live="polite"
			>
				<p class="eyebrow text-[10px]">On their lock screen</p>
				<p class="mt-0.5 truncate text-sm">
					<span class="font-display font-semibold">{preview ? senderName : 'Annoy Me'}</span>
					· {preview ? notificationPreviewLine : 'Sent you something 🙃'}
				</p>
			</div>
		{/if}

		{#if error}
			<p
				class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
				role="alert"
			>
				{error}
			</p>
		{/if}

		<button type="submit" class="btn btn-primary btn-lg btn-block mt-4" disabled={!valid || busy}>
			{#if busy}
				<span
					class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
					aria-hidden="true"
				></span>
			{:else}
				<Icon name="send" size={19} />
			{/if}
			{busy
				? offline
					? 'Queueing…'
					: 'Sending…'
				: offline
					? quiet
						? 'Queue quietly'
						: 'Queue notification'
					: quiet
						? 'Send quietly'
						: 'Send notification'}
		</button>
	</form>
{/if}

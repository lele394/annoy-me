<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { errorMessage } from '#lib/client/api.ts';
	import { CHAT_STATUS_EVENT } from '#lib/client/chat-outbox.ts';
	import { queueChatAnswer, type ChatAnswerSource } from '#lib/client/chat-answer.ts';
	import { spicy } from '#lib/client/spicy.svelte.ts';
	import type { ChatMessageStatus } from '#lib/shared/chat.ts';
	import { LIMITS } from '#lib/shared/constants.ts';
	import type { Message, Role, TripImage, TripSummary } from '#lib/shared/types.ts';
	import Icon from './Icon.svelte';

	interface Props {
		viewerRole: Role;
		/** Sent message card (Home / History timeline). */
		message?: Message;
		/** Trip photo/video card (timeline trip item, trip page or in-Chat card). */
		trip?: Pick<TripSummary, 'id' | 'title' | 'kind'>;
		image?: TripImage;
	}

	let { viewerRole, message, trip, image }: Props = $props();

	const MAX_TEXT = LIMITS.chatMaxTextLength;

	let open = $state(false);
	let text = $state('');
	let sending = $state(false);
	let error = $state<string | null>(null);
	let resultId = $state<string | null>(null);
	let resultStatus = $state<ChatMessageStatus | null>(null);
	let resultError = $state<string | null>(null);
	let textareaEl = $state<HTMLTextAreaElement | undefined>(undefined);
	let composerEl = $state<HTMLDivElement | undefined>(undefined);
	let focusedForOpen = false;
	let shownKey = $state<string | null>(null);
	let revealRaf = 0;
	let revealTimer: number | undefined;

	let isTrip = $derived(Boolean(trip && image));
	let sourceKey = $derived(
		isTrip && trip && image ? `trip:${trip.id}:${image.id}` : message ? `message:${message.seq}` : 'none'
	);
	let fieldId = $derived(`answer-chat-${sourceKey.replace(/[^a-zA-Z0-9_-]/g, '-')}`);
	let trimmed = $derived(text.trim());
	let canSend = $derived(trimmed.length > 0 && trimmed.length <= MAX_TEXT && !sending);
	let chatReady = $derived(spicy.chatReady);
	let chatChecking = $derived(spicy.chatKeyLoading || (spicy.keyLoading && !spicy.keyInfo));
	let chatLocked = $derived(!spicy.chatReady && !spicy.chatKeyLoading && spicy.hasKey);
	let chatNotSetUp = $derived(!spicy.chatReady && !spicy.chatKeyLoading && !spicy.hasKey);

	let originalLabel = $derived.by(() => {
		if (image) {
			return (image.media.mime ?? '').toLowerCase().startsWith('video/') ? 'trip video' : 'trip photo';
		}
		if (!message) return 'item';
		if (message.kind === 'silent') return 'quiet note';
		if (message.kind === 'notify') return 'note';
		if (message.kind === 'drawing') return 'drawing';
		if (message.kind === 'voice') return 'voice message';
		return (message.media?.mime ?? '').toLowerCase().startsWith('video/') ? 'video' : 'photo';
	});

	let resultTitle = $derived.by(() => {
		if (resultStatus === 'sent') return 'Sent in Chat';
		if (resultStatus === 'delivered') return 'Delivered in Chat';
		if (resultStatus === 'read') return 'Read in Chat';
		if (resultStatus === 'queued') return 'Queued in Chat';
		if (resultStatus === 'failed') return "Couldn't send in Chat";
		return 'Sending in Chat…';
	});

	let resultDetail = $derived.by(() => {
		if (resultStatus === 'queued') return `Sends when you're back online — already linked to this ${originalLabel}.`;
		if (resultStatus === 'sent' || resultStatus === 'delivered' || resultStatus === 'read') {
			return `Your answer is in Chat with this ${originalLabel} linked.`;
		}
		if (resultStatus === 'failed') return 'Open Chat to see it.';
		return 'Encrypting and sending it to Chat…';
	});

	// Switching cards inside the same sheet (rare deep-link case) starts a fresh answer state.
	$effect(() => {
		const key = sourceKey;
		if (shownKey === key) return;
		const hadKey = shownKey !== null;
		shownKey = key;
		if (!hadKey) return;
		open = false;
		text = '';
		sending = false;
		error = null;
		resultId = null;
		resultStatus = null;
		resultError = null;
	});

	/**
	 * The sheet is pinned to the visual viewport, so when the on-screen keyboard opens the panel
	 * shrinks and the composer can end up below its visible area. Scroll just enough to keep the
	 * whole composer (textarea + hint + Send) above the keyboard.
	 */
	function revealComposer(): void {
		const el = composerEl;
		if (!el || !open) return;
		const scroller = el.closest<HTMLElement>('.sheet-panel');
		if (!scroller) {
			el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
			return;
		}
		const scrollerRect = scroller.getBoundingClientRect();
		const top = scrollerRect.top + scroller.clientTop;
		const bottom = top + scroller.clientHeight;
		const safeTop = top + 8;
		const safeBottom = bottom - 8;
		const rect = el.getBoundingClientRect();
		const available = Math.max(1, safeBottom - safeTop);
		if (rect.height >= available) {
			// Taller than the remaining space (very small viewport): keep the input at the top.
			if (rect.top < safeTop || rect.bottom > safeBottom) scroller.scrollTop += rect.top - safeTop;
			return;
		}
		if (rect.bottom > safeBottom) {
			scroller.scrollTop += rect.bottom - safeBottom;
		} else if (rect.top < safeTop) {
			scroller.scrollTop -= safeTop - rect.top;
		}
	}

	/**
	 * Re-run the reveal over the next frames and after the keyboard animation settles. Keyboard
	 * resizes fire several visualViewport events while the sheet's own CSS variables catch up.
	 */
	function scheduleRevealComposer(): void {
		if (typeof window === 'undefined' || !open) return;
		if (revealRaf) cancelAnimationFrame(revealRaf);
		revealRaf = requestAnimationFrame(() => {
			revealRaf = requestAnimationFrame(() => {
				revealRaf = 0;
				revealComposer();
			});
			revealComposer();
		});
		if (revealTimer !== undefined) window.clearTimeout(revealTimer);
		revealTimer = window.setTimeout(() => {
			revealTimer = undefined;
			revealComposer();
		}, 400);
	}

	function onComposerViewportChange(): void {
		scheduleRevealComposer();
	}

	// Focus the textarea once the form is actually mounted (Chat key may still be loading).
	$effect(() => {
		if (!open || !chatReady || resultStatus !== null || !textareaEl) {
			focusedForOpen = false;
			return;
		}
		if (focusedForOpen) return;
		focusedForOpen = true;
		requestAnimationFrame(() => {
			textareaEl?.focus({ preventScroll: true });
			scheduleRevealComposer();
		});
	});

	function onChatStatus(event: Event): void {
		const detail = (event as CustomEvent<{ id?: string; status?: ChatMessageStatus; error?: string }>)
			.detail;
		if (!detail?.id || !resultId || detail.id !== resultId || !detail.status) return;
		resultStatus = detail.status;
		if (detail.status === 'failed') resultError = detail.error ?? null;
	}

	onMount(() => {
		// Chat key state is loaded lazily on the Chat page; load it here so the card knows whether
		// Chat is ready, locked or not set up yet before showing the composer.
		void spicy.loadMeta(false);
		window.addEventListener(CHAT_STATUS_EVENT, onChatStatus);
		// Keep the open composer above the on-screen keyboard as the visual viewport changes.
		window.addEventListener('resize', onComposerViewportChange);
		window.visualViewport?.addEventListener('resize', onComposerViewportChange);
		window.visualViewport?.addEventListener('scroll', onComposerViewportChange);
	});

	onDestroy(() => {
		if (typeof window === 'undefined') return;
		window.removeEventListener(CHAT_STATUS_EVENT, onChatStatus);
		window.removeEventListener('resize', onComposerViewportChange);
		window.visualViewport?.removeEventListener('resize', onComposerViewportChange);
		window.visualViewport?.removeEventListener('scroll', onComposerViewportChange);
		if (revealRaf) cancelAnimationFrame(revealRaf);
		revealRaf = 0;
		if (revealTimer !== undefined) window.clearTimeout(revealTimer);
		revealTimer = undefined;
	});

	function openComposer(): void {
		error = null;
		resultId = null;
		resultStatus = null;
		resultError = null;
		open = true;
		void spicy.loadMeta(false);
	}

	function closeComposer(): void {
		open = false;
		error = null;
	}

	function startAnother(): void {
		error = null;
		resultId = null;
		resultStatus = null;
		resultError = null;
		open = true;
	}

	function onComposerKeydown(event: KeyboardEvent): void {
		if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			void sendAnswer();
		}
	}

	async function sendAnswer(): Promise<void> {
		if (!canSend) return;
		sending = true;
		error = null;
		try {
			if (!spicy.chatReady) {
				await spicy.loadMeta(false);
				if (!spicy.chatReady) {
					error = spicy.hasKey
						? 'Chat is locked — unlock it in Chat first.'
						: 'Set up Chat first to answer here.';
					return;
				}
			}
			const source: ChatAnswerSource | null =
				trip && image
					? { source: 'trip', trip, image }
					: message
						? { source: 'message', message }
						: null;
			if (!source) throw new Error('This item is no longer available.');
			const answer = await queueChatAnswer({ source, text: trimmed, sender: viewerRole });
			resultId = answer.id;
			resultStatus = answer.status;
			resultError = null;
			open = false;
			text = '';
		} catch (err) {
			error = errorMessage(err, "Couldn't add that answer to Chat.");
		} finally {
			sending = false;
		}
	}
</script>

<div
	data-answer-chat
	data-answer-chat-seq={message?.seq}
	data-answer-chat-trip={trip?.id}
	data-answer-chat-image={image?.id}
>
	{#if resultStatus}
		<div
			class="rounded-[18px] border-2 border-[var(--pop-border)] bg-[var(--paper)] p-3 shadow-[2px_2px_0_0_var(--pop-shadow)]"
			data-answer-chat-status={resultStatus}
		>
			<div class="flex items-start gap-2.5" role="status" aria-live="polite">
				<span
					class="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] border-2 border-[var(--pop-border)] text-[var(--on-accent)] shadow-[1px_1px_0_0_var(--pop-shadow)] {resultStatus ===
					'failed'
						? 'bg-[var(--cherry-soft)] text-[var(--ink)]'
						: resultStatus === 'queued'
							? 'bg-[var(--butter)]'
							: resultStatus === 'sending'
								? 'bg-[var(--sky)]'
								: 'bg-[var(--mint)]'}"
					aria-hidden="true"
				>
					{#if resultStatus === 'sending'}
						<span
							class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
						></span>
					{:else if resultStatus === 'queued'}
						<Icon name="clock" size={18} />
					{:else if resultStatus === 'failed'}
						<Icon name="alert" size={18} />
					{:else}
						<Icon name="check" size={18} />
					{/if}
				</span>
				<div class="min-w-0 flex-1">
					<p class="font-display text-[15px] leading-tight">{resultTitle}</p>
					<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">{resultDetail}</p>
					{#if resultStatus === 'failed' && resultError}
						<p class="mt-1 text-xs font-medium text-[var(--cherry)]" role="alert">{resultError}</p>
					{/if}
				</div>
			</div>
			<div class="mt-2.5 flex flex-wrap items-center gap-2">
				<a href="/chat" class="btn btn-sm btn-sky" data-answer-chat-open>
					<Icon name="chat" size={16} /> Open Chat
				</a>
				<button type="button" class="btn btn-sm btn-quiet" onclick={startAnother}>
					Answer again
				</button>
			</div>
		</div>
	{:else if open}
		<div
			bind:this={composerEl}
			class="rounded-[18px] border-2 border-[var(--pop-border)] bg-[var(--paper)] p-3 shadow-[2px_2px_0_0_var(--pop-shadow)]"
			data-answer-chat-composer
		>
			{#if chatChecking && !chatReady}
				<p class="flex items-center gap-2 text-sm text-[var(--ink-soft)]" role="status">
					<span
						class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
						aria-hidden="true"
					></span>
					Checking Chat…
				</p>
			{:else if chatLocked}
				<div data-answer-chat-locked>
					<div class="flex items-start gap-2.5">
						<span
							class="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
							aria-hidden="true"
						>
							<Icon name="lock" size={17} />
						</span>
						<div class="min-w-0 flex-1">
							<p class="font-display text-[15px] leading-tight">Chat is locked</p>
							<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
								Unlock Chat first, then answer this {originalLabel}.
							</p>
						</div>
					</div>
					<div class="mt-2.5 flex flex-wrap items-center gap-2">
						<a href="/chat" class="btn btn-sm btn-primary">
							<Icon name="lock" size={15} /> Open Chat to unlock
						</a>
						<button type="button" class="btn btn-sm btn-quiet" onclick={closeComposer}>Cancel</button>
					</div>
				</div>
			{:else if chatNotSetUp}
				<div data-answer-chat-not-setup>
					<div class="flex items-start gap-2.5">
						<span
							class="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] border-2 border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
							aria-hidden="true"
						>
							<Icon name="chat" size={17} />
						</span>
						<div class="min-w-0 flex-1">
							<p class="font-display text-[15px] leading-tight">Chat isn't set up yet</p>
							<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
								Set up Chat once, then you can answer any sent item here.
							</p>
						</div>
					</div>
					<div class="mt-2.5 flex flex-wrap items-center gap-2">
						<a href="/chat" class="btn btn-sm btn-primary">
							<Icon name="chat" size={15} /> Open Chat
						</a>
						<button type="button" class="btn btn-sm btn-quiet" onclick={closeComposer}>Cancel</button>
					</div>
				</div>
			{:else}
				<form
					onsubmit={(event) => {
						event.preventDefault();
						void sendAnswer();
					}}
				>
					<div class="mb-1.5 flex items-center justify-between gap-2">
						<label class="field-label !mb-0" for={fieldId}>Answer in chat</label>
						<button
							type="button"
							class="icon-btn !h-8 !w-8 shrink-0"
							aria-label="Cancel answer"
							title="Cancel"
							disabled={sending}
							onclick={closeComposer}
						>
							<Icon name="x" size={15} />
						</button>
					</div>
					<textarea
						bind:this={textareaEl}
						id={fieldId}
						rows="2"
						class="input min-h-[84px] resize-y"
						maxlength={MAX_TEXT}
						placeholder="Write your answer…"
						value={text}
						oninput={(event) => {
							text = event.currentTarget.value;
							error = null;
						}}
						onkeydown={onComposerKeydown}
						disabled={sending}
						aria-describedby={`${fieldId}-hint`}
					></textarea>
					<div
						id={`${fieldId}-hint`}
						class="mt-1.5 flex flex-wrap items-center justify-between gap-2"
					>
						<p class="text-[11px] leading-snug text-[var(--ink-soft)]">
							Encrypted in Chat, linked to this {originalLabel}.
						</p>
						<div class="flex shrink-0 items-center gap-2">
							<span class="text-[11px] tabular-nums text-[var(--ink-soft)]">
								{text.length}/{MAX_TEXT}
							</span>
							<button type="submit" class="btn btn-sm btn-primary" disabled={!canSend}>
								{#if sending}
									<span
										class="inline-block h-3.5 w-3.5 animate-spin rounded-full border-[3px] border-current border-t-transparent"
										aria-hidden="true"
									></span>
								{:else}
									<Icon name="send" size={15} />
								{/if}
								Send
							</button>
						</div>
					</div>
					{#if error}
						<p
							class="mt-2 rounded-[12px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3 py-2 text-xs font-medium"
							role="alert"
						>
							{error}
						</p>
					{/if}
				</form>
			{/if}
		</div>
	{:else}
		<button
			type="button"
			class="btn btn-sky btn-block !min-h-[44px]"
			data-answer-chat-toggle
			onclick={openComposer}
		>
			<Icon name="chat" size={17} /> Answer in chat
		</button>
	{/if}
</div>

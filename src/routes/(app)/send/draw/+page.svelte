<script lang="ts">
	import { onMount } from 'svelte';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { formatBytes } from '#lib/client/format.ts';
	import { isOfflineNow } from '#lib/client/offline.ts';
	import { online } from '#lib/client/online.svelte.ts';
	import {
		isQueueableSendError,
		queueSend,
		type SendQueuePayload
	} from '#lib/client/send-outbox.ts';
	import { noteSent } from '#lib/client/send-state.svelte.ts';
	import { shortQueueSummary } from '#lib/shared/offline.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { newUuid } from '#lib/client/uuid.ts';
	import { DEFAULT_ACCENTS, resolveAccentColor } from '#lib/shared/accents.ts';
	import type { Message, Role } from '#lib/shared/types.ts';
	import DrawingCanvas from '#lib/components/DrawingCanvas.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import MediaTooBigDialog from '#lib/components/MediaTooBigDialog.svelte';
	import OfflineNotice from '#lib/components/OfflineNotice.svelte';
	import SendSuccess from '#lib/components/SendSuccess.svelte';
	import Switch from '#lib/components/Switch.svelte';
	import {
		TooBigController,
		isTooLargeApiError,
		serverUploadLimit,
		tooBigAskFromError
	} from '#lib/client/upload-guard.svelte.ts';
	import { multipartRequestBytes } from '#lib/shared/upload-limits.ts';

	interface CanvasApi {
		exportPng: (size?: number) => Promise<Blob | null>;
		clear: () => void;
	}

	let me = $derived(session.me);
	let config = $derived(me?.config);
	let myRole = $derived<Role>(me?.user.role ?? 'owner');
	let otherRole = $derived<Role>(myRole === 'owner' ? 'partner' : 'owner');
	let otherName = $derived(me?.partner && me.partner.claimed ? me.partner.displayName : 'your person');
	let otherColor = $derived(
		me?.partner?.accentColor ?? resolveAccentColor(otherRole, DEFAULT_ACCENTS[otherRole])
	);
	let maxCaptionLength = $derived(config?.maxCaptionLength ?? 500);

	let bg = $state<'light' | 'dark'>('light');
	let caption = $state('');
	let preview = $state(true);
	let drawHasInk = $state(false);
	let stage = $state<'idle' | 'uploading' | 'sending'>('idle');
	/** 0â€“100 while the drawing PNG is uploading (null otherwise). */
	let uploadPercent = $state<number | null>(null);
	/** "This media is too big" preflight dialog (server per-request body limit). */
	const tooBig = new TooBigController();
	let error = $state<string | null>(null);
	let pendingClientId = $state<string | null>(null);
	let uploadedMediaId = $state<string | null>(null);
	let sent = $state(false);
	let sentQueued = $state(false);
	let canvasRef = $state<CanvasApi | null>(null);

	let offline = $derived(online.uiOffline || session.uiOffline);
	let busy = $derived(stage !== 'idle');
	let trimmedCaption = $derived(caption.trim());
	let valid = $derived(drawHasInk && trimmedCaption.length <= maxCaptionLength);
	let sendLabel = $derived.by(() => {
		if (stage === 'uploading') {
			if (offline) return 'Queueingâ€¦';
			return uploadPercent !== null ? `Uploading ${uploadPercent}%â€¦` : 'Uploadingâ€¦';
		}
		if (stage === 'sending') return offline ? 'Queueingâ€¦' : 'Sendingâ€¦';
		return offline ? 'Queue drawing' : 'Send drawing';
	});

	function onDrawChange(hasInk: boolean): void {
		drawHasInk = hasInk;
		// The picture changed: don't reuse an older upload or request id.
		uploadedMediaId = null;
		pendingClientId = null;
		error = null;
	}

	function onCaptionInput(value: string): void {
		caption = value;
		// Edited caption is a new message: don't reuse the previous attempt's idempotency key.
		pendingClientId = null;
		error = null;
	}

	function drawingQueuePayload(
		imageBlob: Blob | null,
		mediaId: string | null
	): SendQueuePayload {
		return {
			kind: 'drawing',
			title: 'Drawing',
			summary: shortQueueSummary(trimmedCaption, 'Doodle'),
			detail: imageBlob ? `PNG Â· ${formatBytes(imageBlob.size)}` : 'Ready to send',
			body: trimmedCaption || undefined,
			preview,
			...(mediaId
				? { mediaId }
				: imageBlob
					? {
							file: imageBlob,
							fileName: 'drawing.png',
							fileType: 'image/png',
							sizeBytes: imageBlob.size
						}
					: {})
		};
	}

	async function queueAndFinish(clientId: string, imageBlob: Blob | null): Promise<void> {
		if (!uploadedMediaId && !imageBlob) throw new Error('missing drawing');
		await queueSend(clientId, drawingQueuePayload(imageBlob, uploadedMediaId));
		stage = 'idle';
		pendingClientId = null;
		uploadedMediaId = null;
		sentQueued = true;
		noteSent('Doodle queued', true);
		toasts.show("Queued â€” sends when you're back online", 'success');
		sent = true;
	}

	/** Preflight the drawing PNG against the server's per-request upload limit. */
	async function confirmUploadSize(blob: Blob, ignoreLimit: boolean): Promise<boolean> {
		if (ignoreLimit) return true;
		const limit = serverUploadLimit();
		const total = multipartRequestBytes(blob.size);
		if (limit === null || total <= limit) return true;
		const choice = await tooBig.ask({
			label: 'drawing',
			sizeBytes: total,
			limitBytes: limit,
			canCompress: false
		});
		return choice === 'ignore';
	}

	async function send(ignoreLimit = false): Promise<void> {
		if (busy || !valid) return;
		error = null;
		if (!pendingClientId) pendingClientId = newUuid();
		const clientId = pendingClientId;
		if (isOfflineNow()) {
			stage = 'uploading';
			try {
				const imageBlob = (await canvasRef?.exportPng()) ?? null;
				if (!imageBlob) {
					stage = 'idle';
					error = 'Draw something first.';
					return;
				}
				if (!(await confirmUploadSize(imageBlob, ignoreLimit))) {
					stage = 'idle';
					return;
				}
				await queueAndFinish(clientId, imageBlob);
			} catch {
				stage = 'idle';
				error = "Couldn't save that drawing to the queue. Try again.";
			}
			return;
		}
		let imageBlob: Blob | null = null;
		try {
			stage = 'uploading';
			if (!uploadedMediaId) {
				imageBlob = (await canvasRef?.exportPng()) ?? null;
				if (!imageBlob) {
					stage = 'idle';
					error = 'Draw something first.';
					return;
				}
				if (!(await confirmUploadSize(imageBlob, ignoreLimit))) {
					stage = 'idle';
					return;
				}
				const form = new FormData();
				form.append('file', new File([imageBlob], 'drawing.png', { type: 'image/png' }));
				uploadPercent = null;
				const uploaded = await api.upload<{ media: { id: string } }>('/api/v1/media', form, {
					onProgress: ({ percent }) => {
						uploadPercent = percent;
					}
				});
				uploadPercent = null;
				uploadedMediaId = uploaded.media.id;
			}
			stage = 'sending';
			const payload: Record<string, unknown> = {
				clientId,
				kind: 'drawing',
				mediaId: uploadedMediaId,
				preview
			};
			if (trimmedCaption) payload.body = trimmedCaption;
			await api.post<{ message: Message }>('/api/v1/messages', payload);
			stage = 'idle';
			pendingClientId = null;
			uploadedMediaId = null;
			sentQueued = false;
			noteSent('Doodle sent');
			toasts.show('Doodle sent âœï¸', 'success');
			sent = true;
		} catch (err) {
			if (isTooLargeApiError(err)) {
				stage = 'idle';
				uploadPercent = null;
				error = null;
				const choice = await tooBig.ask(
					tooBigAskFromError(
						err,
						'drawing',
						multipartRequestBytes(imageBlob?.size ?? 0),
						false
					)
				);
				if (choice === 'ignore') void send(true);
				return;
			}
			if (isQueueableSendError(err)) {
				try {
					await queueAndFinish(clientId, imageBlob);
					return;
				} catch {
					stage = 'idle';
					error = "Couldn't save that drawing to the queue. Try again.";
					return;
				}
			}
			stage = 'idle';
			error = errorMessage(err, 'Could not send that. Try again.');
		}
	}

	function sendAnother(): void {
		sent = false;
		sentQueued = false;
		caption = '';
		preview = true;
		error = null;
		pendingClientId = null;
		uploadedMediaId = null;
		uploadPercent = null;
		drawHasInk = false;
		canvasRef?.clear();
	}

	// ---- mobile keyboard / visible viewport ------------------------------------------------
	// Same idea as Chat: the studio is a fixed shell pinned to the visual viewport. When the
	// on-screen keyboard opens while typing a caption, iOS/Android shrink only the visual viewport,
	// so track its height/offsetTop: the shell shrinks, the dock hides and the caption + Send stay
	// just above the keyboard. Height-loss only (never pan offset), with hysteresis + focus guard.
	let viewportRaf = 0;

	function editableFocused(): boolean {
		const el = document.activeElement;
		return (
			el instanceof HTMLElement &&
			(el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable)
		);
	}

	function syncDrawViewport(): void {
		if (typeof window === 'undefined') return;
		const root = document.documentElement;
		const vv = window.visualViewport;
		const layoutH = window.innerHeight || document.documentElement.clientHeight;
		const visibleH = vv ? vv.height : layoutH;
		const offsetTop = vv ? vv.offsetTop : 0;
		const heightLoss = Math.max(0, layoutH - visibleH);
		const wasOpen = root.classList.contains('draw-keyboard-open');
		const open = wasOpen ? heightLoss > 80 : heightLoss > 120 && editableFocused();
		if (open) {
			const height = `${Math.max(1, Math.round(visibleH))}px`;
			const top = `${Math.max(0, Math.round(offsetTop))}px`;
			if (root.style.getPropertyValue('--draw-vv-height') !== height) {
				root.style.setProperty('--draw-vv-height', height);
			}
			if (root.style.getPropertyValue('--draw-vv-top') !== top) {
				root.style.setProperty('--draw-vv-top', top);
			}
		}
		if (open === wasOpen) return;
		if (open) {
			root.classList.add('draw-keyboard-open');
		} else {
			root.classList.remove('draw-keyboard-open');
			root.style.removeProperty('--draw-vv-height');
			root.style.removeProperty('--draw-vv-top');
		}
	}

	function onViewportChange(): void {
		if (viewportRaf) return;
		viewportRaf = requestAnimationFrame(() => {
			viewportRaf = 0;
			syncDrawViewport();
		});
	}

	onMount(() => {
		window.addEventListener('resize', onViewportChange);
		window.addEventListener('focusin', onViewportChange);
		window.addEventListener('focusout', onViewportChange);
		window.visualViewport?.addEventListener('resize', onViewportChange);
		window.visualViewport?.addEventListener('scroll', onViewportChange);
		syncDrawViewport();
		return () => {
			if (viewportRaf) cancelAnimationFrame(viewportRaf);
			viewportRaf = 0;
			window.removeEventListener('resize', onViewportChange);
			window.removeEventListener('focusin', onViewportChange);
			window.removeEventListener('focusout', onViewportChange);
			window.visualViewport?.removeEventListener('resize', onViewportChange);
			window.visualViewport?.removeEventListener('scroll', onViewportChange);
			const root = document.documentElement;
			root.classList.remove('draw-keyboard-open');
			root.style.removeProperty('--draw-vv-height');
			root.style.removeProperty('--draw-vv-top');
		};
	});
</script>

<svelte:head>
	<title>Draw Â· Annoy Me</title>
</svelte:head>

<!--
	The Draw studio: a fixed, full-height page (not a scrolling popup). The square canvas fills the
	space between the header and the thumb-sized tool tray; the caption + Send row sits right under
	it. Section swipes are disabled on this page so a fast horizontal stroke never leaves the page.
-->
<main class="draw-page" data-no-section-swipe>
	<header class="flex shrink-0 items-center gap-2">
		<a
			href="/send"
			class="icon-btn card-pop-sm !h-11 !w-11 shrink-0"
			aria-label="Back to Send"
			title="Back to Send"
		>
			<Icon name="chevron-left" size={18} />
		</a>
		<div class="min-w-0 flex-1">
			<h1 class="truncate font-display text-[21px] leading-tight">Draw</h1>
			<p class="truncate text-[11px] leading-tight text-[var(--ink-soft)]">
				for <span class="font-semibold" style="color: {otherColor};">{otherName}</span>
			</p>
		</div>
		<div
			class="flex shrink-0 items-center gap-0.5 rounded-full border-2 border-[var(--hairline)] bg-[var(--sunken)] p-1"
			role="group"
			aria-label="Canvas background"
		>
			<button
				type="button"
				class="min-h-10 rounded-full border-2 px-3 font-display text-[12px] font-semibold leading-none transition-colors disabled:opacity-50 {bg ===
				'light'
					? 'border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
					: 'border-transparent text-[var(--ink-soft)]'}"
				aria-pressed={bg === 'light'}
				disabled={busy || sent || Boolean(config && !config.drawingEnabled)}
				onclick={() => (bg = 'light')}
			>
				Paper
			</button>
			<button
				type="button"
				class="min-h-10 rounded-full border-2 px-3 font-display text-[12px] font-semibold leading-none transition-colors disabled:opacity-50 {bg ===
				'dark'
					? 'border-[var(--pop-border)] bg-[var(--ink)] text-[var(--paper)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
					: 'border-transparent text-[var(--ink-soft)]'}"
				aria-pressed={bg === 'dark'}
				disabled={busy || sent || Boolean(config && !config.drawingEnabled)}
				onclick={() => (bg = 'dark')}
			>
				Night
			</button>
		</div>
	</header>

	{#if sent}
		<div class="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto py-2">
			<SendSuccess
				label={sentQueued ? 'Doodle queued' : 'Doodle sent'}
				queued={sentQueued}
				onanother={sendAnother}
			/>
		</div>
	{:else if config && !config.drawingEnabled}
		<div class="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto py-2">
			<div class="card-pop p-5 text-center">
				<p class="font-display text-[19px] leading-tight">Drawing is turned off</p>
				<p class="mt-1 text-sm leading-relaxed text-[var(--ink-soft)]">
					Doodles are disabled in this app's settings. Try another way to send something.
				</p>
				<a href="/send" class="btn btn-primary btn-block mt-4">Back to Send</a>
			</div>
		</div>
	{:else}
		<div class="shrink-0 pb-2">
			<OfflineNotice />
		</div>
		<DrawingCanvas bind:this={canvasRef} bind:bg onchange={onDrawChange} disabled={busy} />

		{#if error}
			<p
				class="shrink-0 rounded-[14px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3 py-2 text-[13px] font-medium leading-snug"
				role="alert"
			>
				{error}
			</p>
		{/if}

		<form
			class="flex shrink-0 items-center gap-2"
			onsubmit={(event) => {
				event.preventDefault();
				void send();
			}}
		>
			<label class="sr-only" for="draw-caption">Caption (optional)</label>
			<input
				id="draw-caption"
				class="input !min-h-[46px] min-w-0 flex-1 !rounded-[16px] !px-3 !py-2 !text-[15px]"
				type="text"
				placeholder="Add a caption (optional)â€¦"
				maxlength={maxCaptionLength}
				value={caption}
				autocomplete="off"
				enterkeyhint="send"
				disabled={busy}
				oninput={(event) => onCaptionInput(event.currentTarget.value)}
			/>
			<button
				type="submit"
				class="btn btn-primary !min-h-[46px] shrink-0 !rounded-[16px] !px-3.5"
				disabled={!valid || busy}
				aria-label={busy ? sendLabel : offline ? 'Queue drawing' : 'Send drawing'}
			>
				{#if busy}
					<span
						class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
						aria-hidden="true"
					></span>
				{:else}
					<Icon name="send" size={18} />
				{/if}
				<span>{busy ? sendLabel : offline ? 'Queue' : 'Send'}</span>
			</button>
		</form>

		{#if trimmedCaption.length > 0}
			<!-- Only matters when there's a caption (no caption already falls back to "âœï¸ Sent you a drawing"). -->
			<div
				class="draw-preview-row flex shrink-0 items-center justify-between gap-3 rounded-[16px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3 py-1.5"
			>
				<p class="min-w-0 font-display text-[13px] leading-tight">Show caption in notification</p>
				<Switch
					checked={preview}
					onchange={(next) => (preview = next)}
					label="Show caption in notification"
					tone="sky"
					disabled={busy}
				/>
			</div>
		{/if}
	{/if}
	<MediaTooBigDialog controller={tooBig} oncompress={() => {}} />
</main>

<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { Message } from '#lib/shared/types.ts';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { formatBytes, formatDurationMs } from '#lib/client/format.ts';
	import { isOfflineNow } from '#lib/client/offline.ts';
	import { online } from '#lib/client/online.svelte.ts';
	import {
		isQueueableSendError,
		queueSend,
		type SendQueuePayload
	} from '#lib/client/send-outbox.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { LIMITS } from '#lib/shared/constants.ts';
	import { noteSent } from '#lib/client/send-state.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { newUuid } from '#lib/client/uuid.ts';
	import Icon from './Icon.svelte';
	import MediaTooBigDialog from './MediaTooBigDialog.svelte';
	import SendSuccess from './SendSuccess.svelte';
	import UploadProgressBar from './UploadProgressBar.svelte';
	import {
		TooBigController,
		isTooLargeApiError,
		serverUploadLimit,
		tooBigAskFromError
	} from '#lib/client/upload-guard.svelte.ts';
	import { multipartRequestBytes } from '#lib/shared/upload-limits.ts';

	let stage = $state<'idle' | 'uploading' | 'sending'>('idle');
	/** 0–100 while the voice recording is uploading (null otherwise). */
	let uploadPercent = $state<number | null>(null);
	/** "This media is too big" preflight dialog (server per-request body limit). */
	const tooBig = new TooBigController();
	let error = $state<string | null>(null);
	let pendingClientId = $state<string | null>(null);
	let uploadedMediaId = $state<string | null>(null);
	let sentLabel = $state<string | null>(null);
	let sentQueued = $state(false);

	// ---- voice message (record with the microphone; upload as audio media)
	const VOICE_MIME_CANDIDATES = [
		'audio/mp4',
		'audio/webm;codecs=opus',
		'audio/webm',
		'audio/ogg;codecs=opus'
	];
	let recording = $state(false);
	let voiceStarting = $state(false);
	let voiceBlob = $state<Blob | null>(null);
	let voicePreviewUrl = $state<string | null>(null);
	let voiceDurationMs = $state(0);
	let voiceElapsedMs = $state(0);
	let voiceError = $state<string | null>(null);
	let mediaRecorder: MediaRecorder | null = null;
	let recordStream: MediaStream | null = null;
	let recordTimer: number | undefined;
	let recordStartedAt = 0;
	let recordToken = 0;
	let alive = true;

	let offline = $derived(online.uiOffline || session.uiOffline);
	let busy = $derived(stage !== 'idle');
	let voiceBusy = $derived(recording || voiceStarting);
	let valid = $derived(
		voiceBlob !== null &&
			!voiceBusy &&
			voiceBlob.size > 0 &&
			voiceBlob.size <= LIMITS.maxVoiceBytes &&
			voiceDurationMs > 0 &&
			voiceDurationMs <= LIMITS.maxVoiceDurationMs
	);
	let sendLabel = $derived.by(() => {
		if (stage === 'uploading') {
			if (offline) return 'Queueing…';
			return uploadPercent !== null ? `Uploading ${uploadPercent}%…` : 'Uploading…';
		}
		if (stage === 'sending') return offline ? 'Queueing…' : 'Sending…';
		return offline ? 'Queue voice message' : 'Send voice message';
	});

	function pickVoiceMime(): string | undefined {
		if (typeof MediaRecorder === 'undefined') return undefined;
		return VOICE_MIME_CANDIDATES.find((mime) => MediaRecorder.isTypeSupported(mime));
	}

	function stopRecordTracks(): void {
		if (recordTimer !== undefined) {
			clearInterval(recordTimer);
			recordTimer = undefined;
		}
		if (recordStream) {
			for (const track of recordStream.getTracks()) track.stop();
			recordStream = null;
		}
	}

	function clearRecordedVoice(): void {
		if (voicePreviewUrl) {
			URL.revokeObjectURL(voicePreviewUrl);
			voicePreviewUrl = null;
		}
		voiceBlob = null;
		voiceDurationMs = 0;
		voiceElapsedMs = 0;
	}

	/** Stop an in-progress recording without keeping it (discard / leaving the page). */
	function cancelActiveRecording(): void {
		recordToken += 1;
		const recorder = mediaRecorder;
		mediaRecorder = null;
		recording = false;
		voiceStarting = false;
		if (recorder && recorder.state !== 'inactive') {
			try {
				recorder.stop();
			} catch {
				// already stopped
			}
		}
		stopRecordTracks();
		voiceElapsedMs = 0;
	}

	function discardVoice(): void {
		cancelActiveRecording();
		clearRecordedVoice();
		voiceError = null;
		error = null;
		uploadedMediaId = null;
		pendingClientId = null;
	}

	async function startRecording(): Promise<void> {
		if (recording || voiceStarting || busy || !alive) return;
		voiceError = null;
		error = null;
		if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
			voiceError = "Recording isn't supported in this browser.";
			return;
		}
		const token = ++recordToken;
		voiceStarting = true;
		let stream: MediaStream;
		try {
			stream = await navigator.mediaDevices.getUserMedia({ audio: true });
		} catch (err) {
			if (token === recordToken) {
				voiceStarting = false;
				const name = err instanceof DOMException ? err.name : '';
				voiceError =
					name === 'NotAllowedError' || name === 'SecurityError'
						? 'Microphone permission is needed to record.'
						: name === 'NotFoundError'
							? 'No microphone found.'
							: "Couldn't start recording.";
			}
			return;
		}
		if (token !== recordToken || !alive) {
			for (const track of stream.getTracks()) track.stop();
			return;
		}
		recordStream = stream;
		const chunks: Blob[] = [];
		const mime = pickVoiceMime();
		let recorder: MediaRecorder;
		try {
			recorder = mime
				? new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 64_000 })
				: new MediaRecorder(stream);
		} catch {
			stopRecordTracks();
			voiceStarting = false;
			voiceError = "Couldn't start recording.";
			return;
		}
		mediaRecorder = recorder;
		recorder.ondataavailable = (event) => {
			if (event.data && event.data.size > 0) chunks.push(event.data);
		};
		recorder.onerror = () => {
			if (mediaRecorder === recorder) voiceError = 'Recording stopped unexpectedly.';
		};
		recorder.onstop = () => {
			for (const track of stream.getTracks()) track.stop();
			if (mediaRecorder !== recorder) return; // cancelled or replaced
			mediaRecorder = null;
			recording = false;
			voiceStarting = false;
			if (recordTimer !== undefined) {
				clearInterval(recordTimer);
				recordTimer = undefined;
			}
			if (recordStream === stream) recordStream = null;
			const elapsed = Math.min(
				LIMITS.maxVoiceDurationMs,
				Math.max(0, Math.round(performance.now() - recordStartedAt))
			);
			const blob = new Blob(chunks, { type: recorder.mimeType || mime || 'audio/webm' });
			if (blob.size === 0) {
				voiceError = "Didn't catch any audio — try again.";
				voiceElapsedMs = 0;
				return;
			}
			clearRecordedVoice();
			voiceBlob = blob;
			voiceDurationMs = Math.max(1, elapsed);
			voiceElapsedMs = voiceDurationMs;
			voicePreviewUrl = URL.createObjectURL(blob);
			// A new take is a new upload.
			uploadedMediaId = null;
			pendingClientId = null;
			error = null;
		};
		// A fresh take replaces the previous one once the recorder actually starts.
		clearRecordedVoice();
		recordStartedAt = performance.now();
		voiceElapsedMs = 0;
		try {
			recorder.start();
		} catch {
			mediaRecorder = null;
			stopRecordTracks();
			voiceStarting = false;
			voiceError = "Couldn't start recording.";
			return;
		}
		recording = true;
		voiceStarting = false;
		recordTimer = window.setInterval(() => {
			voiceElapsedMs = Math.min(LIMITS.maxVoiceDurationMs, performance.now() - recordStartedAt);
			if (voiceElapsedMs >= LIMITS.maxVoiceDurationMs) stopRecording();
		}, 100);
	}

	function stopRecording(): void {
		if (!recording || !mediaRecorder) return;
		voiceElapsedMs = Math.min(LIMITS.maxVoiceDurationMs, performance.now() - recordStartedAt);
		try {
			mediaRecorder.stop();
		} catch {
			// already stopped
		}
	}

	onDestroy(() => {
		alive = false;
		cancelActiveRecording();
		clearRecordedVoice();
	});

	function voiceQueuePayload(
		blob: Blob,
		durationMs: number,
		mediaId: string | null
	): SendQueuePayload {
		const mime = blob.type || 'audio/webm';
		const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
		const duration = Math.max(1, Math.round(durationMs));
		return {
			kind: 'voice',
			title: 'Voice message',
			summary: `Voice note · ${formatDurationMs(duration)}`,
			detail: formatBytes(blob.size),
			durationMs: duration,
			...(mediaId
				? { mediaId }
				: {
						file: new Blob([blob], { type: mime }),
						fileName: `voice.${ext}`,
						fileType: mime,
						sizeBytes: blob.size
					})
		};
	}

	/** Prepare the recorded clip → queue it; used offline and when an online attempt loses connectivity. */
	async function queueAndFinish(clientId: string, blob: Blob, durationMs: number): Promise<void> {
		await queueSend(clientId, voiceQueuePayload(blob, durationMs, uploadedMediaId));
		stage = 'idle';
		pendingClientId = null;
		uploadedMediaId = null;
		voiceError = null;
		clearRecordedVoice();
		sentQueued = true;
		sentLabel = 'Voice queued';
		noteSent('Voice queued', true);
		toasts.show("Queued — sends when you're back online", 'success');
	}

	/** Preflight the recorded audio against the server's per-request upload limit. */
	async function confirmUploadSize(blob: Blob, ignoreLimit: boolean): Promise<boolean> {
		if (ignoreLimit) return true;
		const limit = serverUploadLimit();
		const total = multipartRequestBytes(blob.size);
		if (limit === null || total <= limit) return true;
		const choice = await tooBig.ask({
			label: 'voice message',
			sizeBytes: total,
			limitBytes: limit,
			canCompress: false
		});
		return choice === 'ignore';
	}

	async function send(ignoreLimit = false): Promise<void> {
		if (busy || !valid || voiceBusy) return;
		error = null;
		const blob = voiceBlob;
		if (!blob) {
			error = 'Record something first.';
			return;
		}
		const durationMs = Math.max(1, Math.round(voiceDurationMs));
		if (!pendingClientId) pendingClientId = newUuid();
		const clientId = pendingClientId;
		if (isOfflineNow()) {
			stage = 'uploading';
			try {
				if (!(await confirmUploadSize(blob, ignoreLimit))) {
					stage = 'idle';
					return;
				}
				await queueAndFinish(clientId, blob, durationMs);
			} catch {
				stage = 'idle';
				error = "Couldn't save that voice message to the queue. Try again.";
			}
			return;
		}
		try {
			stage = 'uploading';
			if (!uploadedMediaId) {
				if (!(await confirmUploadSize(blob, ignoreLimit))) {
					stage = 'idle';
					return;
				}
				const form = new FormData();
				form.append('kind', 'voice');
				form.append('durationMs', String(durationMs));
				const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
				form.append('file', new File([blob], `voice.${ext}`, { type: blob.type || 'audio/webm' }));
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
			await api.post<{ message: Message }>('/api/v1/messages', {
				clientId,
				kind: 'voice',
				mediaId: uploadedMediaId
			});
			stage = 'idle';
			pendingClientId = null;
			uploadedMediaId = null;
			voiceError = null;
			clearRecordedVoice();
			sentQueued = false;
			noteSent('Voice sent');
			toasts.show('Voice message sent 🎤', 'success');
			sentLabel = 'Voice sent';
		} catch (err) {
			if (isTooLargeApiError(err)) {
				stage = 'idle';
				uploadPercent = null;
				error = null;
				const choice = await tooBig.ask(
					tooBigAskFromError(err, 'voice message', multipartRequestBytes(blob.size), false)
				);
				if (choice === 'ignore') void send(true);
				return;
			}
			if (isQueueableSendError(err)) {
				try {
					await queueAndFinish(clientId, blob, durationMs);
					return;
				} catch {
					stage = 'idle';
					error = "Couldn't save that voice message to the queue. Try again.";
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
		error = null;
		voiceError = null;
		pendingClientId = null;
		uploadedMediaId = null;
		uploadPercent = null;
	}
</script>

{#if sentLabel}
	<SendSuccess label={sentLabel} queued={sentQueued} onanother={sendAnother} />
{:else}
	<div class="card-pop mt-4 flex flex-col items-center gap-3 p-5 text-center">
		<span
			class="flex h-20 w-20 items-center justify-center rounded-full border-2 border-[var(--pop-border)] text-[var(--on-accent)] shadow-[3px_3px_0_0_var(--pop-shadow)] {recording
				? 'animate-pulse bg-[var(--coral)]'
				: 'bg-[var(--butter)]'}"
			aria-hidden="true"
		>
			<Icon name="mic" size={32} />
		</span>

		{#if recording}
			<p class="font-display text-[26px] leading-none tabular-nums" role="timer">
				{formatDurationMs(voiceElapsedMs)}
				<span class="text-sm text-[var(--ink-soft)]">/ {formatDurationMs(LIMITS.maxVoiceDurationMs)}</span>
			</p>
			<p class="text-xs text-[var(--ink-soft)]">Recording… tap stop when you're done.</p>
			<button type="button" class="btn btn-coral btn-lg w-full" onclick={stopRecording}>
				<Icon name="stop" size={18} /> Stop recording
			</button>
		{:else if voiceBlob && voicePreviewUrl}
			<p class="font-display text-[20px] leading-tight">Voice message ready</p>
			<!-- svelte-ignore a11y_media_has_caption -->
			<audio controls src={voicePreviewUrl} class="w-full" aria-label="Voice message preview"></audio>
			<div class="grid w-full grid-cols-2 gap-2">
				<button
					type="button"
					class="btn"
					disabled={voiceStarting || busy}
					onclick={() => void startRecording()}
				>
					<Icon name="mic" size={17} /> {voiceStarting ? 'Starting…' : 'Re-record'}
				</button>
				<button type="button" class="btn btn-quiet" disabled={voiceStarting || busy} onclick={discardVoice}>
					<Icon name="trash" size={17} /> Discard
				</button>
			</div>
		{:else}
			<p class="font-display text-[20px] leading-tight">Record a voice message</p>
			<p class="text-xs leading-relaxed text-[var(--ink-soft)]">
				Up to {formatDurationMs(LIMITS.maxVoiceDurationMs)}. Tap record, say your thing, then send it over.
			</p>
			<button
				type="button"
				class="btn btn-primary btn-lg w-full"
				disabled={voiceStarting || busy}
				onclick={() => void startRecording()}
			>
				<Icon name="mic" size={18} /> {voiceStarting ? 'Starting…' : 'Record'}
			</button>
		{/if}

		{#if voiceError}
			<p class="text-sm font-medium text-[var(--cherry)]" role="alert">{voiceError}</p>
		{/if}
	</div>

	{#if error}
		<p
			class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
			role="alert"
		>
			{error}
		</p>
	{/if}

	{#if stage === 'uploading' && uploadPercent !== null && !offline}
		<UploadProgressBar
			percent={uploadPercent}
			label="Uploading voice message"
			tone="bg-[var(--butter)]"
			testid="voice-upload"
			class="mt-4"
		/>
	{/if}
	<button
		type="button"
		class="btn btn-primary btn-lg btn-block mt-4"
		disabled={!valid || busy || voiceBusy}
		onclick={() => void send()}
	>
		{#if busy}
			<span
				class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
				aria-hidden="true"
			></span>
		{:else}
			<Icon name="send" size={19} />
		{/if}
		{sendLabel}
	</button>
{/if}

<MediaTooBigDialog controller={tooBig} oncompress={() => {}} />

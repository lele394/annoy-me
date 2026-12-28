<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { MeConfig, Message, PhotoLocation } from '#lib/shared/types.ts';
	import { api, ApiError, errorMessage } from '#lib/client/api.ts';
	import {
		duplicateHeadline,
		duplicateUploaderNames,
		duplicateUploaderSentence,
		parseDuplicateDetails
	} from '#lib/shared/duplicates.ts';
	import { LIMITS, SILENT_NOTES_ENABLED } from '#lib/shared/constants.ts';
	import { formatCoords, formatDateTime, formatDurationMs } from '#lib/client/format.ts';
	import { createVideoPoster, currentDeviceLocation, isVideoFile, prepareImage } from '#lib/client/images.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { newUuid } from '#lib/client/uuid.ts';
	import DrawingCanvas from './DrawingCanvas.svelte';
	import Icon from './Icon.svelte';
	import Pip from './Pip.svelte';
	import Sheet from './Sheet.svelte';
	import Switch from './Switch.svelte';

	type Tab = 'silent' | 'notify' | 'picture' | 'drawing' | 'voice';

	interface CanvasApi {
		exportPng: (size?: number) => Promise<Blob | null>;
		clear: () => void;
	}

	interface Props {
		open: boolean;
		onclose: () => void;
		onsent: (message: Message) => void;
		config: MeConfig;
		initialTab?: Tab;
	}

	let { open, onclose, onsent, config, initialTab = 'notify' }: Props = $props();

	let wasOpen = false;
	$effect(() => {
		if (open && !wasOpen) {
			wasOpen = true;
			tab = initialTab;
			error = null;
		} else if (!open && wasOpen) {
			wasOpen = false;
		}
	});

	const TABS: Array<{ id: Tab; label: string; icon: string; bg: string }> = [
		{ id: 'notify', label: 'Notify', icon: 'bell', bg: 'var(--coral)' },
		{ id: 'picture', label: 'Picture', icon: 'image', bg: 'var(--sky)' },
		{ id: 'drawing', label: 'Draw', icon: 'pencil', bg: 'var(--mint)' },
		{ id: 'voice', label: 'Voice', icon: 'mic', bg: 'var(--butter)' },
		...(SILENT_NOTES_ENABLED
			? [{ id: 'silent' as const, label: 'Quiet', icon: 'send', bg: 'var(--butter)' }]
			: [])
	];

	let tab = $state<Tab>('notify');
	let silentText = $state('');
	let notifyText = $state('');
	let notifyPreview = $state(true);

	let caption = $state('');
	let picturePreview = $state(true);
	let previewUrl = $state<string | null>(null);
	let selectedFile = $state<File | null>(null);
	/** True when the chosen Picture-tab file is a video (original bytes + poster instead of JPEG + EXIF). */
	let selectedIsVideo = $state(false);
	/** JPEG prepared for upload (photos only; null for videos). */
	let preparedBlob = $state<Blob | null>(null);
	/** Poster frame captured from the chosen video in the browser (videos only; null for photos). */
	let videoPoster = $state<Blob | null>(null);
	let preparing = $state(false);
	/** GPS coordinates found in the chosen picture's EXIF tags on this phone (null = none). */
	let exifGps = $state<{ lat: number; lon: number } | null>(null);
	/** Capture date-time read from the picture's EXIF tags on this phone (ms; null = none). */
	let exifTakenAt = $state<number | null>(null);
	/** Picture location toggle: on = keep/attach location, off = strip all location data (photos only). */
	let keepLocation = $state(true);

	let stage = $state<'idle' | 'preparing' | 'locating' | 'uploading' | 'sending'>('idle');
	let error = $state<string | null>(null);
	let pendingClientId = $state<string | null>(null);
	let uploadedMediaId = $state<string | null>(null);
	/** Popup shown when the chosen picture was already uploaded (by either person). */
	let duplicate = $state<{ headline: string; sentence: string } | null>(null);

	let fileInput = $state<HTMLInputElement | undefined>(undefined);
	let cameraInput = $state<HTMLInputElement | undefined>(undefined);
	let recordInput = $state<HTMLInputElement | undefined>(undefined);
	let canvasRef = $state<CanvasApi | null>(null);
	let drawHasInk = $state(false);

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

	/** Stop an in-progress recording without keeping it (tab switch / sheet close / unmount). */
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
	}

	async function startRecording(): Promise<void> {
		if (recording || voiceStarting || busy) return;
		voiceError = null;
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
		if (token !== recordToken || !open || tab !== 'voice') {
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
		cancelActiveRecording();
		clearRecordedVoice();
	});

	let currentText = $derived(tab === 'silent' ? silentText : notifyText);
	let trimmedText = $derived(currentText.trim());
	let trimmedCaption = $derived(caption.trim());
	let busy = $derived(stage !== 'idle');
	let voiceBusy = $derived(recording || voiceStarting);

	let valid = $derived.by(() => {
		if (tab === 'voice') {
			return (
				voiceBlob !== null &&
				!voiceBusy &&
				voiceBlob.size > 0 &&
				voiceBlob.size <= LIMITS.maxVoiceBytes &&
				voiceDurationMs > 0 &&
				voiceDurationMs <= LIMITS.maxVoiceDurationMs
			);
		}
		if (tab === 'picture') {
			if (preparing || trimmedCaption.length > config.maxCaptionLength) return false;
			if (selectedIsVideo) {
				return (
					selectedFile !== null &&
					videoPoster !== null &&
					selectedFile.size > 0 &&
					selectedFile.size <= LIMITS.maxVideoUploadBytes
				);
			}
			return preparedBlob !== null;
		}
		if (tab === 'drawing') {
			return drawHasInk && trimmedCaption.length <= config.maxCaptionLength;
		}
		return trimmedText.length >= 1 && trimmedText.length <= config.maxTextLength;
	});

	let sendLabel = $derived(
		stage === 'uploading'
			? 'Uploading…'
			: stage === 'sending'
				? 'Sending…'
				: stage === 'locating'
					? 'Finding location…'
					: preparing
						? selectedIsVideo
							? 'Preparing video…'
							: 'Preparing photo…'
						: tab === 'silent'
							? 'Send quietly'
							: tab === 'notify'
								? 'Send notification'
								: tab === 'drawing'
									? 'Send drawing'
									: tab === 'voice'
										? 'Send voice message'
										: selectedIsVideo
											? 'Send video'
											: 'Send picture'
	);

	/** Human-readable explanation of what the location toggle will do for the chosen photo. */
	let locationHint = $derived.by(() => {
		if (!keepLocation) return 'Location data is stripped from this photo.';
		if (exifGps) {
			return `Found in the photo: ${exifGps.lat.toFixed(4)}, ${exifGps.lon.toFixed(4)} — it will be saved with the photo.`;
		}
		if (typeof navigator !== 'undefined' && !('geolocation' in navigator)) {
			return "No location in the photo, and this device can't share its location here — it will be sent without a location.";
		}
		return 'No location in the photo — your current location will be used when you send.';
	});

	/** Only show the iPhone picker tip on iOS when the file we received had no geotag. */
	let showIosPickerHint = $derived.by(() => {
		if (exifGps || selectedIsVideo || typeof navigator === 'undefined') return false;
		const ua = navigator.userAgent || '';
		return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
	});

	function toggleLocation(next: boolean) {
		keepLocation = next;
		// The photo's meaning changes → make a retry a fresh message.
		pendingClientId = null;
		error = null;
		// Re-prepare the chosen photo so its EXIF either keeps or drops the GPS tags.
		if (selectedFile && !selectedIsVideo) {
			const token = ++fileToken;
			preparing = true;
			stage = 'preparing';
			void prepareChosen(selectedFile, token, false);
		}
	}

	function close() {
		if (busy) return;
		if (tab === 'voice') cancelActiveRecording();
		onclose();
	}

	function setText(value: string) {
		if (tab === 'silent') silentText = value;
		else notifyText = value;
	}

	function selectTab(next: Tab) {
		if (busy) return;
		if (tab === 'voice' && next !== 'voice') cancelActiveRecording();
		tab = next;
		error = null;
	}

	let fileToken = 0;

	/**
	 * Prepare the chosen Picture-tab file. Photos: read EXIF (GPS + date) and build the JPEG
	 * together, so the Send button only becomes enabled once both are ready and a quick tap can
	 * never send a geotagged photo without its location (original EXIF re-attached; GPS removed
	 * when the location switch is OFF). Videos: keep the original bytes and capture a poster frame
	 * in the browser (`createVideoPoster`); videos never carry EXIF/location.
	 */
	async function prepareChosen(file: File, token: number, video: boolean) {
		try {
			if (video) {
				if (file.size > LIMITS.maxVideoUploadBytes) {
					throw new Error('video too large');
				}
				const poster = await createVideoPoster(file);
				if (token !== fileToken) return;
				videoPoster = poster.blob;
				preparedBlob = null;
				exifGps = null;
				exifTakenAt = null;
				uploadedMediaId = null;
			} else {
				const prepared = await prepareImage(file, {
					maxBytes: config.maxUploadBytes,
					keepLocation
				});
				if (token !== fileToken) return;
				preparedBlob = prepared.blob;
				videoPoster = null;
				exifGps = prepared.meta.gps;
				exifTakenAt = prepared.meta.takenAt;
				uploadedMediaId = null;
			}
		} catch {
			if (token === fileToken) {
				if (video) {
					const mb = Math.round(LIMITS.maxVideoUploadBytes / (1024 * 1024));
					error =
						file.size > LIMITS.maxVideoUploadBytes
							? `That video is too large (max ${mb} MB).`
							: "Couldn't read that video — try another one (MP4, MOV or WebM).";
					videoPoster = null;
				} else {
					error = "Couldn't read that image — try another one.";
					preparedBlob = null;
					exifGps = null;
					exifTakenAt = null;
				}
			}
		} finally {
			if (token === fileToken) {
				preparing = false;
				stage = 'idle';
			}
		}
	}

	async function onFileChosen(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0] ?? null;
		input.value = '';
		if (!file) return;
		error = null;
		if (previewUrl) URL.revokeObjectURL(previewUrl);
		previewUrl = URL.createObjectURL(file);
		const video = isVideoFile(file);
		selectedFile = file;
		selectedIsVideo = video;
		preparedBlob = null;
		videoPoster = null;
		exifGps = null;
		exifTakenAt = null;
		uploadedMediaId = null;
		pendingClientId = null;
		duplicate = null;
		preparing = true;
		stage = 'preparing';
		const token = ++fileToken;
		await prepareChosen(file, token, video);
	}

	function onDrawChange(hasInk: boolean) {
		drawHasInk = hasInk;
		// The picture changed: don't reuse an older upload or request id.
		uploadedMediaId = null;
		pendingClientId = null;
		error = null;
	}

	function finish(sentTab: Tab, message: Message) {
		stage = 'idle';
		error = null;
		pendingClientId = null;
		if (sentTab === 'silent') {
			silentText = '';
			toasts.show('Sent quietly 🤫', 'success');
		} else if (sentTab === 'notify') {
			notifyText = '';
			toasts.show('Sent — go annoy them 💥', 'success');
		} else if (sentTab === 'picture') {
			const sentVideo = selectedIsVideo;
			caption = '';
			selectedFile = null;
			selectedIsVideo = false;
			preparedBlob = null;
			videoPoster = null;
			exifGps = null;
			exifTakenAt = null;
			uploadedMediaId = null;
			if (previewUrl) URL.revokeObjectURL(previewUrl);
			previewUrl = null;
			toasts.show(sentVideo ? 'Video sent 🎥' : 'Picture sent 📸', 'success');
		} else if (sentTab === 'voice') {
			clearRecordedVoice();
			voiceError = null;
			uploadedMediaId = null;
			toasts.show('Voice message sent 🎤', 'success');
		} else {
			caption = '';
			uploadedMediaId = null;
			drawHasInk = false;
			canvasRef?.clear();
			toasts.show('Doodle sent ✏️', 'success');
		}
		onsent(message);
		onclose();
	}

	async function send() {
		if (busy || !valid) return;
		const sentTab = tab;
		error = null;
		if (!pendingClientId) pendingClientId = newUuid();
		const clientId = pendingClientId;
		try {
			if (sentTab === 'voice') {
				stage = 'uploading';
				const blob = voiceBlob;
				if (!blob) {
					stage = 'idle';
					error = 'Record something first.';
					return;
				}
				if (!uploadedMediaId) {
					const form = new FormData();
					form.append('kind', 'voice');
					form.append('durationMs', String(Math.max(1, Math.round(voiceDurationMs))));
					const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
					form.append('file', new File([blob], `voice.${ext}`, { type: blob.type || 'audio/webm' }));
					const uploaded = await api.upload<{ media: { id: string } }>('/api/v1/media', form);
					uploadedMediaId = uploaded.media.id;
				}
				stage = 'sending';
				const result = await api.post<{ message: Message }>('/api/v1/messages', {
					clientId,
					kind: 'voice',
					mediaId: uploadedMediaId
				});
				finish(sentTab, result.message);
			} else if (sentTab === 'picture' || sentTab === 'drawing') {
				const videoMessage = sentTab === 'picture' && selectedIsVideo;
				// Photo location: EXIF GPS first, then the device's current location (if the toggle is
				// on). Videos have no GPS tags, so they are always sent without a location.
				let photoLocation: PhotoLocation | null = null;
				if (sentTab === 'picture' && !videoMessage && keepLocation) {
					if (exifGps) {
						photoLocation = { lat: exifGps.lat, lon: exifGps.lon, accuracyM: null, source: 'exif' };
					} else {
						stage = 'locating';
						photoLocation = await currentDeviceLocation();
						if (!photoLocation) {
							toasts.show("Couldn't get your location — sending the photo without it.", 'default');
						}
					}
				}
				stage = 'uploading';
				let imageBlob: Blob | null = null;
				if (sentTab === 'picture' && !videoMessage) imageBlob = preparedBlob;
				else if (sentTab === 'drawing') imageBlob = (await canvasRef?.exportPng()) ?? null;
				if (sentTab === 'picture' && videoMessage) {
					if (!selectedFile || !videoPoster) {
						stage = 'idle';
						error = 'Pick a video first.';
						return;
					}
				} else if (!imageBlob) {
					stage = 'idle';
					error = sentTab === 'picture' ? 'Pick a photo or video first.' : 'Draw something first.';
					return;
				}
				if (!uploadedMediaId) {
					const form = new FormData();
					if (videoMessage && selectedFile && videoPoster) {
						// Videos keep their original bytes; the browser-captured poster is the thumbnail.
						form.append(
							'file',
							new File([selectedFile], selectedFile.name || 'video.mp4', {
								type: selectedFile.type || 'video/mp4'
							})
						);
						form.append('poster', new File([videoPoster], 'poster.jpg', { type: 'image/jpeg' }));
					} else if (imageBlob) {
						const fileName = sentTab === 'picture' ? 'upload.jpg' : 'drawing.png';
						const fileType = sentTab === 'picture' ? 'image/jpeg' : 'image/png';
						form.append('file', new File([imageBlob], fileName, { type: fileType }));
					}
					const uploaded = await api.upload<{ media: { id: string } }>('/api/v1/media', form);
					uploadedMediaId = uploaded.media.id;
				}
				stage = 'sending';
				const payload: Record<string, unknown> = {
					clientId,
					kind: sentTab,
					mediaId: uploadedMediaId,
					preview: picturePreview
				};
				if (trimmedCaption) payload.body = trimmedCaption;
				if (photoLocation) payload.location = photoLocation;
				const result = await api.post<{ message: Message }>('/api/v1/messages', payload);
				finish(sentTab, result.message);
			} else {
				stage = 'sending';
				const result = await api.post<{ message: Message }>('/api/v1/messages', {
					clientId,
					kind: sentTab,
					body: trimmedText,
					preview: sentTab === 'silent' ? false : notifyPreview
				});
				finish(sentTab, result.message);
			}
		} catch (err) {
			stage = 'idle';
			if (err instanceof ApiError && err.code === 'duplicate_media') {
				// Already uploaded (by either person): the server skipped it — show who uploaded it.
				const details = parseDuplicateDetails(err.details);
				const names = details
					? duplicateUploaderNames(details, session.me?.user.role ?? 'owner')
					: [];
				pendingClientId = null;
				error = null;
				duplicate = {
					headline: duplicateHeadline(1),
					sentence: duplicateUploaderSentence(names)
				};
				return;
			}
			error = errorMessage(err, 'Could not send that. Try again.');
		}
	}

	let senderName = $derived(session.me?.user.displayName ?? 'You');
	let notificationPreviewLine = $derived(
		trimmedText ? (trimmedText.length > 90 ? trimmedText.slice(0, 89).trimEnd() + '…' : trimmedText) : 'Sent you something 🙃'
	);
</script>

<Sheet {open} onclose={close} title="Send something">
	<!-- Kind tabs -->
	<div class="grid grid-cols-4 gap-2" role="tablist" aria-label="Kind of message">
		{#each TABS as item (item.id)}
			{const active = $derived(tab === item.id)}
			<button
				type="button"
				role="tab"
				aria-selected={active}
				disabled={busy}
				onclick={() => selectTab(item.id)}
				class="flex flex-col items-center justify-center gap-1 rounded-[18px] border-2 px-1.5 py-2.5 font-display text-[12px] font-semibold leading-none transition-transform active:scale-[0.98] disabled:opacity-60 {active
					? 'border-[var(--pop-border)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
					: 'border-[var(--hairline)] bg-[var(--card)] text-[var(--ink-soft)]'}"
				style={active ? `background:${item.bg}; color: var(--on-accent);` : ''}
			>
				<Icon name={item.icon} size={19} />
				{item.label}
			</button>
		{/each}
	</div>

	<div class="mt-4">
		{#if tab === 'silent'}
			<label class="field-label" for="composer-silent">Quiet note</label>
			<textarea
				id="composer-silent"
				class="input textarea"
				placeholder="a little nothing, just because…"
				maxlength={config.maxTextLength}
				value={silentText}
				oninput={(event) => (silentText = event.currentTarget.value)}
				disabled={busy}
			></textarea>
			<div class="mt-1.5 flex items-center justify-between gap-2 text-xs text-[var(--ink-soft)]">
				<span>Arrives quietly — no notification.</span>
				<span class="tabular-nums">{silentText.length}/{config.maxTextLength}</span>
			</div>
		{:else if tab === 'notify'}
			<label class="field-label" for="composer-notify">Notification</label>
			<textarea
				id="composer-notify"
				class="input textarea"
				placeholder="something that deserves a buzz…"
				maxlength={config.maxTextLength}
				value={notifyText}
				oninput={(event) => (notifyText = event.currentTarget.value)}
				disabled={busy}
			></textarea>
			<div class="mt-1.5 flex justify-end text-xs text-[var(--ink-soft)]">
				<span class="tabular-nums">{notifyText.length}/{config.maxTextLength}</span>
			</div>
			<div class="mt-3 flex items-center justify-between gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3">
				<div>
					<p class="font-display text-[15px] leading-tight">Show text in notification</p>
					<p class="text-xs text-[var(--ink-soft)]">Off = just "Sent you something".</p>
				</div>
				<Switch
					checked={notifyPreview}
					onchange={(next) => (notifyPreview = next)}
					label="Show text in notification"
					tone="coral"
				/>
			</div>
			<div
				class="mt-3 rounded-[18px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] px-3.5 py-2.5"
				aria-live="polite"
			>
				<p class="eyebrow text-[10px]">On their lock screen</p>
				<p class="mt-0.5 truncate text-sm">
					<span class="font-display font-semibold">{notifyPreview ? senderName : 'Annoy Me'}</span>
					· {notifyPreview ? notificationPreviewLine : 'Sent you something 🙃'}
				</p>
			</div>
		{:else if tab === 'picture'}
			<!-- Library picker: photos and videos. Separate capture inputs so phones offer the camera
			     (photo) and camcorder (video) directly; both feed the same preview/prepare pipeline. -->
			<input
				bind:this={fileInput}
				type="file"
				accept="image/*,video/*"
				class="sr-only"
				tabindex="-1"
				aria-hidden="true"
				onchange={onFileChosen}
			/>
			<input
				bind:this={cameraInput}
				type="file"
				accept="image/*"
				capture="environment"
				class="sr-only"
				tabindex="-1"
				aria-hidden="true"
				onchange={onFileChosen}
			/>
			<input
				bind:this={recordInput}
				type="file"
				accept="video/*"
				capture="environment"
				class="sr-only"
				tabindex="-1"
				aria-hidden="true"
				onchange={onFileChosen}
			/>

			{#if previewUrl}
				<div
					class="relative overflow-hidden rounded-[20px] border-2 border-[var(--pop-border)] shadow-[3px_3px_0_0_var(--pop-shadow)] {selectedIsVideo
						? 'bg-black'
						: 'bg-[var(--sunken)]'}"
				>
					{#if selectedIsVideo}
						<!-- svelte-ignore a11y_media_has_caption -->
						<video
							src={previewUrl}
							controls
							playsinline
							preload="metadata"
							class="block max-h-60 w-full bg-black object-contain"
							aria-label="Preview of the video you picked"
						></video>
					{:else}
						<img src={previewUrl} alt="What you picked" class="block max-h-60 w-full object-contain" />
					{/if}
					{#if preparing}
						<div
							class="absolute inset-0 flex items-center justify-center bg-[var(--scrim)] text-sm font-semibold text-white"
							role="status"
							aria-live="polite"
						>
							{selectedIsVideo ? 'Preparing video…' : 'Preparing photo…'}
						</div>
					{/if}
				</div>
				<div class="mt-3 grid grid-cols-2 gap-2">
					<button
						type="button"
						class="btn btn-sm col-span-2"
						disabled={busy}
						onclick={() => fileInput?.click()}
					>
						<Icon name="image" size={16} /> Choose another
					</button>
					<button type="button" class="btn btn-sm btn-sky" disabled={busy} onclick={() => cameraInput?.click()}>
						<Icon name="camera" size={16} /> Take photo
					</button>
					<button type="button" class="btn btn-sm btn-sky" disabled={busy} onclick={() => recordInput?.click()}>
						<Icon name="video" size={16} /> Record video
					</button>
				</div>
				<label class="field-label mt-4" for="composer-caption">Caption (optional)</label>
				<input
					id="composer-caption"
					class="input"
					type="text"
					placeholder="say something about it…"
					maxlength={config.maxCaptionLength}
					value={caption}
					oninput={(event) => (caption = event.currentTarget.value)}
					disabled={busy}
				/>
				<div class="mt-3 flex items-center justify-between gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3">
					<div>
						<p class="font-display text-[15px] leading-tight">Show caption in notification</p>
						<p class="text-xs text-[var(--ink-soft)]">
							Off = "{selectedIsVideo ? '🎥 Sent you a video' : '📷 Sent you a picture'}".
						</p>
					</div>
					<Switch
						checked={picturePreview}
						onchange={(next) => (picturePreview = next)}
						label="Show caption in notification"
						tone="sky"
					/>
				</div>
			{:else}
				<div
					class="flex flex-col items-center gap-2 rounded-[20px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] px-4 py-5 text-center"
				>
					<Pip size={92} pose="wink" soft />
					<p class="font-display text-[17px] leading-tight">Pick a photo or video to send</p>
				</div>
				<div class="mt-3 grid grid-cols-2 gap-2">
					<button type="button" class="btn col-span-2" disabled={busy} onclick={() => fileInput?.click()}>
						<Icon name="image" size={18} /> Choose photo or video
					</button>
					<button type="button" class="btn btn-sky" disabled={busy} onclick={() => cameraInput?.click()}>
						<Icon name="camera" size={18} /> Take photo
					</button>
					<button type="button" class="btn btn-sky" disabled={busy} onclick={() => recordInput?.click()}>
						<Icon name="video" size={18} /> Record video
					</button>
				</div>
			{/if}
			{#if selectedIsVideo}
				<!-- Videos keep their original bytes and have no EXIF GPS; location stays a photo-only feature. -->
				<div
					class="mt-3 flex items-start gap-3 rounded-[18px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] px-3.5 py-3"
				>
					<span class="mt-0.5 shrink-0 text-[var(--ink-soft)]" aria-hidden="true">
						<Icon name="map-pin" size={18} />
					</span>
					<div class="min-w-0">
						<p class="font-display text-[15px] leading-tight">Videos don't save a location</p>
						<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
							Location is only attached to photos — this video will be sent without one.
						</p>
					</div>
				</div>
			{:else}
				<div
					class="mt-3 flex items-start justify-between gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3"
				>
					<div class="min-w-0">
						<p class="font-display text-[15px] leading-tight">Save location with this photo</p>
						<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">{locationHint}</p>
					</div>
					<Switch
						checked={keepLocation}
						onchange={toggleLocation}
						label="Save location with this photo"
						tone="sky"
						disabled={busy}
					/>
				</div>
			{/if}
			{#if selectedFile && preparedBlob && !selectedIsVideo && !preparing}
				<div
					class="mt-2.5 rounded-[18px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] px-3.5 py-2.5 text-xs leading-relaxed"
					role="status"
					aria-live="polite"
				>
					<p class="eyebrow text-[10px]">Read on this phone</p>
					<p class="mt-1">
						<span class="font-semibold">Geotag:</span>
						{#if exifGps}
							found — {formatCoords(exifGps.lat, exifGps.lon)}
						{:else}
							not in this file
						{/if}
						<span class="mx-1 text-[var(--hairline)]">·</span>
						<span class="font-semibold">Date-time:</span>
						{#if exifTakenAt !== null}
							{formatDateTime(new Date(exifTakenAt).toISOString())}
						{:else}
							not in this file
						{/if}
					</p>
					{#if !exifGps && showIosPickerHint}
						<p class="mt-1 text-[var(--ink-soft)]">
							On iPhone, the photo picker only shares location when you tap Options → Include Location. Photos
							taken with the in-app camera don't include a GPS tag.
						</p>
					{/if}
				</div>
			{/if}
		{:else if tab === 'drawing'}
			<DrawingCanvas bind:this={canvasRef} onchange={onDrawChange} />
			<label class="field-label mt-4" for="composer-draw-caption">Caption (optional)</label>
			<input
				id="composer-draw-caption"
				class="input"
				type="text"
				placeholder="say something about your masterpiece…"
				maxlength={config.maxCaptionLength}
				value={caption}
				oninput={(event) => (caption = event.currentTarget.value)}
				disabled={busy}
			/>
			<div
				class="mt-3 flex items-center justify-between gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3"
			>
				<div>
					<p class="font-display text-[15px] leading-tight">Show caption in notification</p>
					<p class="text-xs text-[var(--ink-soft)]">Off = "✏️ Sent you a drawing".</p>
				</div>
				<Switch
					checked={picturePreview}
					onchange={(next) => (picturePreview = next)}
					label="Show caption in notification"
					tone="sky"
				/>
			</div>
		{:else}
			<div
				class="flex flex-col items-center gap-3 rounded-[20px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] px-4 py-5 text-center"
			>
				<span
					class="flex h-16 w-16 items-center justify-center rounded-full border-2 border-[var(--pop-border)] text-[var(--on-accent)] shadow-[3px_3px_0_0_var(--pop-shadow)] {recording
						? 'animate-pulse bg-[var(--coral)]'
						: 'bg-[var(--butter)]'}"
					aria-hidden="true"
				>
					<Icon name="mic" size={28} />
				</span>
				{#if recording}
					<p class="font-display text-[20px] leading-none tabular-nums" role="timer">
						{formatDurationMs(voiceElapsedMs)}
						<span class="text-sm text-[var(--ink-soft)]">/ {formatDurationMs(LIMITS.maxVoiceDurationMs)}</span>
					</p>
					<button type="button" class="btn btn-sm btn-coral" onclick={stopRecording}>
						<Icon name="stop" size={16} /> Stop recording
					</button>
				{:else if voiceBlob && voicePreviewUrl}
					<p class="font-display text-[17px] leading-tight">Voice message ready</p>
					<!-- svelte-ignore a11y_media_has_caption -->
					<audio controls src={voicePreviewUrl} class="w-full" aria-label="Voice message preview"></audio>
					<div class="flex flex-wrap justify-center gap-2">
						<button
							type="button"
							class="btn btn-sm"
							disabled={voiceStarting}
							onclick={() => void startRecording()}
						>
							<Icon name="mic" size={16} /> {voiceStarting ? 'Starting…' : 'Re-record'}
						</button>
						<button type="button" class="btn btn-sm btn-quiet" disabled={voiceStarting} onclick={discardVoice}>
							<Icon name="trash" size={16} /> Discard
						</button>
					</div>
				{:else}
					<p class="font-display text-[17px] leading-tight">Record a voice message</p>
					<button
						type="button"
						class="btn btn-sm btn-primary"
						disabled={voiceStarting}
						onclick={() => void startRecording()}
					>
						<Icon name="mic" size={16} /> {voiceStarting ? 'Starting…' : 'Record'}
					</button>
					<p class="text-xs text-[var(--ink-soft)]">Up to {formatDurationMs(LIMITS.maxVoiceDurationMs)}</p>
				{/if}
				{#if voiceError}
					<p class="text-sm font-medium text-[var(--cherry)]" role="alert">{voiceError}</p>
				{/if}
			</div>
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

	<button
		type="button"
		class="btn btn-primary btn-lg btn-block mt-4"
		disabled={!valid || busy || preparing || voiceBusy}
		onclick={send}
	>
		{#if busy || preparing}
			<span
				class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
				aria-hidden="true"
			></span>
		{:else}
			<Icon name="send" size={19} />
		{/if}
		{sendLabel}
	</button>
</Sheet>

<!-- Duplicate picture popup: the same picture was already uploaded (by either person) -->
<Sheet open={duplicate !== null} title="Duplicate picture" onclose={() => (duplicate = null)}>
	{#if duplicate}
		<div class="space-y-3">
			<div class="flex items-center gap-3">
				<span
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				>
					<Icon name="copy" size={20} />
				</span>
				<p class="font-display text-[19px] leading-tight">{duplicate.headline}</p>
			</div>
			<p class="text-sm font-medium">{duplicate.sentence}</p>
			<button type="button" class="btn btn-primary btn-block" onclick={() => (duplicate = null)}>
				OK
			</button>
		</div>
	{/if}
</Sheet>

<script lang="ts">
	import type { MeConfig, Message, PhotoLocation } from '#lib/shared/types.ts';
	import { api, ApiError, errorMessage } from '#lib/client/api.ts';
	import {
		duplicateHeadline,
		duplicateUploaderNames,
		duplicateUploaderSentence,
		parseDuplicateDetails
	} from '#lib/shared/duplicates.ts';
	import { formatCoords, formatDateTime } from '#lib/client/format.ts';
	import { currentDeviceLocation, prepareImage } from '#lib/client/images.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { newUuid } from '#lib/client/uuid.ts';
	import DrawingCanvas from './DrawingCanvas.svelte';
	import Icon from './Icon.svelte';
	import Pip from './Pip.svelte';
	import Sheet from './Sheet.svelte';
	import Switch from './Switch.svelte';

	type Tab = 'silent' | 'notify' | 'picture' | 'drawing';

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

	let { open, onclose, onsent, config, initialTab = 'silent' }: Props = $props();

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
		{ id: 'silent', label: 'Quiet', icon: 'send', bg: 'var(--butter)' },
		{ id: 'notify', label: 'Notify', icon: 'bell', bg: 'var(--coral)' },
		{ id: 'picture', label: 'Picture', icon: 'image', bg: 'var(--sky)' },
		{ id: 'drawing', label: 'Draw', icon: 'pencil', bg: 'var(--mint)' }
	];

	let tab = $state<Tab>('silent');
	let silentText = $state('');
	let notifyText = $state('');
	let notifyPreview = $state(true);

	let caption = $state('');
	let picturePreview = $state(true);
	let previewUrl = $state<string | null>(null);
	let selectedFile = $state<File | null>(null);
	let preparedBlob = $state<Blob | null>(null);
	let preparing = $state(false);
	/** GPS coordinates found in the chosen picture's EXIF tags on this phone (null = none). */
	let exifGps = $state<{ lat: number; lon: number } | null>(null);
	/** Capture date-time read from the picture's EXIF tags on this phone (ms; null = none). */
	let exifTakenAt = $state<number | null>(null);
	/** Picture location toggle: on = keep/attach location, off = strip all location data. */
	let keepLocation = $state(true);

	let stage = $state<'idle' | 'preparing' | 'locating' | 'uploading' | 'sending'>('idle');
	let error = $state<string | null>(null);
	let pendingClientId = $state<string | null>(null);
	let uploadedMediaId = $state<string | null>(null);
	/** Popup shown when the chosen picture was already uploaded (by either person). */
	let duplicate = $state<{ headline: string; sentence: string } | null>(null);

	let fileInput = $state<HTMLInputElement | undefined>(undefined);
	let cameraInput = $state<HTMLInputElement | undefined>(undefined);
	let canvasRef = $state<CanvasApi | null>(null);
	let drawHasInk = $state(false);

	let currentText = $derived(tab === 'silent' ? silentText : notifyText);
	let trimmedText = $derived(currentText.trim());
	let trimmedCaption = $derived(caption.trim());
	let busy = $derived(stage !== 'idle');

	let valid = $derived.by(() => {
		if (tab === 'picture') {
			return (
				preparedBlob !== null &&
				!preparing &&
				trimmedCaption.length <= config.maxCaptionLength
			);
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
						? 'Preparing photo…'
						: tab === 'silent'
							? 'Send quietly'
							: tab === 'notify'
								? 'Send notification'
								: tab === 'drawing'
									? 'Send drawing'
									: 'Send picture'
	);

	/** Human-readable explanation of what the location toggle will do for the chosen picture. */
	let locationHint = $derived.by(() => {
		if (!keepLocation) return 'Location data is stripped from this picture.';
		if (exifGps) {
			return `Found in the photo: ${exifGps.lat.toFixed(4)}, ${exifGps.lon.toFixed(4)} — it will be saved with the picture.`;
		}
		if (typeof navigator !== 'undefined' && !('geolocation' in navigator)) {
			return "No location in the photo, and this device can't share its location here — it will be sent without a location.";
		}
		return 'No location in the photo — your current location will be used when you send.';
	});

	/** Only show the iPhone picker tip on iOS when the file we received had no geotag. */
	let showIosPickerHint = $derived.by(() => {
		if (exifGps || typeof navigator === 'undefined') return false;
		const ua = navigator.userAgent || '';
		return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
	});

	function toggleLocation(next: boolean) {
		keepLocation = next;
		// The picture's meaning changes → make a retry a fresh message.
		pendingClientId = null;
		error = null;
		// Re-prepare the chosen picture so its EXIF either keeps or drops the GPS tags.
		if (selectedFile) {
			const token = ++fileToken;
			preparing = true;
			stage = 'preparing';
			void prepareChosen(selectedFile, token);
		}
	}

	function close() {
		if (!busy) onclose();
	}

	function setText(value: string) {
		if (tab === 'silent') silentText = value;
		else notifyText = value;
	}

	function selectTab(next: Tab) {
		if (busy) return;
		tab = next;
		error = null;
	}

	let fileToken = 0;

	/**
	 * Prepare the JPEG and read its EXIF (GPS) together: the Send button only becomes enabled once
	 * both are ready, so a quick tap can never send a geotagged photo without its location. The
	 * original EXIF is re-attached to the JPEG (GPS removed when the location switch is OFF) so the
	 * server stores and serves the file with its metadata.
	 */
	async function prepareChosen(file: File, token: number) {
		try {
			const prepared = await prepareImage(file, {
				maxBytes: config.maxUploadBytes,
				keepLocation
			});
			if (token !== fileToken) return;
			preparedBlob = prepared.blob;
			exifGps = prepared.meta.gps;
			exifTakenAt = prepared.meta.takenAt;
			uploadedMediaId = null;
		} catch {
			if (token === fileToken) {
				error = "Couldn't read that image — try another one.";
				preparedBlob = null;
				exifGps = null;
				exifTakenAt = null;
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
		selectedFile = file;
		preparedBlob = null;
		exifGps = null;
		exifTakenAt = null;
		uploadedMediaId = null;
		pendingClientId = null;
		duplicate = null;
		preparing = true;
		stage = 'preparing';
		const token = ++fileToken;
		await prepareChosen(file, token);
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
			caption = '';
			selectedFile = null;
			preparedBlob = null;
			exifGps = null;
			exifTakenAt = null;
			uploadedMediaId = null;
			if (previewUrl) URL.revokeObjectURL(previewUrl);
			previewUrl = null;
			toasts.show('Picture sent 📸', 'success');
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
			if (sentTab === 'picture' || sentTab === 'drawing') {
				// Picture location: EXIF GPS first, then the device's current location (if the toggle is on).
				let photoLocation: PhotoLocation | null = null;
				if (sentTab === 'picture' && keepLocation) {
					if (exifGps) {
						photoLocation = { lat: exifGps.lat, lon: exifGps.lon, accuracyM: null, source: 'exif' };
					} else {
						stage = 'locating';
						photoLocation = await currentDeviceLocation();
						if (!photoLocation) {
							toasts.show("Couldn't get your location — sending the picture without it.", 'default');
						}
					}
				}
				stage = 'uploading';
				let blob: Blob | null = null;
				if (sentTab === 'picture') blob = preparedBlob;
				else blob = (await canvasRef?.exportPng()) ?? null;
				if (!blob) {
					stage = 'idle';
					error = sentTab === 'picture' ? 'Pick a picture first.' : 'Draw something first.';
					return;
				}
				if (!uploadedMediaId) {
					const form = new FormData();
					const fileName = sentTab === 'picture' ? 'upload.jpg' : 'drawing.png';
					const fileType = sentTab === 'picture' ? 'image/jpeg' : 'image/png';
					form.append('file', new File([blob], fileName, { type: fileType }));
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
			<div class="mt-1.5 flex items-center justify-between text-xs text-[var(--ink-soft)]">
				<span>Buzzes their phone.</span>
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
			<input
				bind:this={fileInput}
				type="file"
				accept="image/*"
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

			{#if previewUrl}
				<div
					class="relative overflow-hidden rounded-[20px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[3px_3px_0_0_var(--pop-shadow)]"
				>
					<img src={previewUrl} alt="Preview of what you picked" class="block max-h-60 w-full object-contain" />
					{#if preparing}
						<div class="absolute inset-0 flex items-center justify-center bg-[var(--scrim)] text-sm font-semibold text-white">
							Preparing…
						</div>
					{/if}
				</div>
				<div class="mt-3 flex gap-2">
					<button type="button" class="btn btn-sm flex-1" disabled={busy} onclick={() => fileInput?.click()}>
						<Icon name="image" size={16} /> Choose again
					</button>
					<button type="button" class="btn btn-sm flex-1" disabled={busy} onclick={() => cameraInput?.click()}>
						<Icon name="camera" size={16} /> Retake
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
						<p class="text-xs text-[var(--ink-soft)]">Off = "📷 Sent you a picture".</p>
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
					<p class="font-display text-[17px] leading-tight">Pick a picture to send</p>
					<p class="text-xs text-[var(--ink-soft)]">
						Private to the two of you · max 12 MB · you choose what happens to its location below
					</p>
				</div>
				<div class="mt-3 grid grid-cols-2 gap-2">
					<button type="button" class="btn" disabled={busy} onclick={() => fileInput?.click()}>
						<Icon name="image" size={18} /> Choose photo
					</button>
					<button type="button" class="btn btn-sky" disabled={busy} onclick={() => cameraInput?.click()}>
						<Icon name="camera" size={18} /> Take photo
					</button>
				</div>
			{/if}
			<div
				class="mt-3 flex items-start justify-between gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3"
			>
				<div class="min-w-0">
					<p class="font-display text-[15px] leading-tight">Save location with this picture</p>
					<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">{locationHint}</p>
				</div>
				<Switch
					checked={keepLocation}
					onchange={toggleLocation}
					label="Save location with this picture"
					tone="sky"
					disabled={busy}
				/>
			</div>
			{#if selectedFile && preparedBlob && !preparing}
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
		{:else}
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
		disabled={!valid || busy || preparing}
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
			<p class="text-xs leading-relaxed text-[var(--ink-soft)]">
				The same picture is already saved in your shared history or trips, so it was not uploaded again.
			</p>
			<button type="button" class="btn btn-primary btn-block" onclick={() => (duplicate = null)}>
				OK
			</button>
		</div>
	{/if}
</Sheet>

<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import type { Message, PhotoLocation } from '#lib/shared/types.ts';
	import { api, ApiError, errorMessage } from '#lib/client/api.ts';
	import { kvGet, kvSet } from '#lib/client/idb.ts';
	import { isOfflineNow } from '#lib/client/offline.ts';
	import { online } from '#lib/client/online.svelte.ts';
	import {
		isQueueableSendError,
		queueSend,
		type SendQueuePayload
	} from '#lib/client/send-outbox.ts';
	import { shortQueueSummary } from '#lib/shared/offline.ts';
	import {
		duplicateHeadline,
		duplicateUploaderNames,
		duplicateUploaderSentence,
		parseDuplicateDetails
	} from '#lib/shared/duplicates.ts';
	import { LIMITS } from '#lib/shared/constants.ts';
	import { formatBytes, formatCoords, formatDateTime } from '#lib/client/format.ts';
	import {
		currentDeviceLocation,
		isVideoFile,
		prepareCompactImage,
		prepareImage
	} from '#lib/client/images.ts';
	import { prepareVideoForUpload } from '#lib/client/video-compress.ts';
	import {
		TooBigController,
		isTooLargeApiError,
		serverUploadLimit,
		tooBigAskFromError
	} from '#lib/client/upload-guard.svelte.ts';
	import { formatLimitBytes, mediaBudgetBytes, multipartRequestBytes } from '#lib/shared/upload-limits.ts';
	import { noteSent } from '#lib/client/send-state.svelte.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { newUuid } from '#lib/client/uuid.ts';
	import Icon from './Icon.svelte';
	import MediaTooBigDialog from './MediaTooBigDialog.svelte';
	import Pip from './Pip.svelte';
	import SendSuccess from './SendSuccess.svelte';
	import Switch from './Switch.svelte';
	import UploadProgressBar from './UploadProgressBar.svelte';

	let config = $derived(session.me?.config);
	let maxCaptionLength = $derived(config?.maxCaptionLength ?? 500);

	let caption = $state('');
	let picturePreview = $state(true);
	let previewUrl = $state<string | null>(null);
	let selectedFile = $state<File | null>(null);
	/** True when the chosen file is a video (compressed 1080p blob + poster instead of JPEG + EXIF). */
	let selectedIsVideo = $state(false);
	/** JPEG prepared for upload (photos only; null for videos). */
	let preparedBlob = $state<Blob | null>(null);
	/** Compressed 1080p video prepared for upload (videos only; null for photos). */
	let preparedVideoBlob = $state<Blob | null>(null);
	let preparedVideoName = $state('video.mp4');
	let preparedVideoMime = $state('video/mp4');
	/** Poster frame captured from the chosen video in the browser (videos only; null for photos). */
	let videoPoster = $state<Blob | null>(null);
	let preparing = $state(false);
	/** 0–100 while the video is being re-encoded on this device (null otherwise). */
	let preparePercent = $state<number | null>(null);
	/** 0–100 while the media bytes are uploading (null otherwise). */
	let uploadPercent = $state<number | null>(null);
	/** GPS coordinates found in the chosen picture's EXIF tags on this phone (null = none). */
	let exifGps = $state<{ lat: number; lon: number } | null>(null);
	/** Capture date-time read from the picture's EXIF tags on this phone (ms; null = none). */
	let exifTakenAt = $state<number | null>(null);
	/** Picture location toggle: on = keep/attach location, off = strip all location data (photos only). */
	let keepLocation = $state(true);
	/**
	 * On-device compression for Send photos (photos only, remembered on this device): on = resize to
	 * the 1080p box and re-encode to ≤ 512 KB before upload; off = full-size 2560 px pipeline.
	 * Trips never use this switch and always upload the full-size photo.
	 */
	let compressPhoto = $state(true);
	let compressTouched = false;
	const COMPRESS_PREF_KEY = 'sendPhotoCompress';
	/** What the compact encoder produced for the chosen photo (shown next to the switch). */
	let preparedInfo = $state<{
		width: number;
		height: number;
		bytes: number;
		originalBytes: number;
	} | null>(null);

	let stage = $state<'idle' | 'preparing' | 'locating' | 'uploading' | 'sending'>('idle');
	let error = $state<string | null>(null);
	let pendingClientId = $state<string | null>(null);
	let uploadedMediaId = $state<string | null>(null);
	/** Inline card shown when the chosen picture was already uploaded (by either person). */
	let duplicate = $state<{ headline: string; sentence: string } | null>(null);
	let sentLabel = $state<string | null>(null);
	let sentQueued = $state(false);
	/** "This media is too big" preflight dialog (server per-request body limit). */
	const tooBig = new TooBigController();

	function currentUploadBytes(): number {
		if (selectedIsVideo) {
			return multipartRequestBytes(preparedVideoBlob?.size ?? 0, videoPoster?.size ?? 0);
		}
		return multipartRequestBytes(preparedBlob?.size ?? 0);
	}

	/** Shown under the preview when the prepared file exceeds the server's upload limit. */
	let tooBigHint = $derived.by(() => {
		if (preparing || sentLabel) return null;
		const limit = serverUploadLimit();
		if (limit === null) return null;
		const total = currentUploadBytes();
		if (total <= 0 || total <= limit) return null;
		return `Too big for the server's ${formatLimitBytes(limit)} upload limit — tap ${selectedIsVideo ? 'Send video' : 'Send picture'} to compress more or upload anyway.`;
	});

	let offline = $derived(online.uiOffline || session.uiOffline);

	let fileInput = $state<HTMLInputElement | undefined>(undefined);
	let cameraInput = $state<HTMLInputElement | undefined>(undefined);
	let recordInput = $state<HTMLInputElement | undefined>(undefined);

	let trimmedCaption = $derived(caption.trim());
	let busy = $derived(stage !== 'idle');

	let valid = $derived.by(() => {
		if (preparing || trimmedCaption.length > maxCaptionLength) return false;
		if (selectedIsVideo) {
			return selectedFile !== null && videoPoster !== null && preparedVideoBlob !== null;
		}
		return preparedBlob !== null;
	});

	let sendLabel = $derived.by(() => {
		if (stage === 'uploading') {
			if (offline) return 'Queueing…';
			return uploadPercent !== null ? `Uploading ${uploadPercent}%…` : 'Uploading…';
		}
		if (stage === 'sending') return offline ? 'Queueing…' : 'Sending…';
		if (stage === 'locating') return 'Finding location…';
		if (preparing) {
			if (selectedIsVideo && preparePercent !== null) return `Compressing video ${preparePercent}%…`;
			return selectedIsVideo ? 'Compressing video…' : 'Preparing photo…';
		}
		if (offline) return selectedIsVideo ? 'Queue video' : 'Queue picture';
		return selectedIsVideo ? 'Send video' : 'Send picture';
	});

	/** What the video compressor is doing / just did (shown under the video preview). */
	let videoCompressHint = $derived.by(() => {
		if (preparing) {
			return preparePercent !== null
				? `Compressing video on this phone… ${preparePercent}%`
				: 'Compressing video on this phone…';
		}
		if (preparedInfo) {
			return `Ready: ${preparedInfo.width}×${preparedInfo.height} · ${formatBytes(preparedInfo.bytes)} (from ${formatBytes(preparedInfo.originalBytes)}) — resized on this phone to fit 1080p.`;
		}
		return 'Videos are always resized on this phone to fit 1080p and compressed before upload.';
	});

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

	function onCaptionInput(value: string): void {
		caption = value;
		pendingClientId = null;
		error = null;
	}

	function toggleLocation(next: boolean): void {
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

	function toggleCompress(next: boolean): void {
		compressPhoto = next;
		compressTouched = true;
		void kvSet(COMPRESS_PREF_KEY, next);
		pendingClientId = null;
		error = null;
		// Re-prepare the chosen photo with the new size/quality setting.
		if (selectedFile && !selectedIsVideo) {
			const token = ++fileToken;
			preparing = true;
			stage = 'preparing';
			void prepareChosen(selectedFile, token, false);
		}
	}

	/** What the "Compress photo for sending" switch will do / just did. */
	let compressHint = $derived.by(() => {
		if (!compressPhoto) return 'Sending the full size (up to 2560 px). Trip photos are never compressed.';
		if (preparedInfo && !preparing) {
			return `Ready: ${preparedInfo.width}×${preparedInfo.height} · ${formatBytes(preparedInfo.bytes)} (from ${formatBytes(preparedInfo.originalBytes)}) — resized on this phone.`;
		}
		return 'Resized on this phone to fit 1080p and 512 KB max before upload. Trip photos are never compressed.';
	});

	let fileToken = 0;

	/**
	 * Prepare the chosen file. Photos: read EXIF (GPS + date) and build the JPEG together, so the
	 * Send button only becomes enabled once both are ready and a quick tap can never send a
	 * geotagged photo without its location (original EXIF re-attached; GPS removed when the
	 * location switch is OFF). Videos: compress on this device into the 1080p/FHD box and capture
	 * a poster frame from the compressed result (`prepareVideoForUpload`); videos never carry
	 * EXIF/location.
	 */
	async function prepareChosen(file: File, token: number, video: boolean): Promise<void> {
		try {
			if (video) {
				if (file.size > LIMITS.maxVideoUploadBytes) {
					throw new Error('video too large');
				}
				preparePercent = 0;
				const prepared = await prepareVideoForUpload(file, {
					maxBytes: LIMITS.maxVideoUploadBytes,
					onProgress: (fraction) => {
						if (token === fileToken) preparePercent = Math.min(99, Math.round(fraction * 100));
					}
				});
				if (token !== fileToken) return;
				preparedVideoBlob = prepared.blob;
				preparedVideoName = prepared.fileName;
				preparedVideoMime = prepared.mime;
				videoPoster = prepared.poster;
				preparedBlob = null;
				preparedInfo = {
					width: prepared.width,
					height: prepared.height,
					bytes: prepared.blob.size,
					originalBytes: file.size
				};
				exifGps = null;
				exifTakenAt = null;
				uploadedMediaId = null;
			} else {
				// Send photos default to the compact on-device pipeline (1080p box, ≤ 512 KB); with
				// the switch off they take the full-size 2560 px path (same as trip photos).
				const prepared = compressPhoto
					? await prepareCompactImage(file, { keepLocation })
					: await prepareImage(file, {
							maxBytes: config?.maxUploadBytes ?? LIMITS.maxUploadBytes,
							keepLocation
						});
				if (token !== fileToken) return;
				preparedBlob = prepared.blob;
				preparedInfo = compressPhoto
					? {
							width: prepared.width,
							height: prepared.height,
							bytes: prepared.blob.size,
							originalBytes: file.size
						}
					: null;
				preparedVideoBlob = null;
				videoPoster = null;
				exifGps = prepared.meta.gps;
				exifTakenAt = prepared.meta.takenAt;
				uploadedMediaId = null;
			}
		} catch (err) {
			if (token === fileToken) {
				if (video) {
					const mb = Math.round(LIMITS.maxVideoUploadBytes / (1024 * 1024));
					const reason = err instanceof Error ? err.message : '';
					error =
						file.size > LIMITS.maxVideoUploadBytes
							? `That video is too large (max ${mb} MB).`
							: reason.startsWith('That video')
								? reason
								: "Couldn't read that video — try another one (MP4, MOV or WebM).";
					videoPoster = null;
					preparedVideoBlob = null;
					preparedInfo = null;
				} else {
					error = "Couldn't read that image — try another one.";
					preparedBlob = null;
					preparedInfo = null;
					exifGps = null;
					exifTakenAt = null;
				}
			}
		} finally {
			if (token === fileToken) {
				preparing = false;
				preparePercent = null;
				stage = 'idle';
			}
		}
	}

	async function onFileChosen(event: Event): Promise<void> {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0] ?? null;
		input.value = '';
		if (!file) return;
		error = null;
		duplicate = null;
		if (previewUrl) URL.revokeObjectURL(previewUrl);
		previewUrl = URL.createObjectURL(file);
		const video = isVideoFile(file);
		selectedFile = file;
		selectedIsVideo = video;
		preparedBlob = null;
		preparedVideoBlob = null;
		preparedInfo = null;
		videoPoster = null;
		exifGps = null;
		exifTakenAt = null;
		uploadedMediaId = null;
		pendingClientId = null;
		uploadPercent = null;
		preparePercent = null;
		preparing = true;
		stage = 'preparing';
		const token = ++fileToken;
		await prepareChosen(file, token, video);
	}

	function resetDraft(): void {
		caption = '';
		selectedFile = null;
		selectedIsVideo = false;
		preparedBlob = null;
		preparedVideoBlob = null;
		preparedVideoName = 'video.mp4';
		preparedVideoMime = 'video/mp4';
		preparedInfo = null;
		videoPoster = null;
		exifGps = null;
		exifTakenAt = null;
		uploadedMediaId = null;
		preparePercent = null;
		uploadPercent = null;
		if (previewUrl) URL.revokeObjectURL(previewUrl);
		previewUrl = null;
	}

	function finish(): void {
		const sentVideo = selectedIsVideo;
		const label = sentVideo ? 'Video sent' : 'Picture sent';
		stage = 'idle';
		error = null;
		duplicate = null;
		pendingClientId = null;
		sentQueued = false;
		resetDraft();
		noteSent(label);
		toasts.show(sentVideo ? 'Video sent 🎥' : 'Picture sent 📸', 'success');
		sentLabel = label;
	}

	function sendAnother(): void {
		sentLabel = null;
		sentQueued = false;
		error = null;
		duplicate = null;
		pendingClientId = null;
	}

	/** Everything needed to send this prepared photo/video later (or now, after a network drop). */
	function pictureQueuePayload(
		photoLocation: PhotoLocation | null,
		mediaId: string | null
	): SendQueuePayload {
		const video = selectedIsVideo;
		const title = video ? 'Video' : 'Photo';
		const detail = preparedInfo
			? `${preparedInfo.width}×${preparedInfo.height} · ${formatBytes(preparedInfo.bytes)}`
			: video
				? preparedVideoBlob
					? `Video · ${formatBytes(preparedVideoBlob.size)}`
					: 'Video'
				: preparedBlob
					? formatBytes(preparedBlob.size)
					: 'Ready to send';
		const base = {
			kind: 'picture' as const,
			title,
			summary: shortQueueSummary(trimmedCaption, title),
			detail,
			body: trimmedCaption || undefined,
			preview: picturePreview,
			location: photoLocation ? { ...photoLocation } : null
		};
		if (mediaId) return { ...base, mediaId };
		if (video) {
			const videoBlob = preparedVideoBlob ?? selectedFile;
			return {
				...base,
				isVideo: true,
				...(videoBlob
					? {
							file: videoBlob,
							fileName: preparedVideoName || selectedFile?.name || 'video.mp4',
							fileType: preparedVideoMime || selectedFile?.type || 'video/mp4',
							sizeBytes: videoBlob.size
						}
					: {}),
				poster: videoPoster,
				posterName: 'poster.jpg'
			};
		}
		return {
			...base,
			isVideo: false,
			...(preparedBlob
				? {
						file: preparedBlob,
						fileName: 'upload.jpg',
						fileType: 'image/jpeg',
						sizeBytes: preparedBlob.size,
						preset: compressPhoto ? ('compact' as const) : null
					}
				: {})
		};
	}

	/** Prepare local photo/video bytes → queue them; used offline and when an online send drops. */
	async function queueAndFinish(
		clientId: string,
		photoLocation: PhotoLocation | null
	): Promise<void> {
		await queueSend(clientId, pictureQueuePayload(photoLocation, uploadedMediaId));
		const label = selectedIsVideo ? 'Video queued' : 'Picture queued';
		stage = 'idle';
		error = null;
		duplicate = null;
		pendingClientId = null;
		uploadedMediaId = null;
		sentQueued = true;
		sentLabel = label;
		resetDraft();
		noteSent(label, true);
		toasts.show("Queued — sends when you're back online", 'success');
	}

	onMount(() => {
		// Remember the compression choice on this device (default ON).
		void kvGet<boolean>(COMPRESS_PREF_KEY).then((stored) => {
			if (!compressTouched && typeof stored === 'boolean') compressPhoto = stored;
		});
	});

	onDestroy(() => {
		fileToken += 1;
		tooBig.reset();
		if (previewUrl) URL.revokeObjectURL(previewUrl);
	});

	/**
	 * "Increase compression" from the too-big dialog: re-encode the chosen video/photo under the
	 * server's upload limit (keeps the dialog open with an error if it still cannot fit).
	 */
	async function increaseCompression(): Promise<void> {
		const prompt = tooBig.prompt;
		if (!selectedFile || !prompt || prompt.busy) return;
		const limit = prompt.limitBytes;
		if (limit <= 0) {
			tooBig.setBusy(false, "Couldn't tell the server's upload limit — raise BODY_SIZE_LIMIT or pick something smaller.");
			return;
		}
		tooBig.setBusy(true, null);
		tooBig.setProgress(0);
		try {
			const token = ++fileToken;
			uploadedMediaId = null;
			if (selectedIsVideo) {
				// Reserve room for the fresh poster + multipart overhead, with a 10% safety margin.
				const budget = Math.max(
					128 * 1024,
					Math.floor(mediaBudgetBytes(limit, 256 * 1024) * 0.9)
				);
				const prepared = await prepareVideoForUpload(selectedFile, {
					maxBytes: budget,
					onProgress: (fraction) => {
						if (token === fileToken) tooBig.setProgress(Math.round(fraction * 100));
					}
				});
				if (token !== fileToken) {
					tooBig.finish('cancel');
					return;
				}
				preparedVideoBlob = prepared.blob;
				preparedVideoName = prepared.fileName;
				preparedVideoMime = prepared.mime;
				videoPoster = prepared.poster;
				preparedInfo = {
					width: prepared.width,
					height: prepared.height,
					bytes: prepared.blob.size,
					originalBytes: selectedFile.size
				};
			} else {
				const budget = Math.min(
					LIMITS.sendPhotoMaxBytes,
					Math.max(32 * 1024, Math.floor(mediaBudgetBytes(limit) * 0.9))
				);
				const prepared = await prepareCompactImage(selectedFile, { keepLocation, maxBytes: budget });
				if (token !== fileToken) {
					tooBig.finish('cancel');
					return;
				}
				preparedBlob = prepared.blob;
				preparedInfo = {
					width: prepared.width,
					height: prepared.height,
					bytes: prepared.blob.size,
					originalBytes: selectedFile.size
				};
				compressPhoto = true;
				void kvSet(COMPRESS_PREF_KEY, true);
			}
			const total = currentUploadBytes();
			if (total > limit) {
				tooBig.setProgress(null);
				tooBig.setBusy(
					false,
					`Still about ${formatBytes(total)} after compression — the server allows ${formatLimitBytes(limit)} per request. Try a shorter clip, or raise BODY_SIZE_LIMIT.`
				);
				return;
			}
			tooBig.finish('compressed');
		} catch (err) {
			tooBig.setProgress(null);
			tooBig.setBusy(
				false,
				err instanceof Error && err.message
					? err.message
					: "Couldn't compress that media enough — try another file."
			);
		}
	}

	/** Preflight against the server body limit; returns false when the person cancelled. */
	async function confirmUploadSize(): Promise<boolean> {
		let bypass = false;
		while (!bypass) {
			const limit = serverUploadLimit();
			const total = currentUploadBytes();
			if (limit === null || total <= limit) return true;
			const choice = await tooBig.ask({
				label: selectedIsVideo ? 'video' : 'photo',
				sizeBytes: total,
				limitBytes: limit,
				canCompress: true
			});
			if (choice === 'cancel') return false;
			if (choice === 'ignore') {
				bypass = true;
				return true;
			}
			// 'compressed': increaseCompression() updated the prepared draft — re-check.
		}
		return true;
	}

	async function send(ignoreLimit = false): Promise<void> {
		if (busy || !valid) return;
		error = null;
		duplicate = null;
		if (!pendingClientId) pendingClientId = newUuid();
		const clientId = pendingClientId;
		// Photo location: EXIF GPS first, then the device's current location (if the toggle is on).
		// Videos have no GPS tags, so they are always sent without a location. Resolve it while
		// queueing too so the queued photo carries the same location it would have sent online.
		let photoLocation: PhotoLocation | null = null;
		if (!selectedIsVideo && keepLocation) {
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
		// Validate the prepared draft before touching the network or the queue.
		if (selectedIsVideo) {
			if (!selectedFile || !videoPoster || !preparedVideoBlob) {
				stage = 'idle';
				error = 'Pick a video first.';
				return;
			}
		} else if (!preparedBlob) {
			stage = 'idle';
			error = 'Pick a photo or video first.';
			return;
		}
		// Server upload limit check: ask before sending if the request would exceed it.
		if (!ignoreLimit && !(await confirmUploadSize())) {
			stage = 'idle';
			return;
		}
		if (isOfflineNow()) {
			stage = 'uploading';
			try {
				await queueAndFinish(clientId, photoLocation);
			} catch {
				stage = 'idle';
				error = "Couldn't save that to the send queue. Try again.";
			}
			return;
		}
		try {
			stage = 'uploading';
			uploadPercent = null;
			if (!uploadedMediaId) {
				const form = new FormData();
				if (selectedIsVideo && selectedFile && videoPoster && preparedVideoBlob) {
					// Videos are already compressed to the 1080p box; the poster is the thumbnail.
					form.append(
						'file',
						new File([preparedVideoBlob], preparedVideoName || 'video.mp4', {
							type: preparedVideoMime || 'video/mp4'
						})
					);
					form.append('poster', new File([videoPoster], 'poster.jpg', { type: 'image/jpeg' }));
				} else if (preparedBlob) {
					form.append('file', new File([preparedBlob], 'upload.jpg', { type: 'image/jpeg' }));
					// Tell the server to keep the stored master compact too (1080p box, ≤ 512 KB).
					if (compressPhoto) form.append('preset', 'compact');
				}
				const uploaded = await api.upload<{ media: { id: string } }>('/api/v1/media', form, {
					onProgress: ({ percent }) => {
						uploadPercent = percent;
					}
				});
				uploadedMediaId = uploaded.media.id;
				uploadPercent = null;
			}
			stage = 'sending';
			const payload: Record<string, unknown> = {
				clientId,
				kind: 'picture',
				mediaId: uploadedMediaId,
				preview: picturePreview
			};
			if (trimmedCaption) payload.body = trimmedCaption;
			if (photoLocation) payload.location = photoLocation;
			await api.post<{ message: Message }>('/api/v1/messages', payload);
			finish();
		} catch (err) {
			if (err instanceof ApiError && err.code === 'duplicate_media') {
				// Already uploaded (by either person): the server skipped it — show who uploaded it.
				stage = 'idle';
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
			if (isTooLargeApiError(err)) {
				// The server rejected the upload as too big (limit changed / ignored anyway):
				// offer compression or an explicit retry instead of a cryptic upload error.
				stage = 'idle';
				error = null;
				uploadPercent = null;
				const choice = await tooBig.ask(
					tooBigAskFromError(err, selectedIsVideo ? 'video' : 'photo', currentUploadBytes(), true)
				);
				if (choice === 'ignore') void send(true);
				else if (choice === 'compressed') void send();
				return;
			}
			if (isQueueableSendError(err)) {
				try {
					await queueAndFinish(clientId, photoLocation);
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
</script>

<MediaTooBigDialog controller={tooBig} oncompress={increaseCompression} />

{#if sentLabel}
	<SendSuccess label={sentLabel} queued={sentQueued} onanother={sendAnother} />
{:else}
	<div class="mt-4">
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
						class="block max-h-64 w-full bg-black object-contain"
						aria-label="Preview of the video you picked"
					></video>
				{:else}
					<img src={previewUrl} alt="What you picked" class="block max-h-64 w-full object-contain" />
				{/if}
				{#if preparing}
					<div
						class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[var(--scrim)] px-6 text-sm font-semibold text-white"
						role="status"
						aria-live="polite"
					>
						<span>
							{selectedIsVideo ? 'Compressing video…' : 'Preparing photo…'}
						</span>
						{#if selectedIsVideo && preparePercent !== null}
							<UploadProgressBar
								percent={preparePercent}
								label="Compressing video"
								tone="bg-[var(--butter)]"
								readoutClass="text-white"
								testid="picture-compress"
								class="w-44"
							/>
						{/if}
					</div>
				{/if}
			</div>
			{#if stage === 'uploading' && uploadPercent !== null && !offline}
				<UploadProgressBar
					percent={uploadPercent}
					label={selectedIsVideo ? 'Uploading video' : 'Uploading photo'}
					tone={selectedIsVideo ? 'bg-[var(--sky)]' : 'bg-[var(--coral)]'}
					testid="picture-upload"
					class="mt-2.5"
				/>
			{/if}
			{#if tooBigHint}
				<p
					class="mt-2.5 rounded-[16px] border-2 border-[var(--butter)] bg-[var(--butter-soft)] px-3.5 py-2.5 text-xs font-medium leading-snug"
					data-too-big-hint
				>
					{tooBigHint}
				</p>
			{/if}
			<div class="mt-3 grid grid-cols-2 gap-2">
				<button
					type="button"
					class="btn btn-sm col-span-2"
					disabled={busy}
					onclick={() => fileInput?.click()}
				>
					<Icon name="image" size={16} /> Choose another
				</button>
				<button
					type="button"
					class="btn btn-sm btn-sky"
					disabled={busy}
					onclick={() => cameraInput?.click()}
				>
					<Icon name="camera" size={16} /> Take photo
				</button>
				<button
					type="button"
					class="btn btn-sm btn-sky"
					disabled={busy}
					onclick={() => recordInput?.click()}
				>
					<Icon name="video" size={16} /> Record video
				</button>
			</div>
			<label class="field-label mt-4" for="send-picture-caption">Caption (optional)</label>
			<input
				id="send-picture-caption"
				class="input"
				type="text"
				placeholder="say something about it…"
				maxlength={maxCaptionLength}
				value={caption}
				oninput={(event) => onCaptionInput(event.currentTarget.value)}
				disabled={busy}
			/>
			<div
				class="mt-3 flex items-center justify-between gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3"
			>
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
					disabled={busy}
				/>
			</div>
		{:else}
			<div
				class="flex flex-col items-center gap-2 rounded-[20px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] px-4 py-6 text-center"
			>
				<Pip size={96} pose="wink" soft />
				<p class="font-display text-[17px] leading-tight">Pick a photo or video to send</p>
			</div>
			<div class="mt-3 grid grid-cols-2 gap-2">
				<button type="button" class="btn col-span-2" disabled={busy} onclick={() => fileInput?.click()}>
					<Icon name="image" size={18} /> Choose photo or video
				</button>
				<button
					type="button"
					class="btn btn-sky"
					disabled={busy}
					onclick={() => cameraInput?.click()}
				>
					<Icon name="camera" size={18} /> Take photo
				</button>
				<button
					type="button"
					class="btn btn-sky"
					disabled={busy}
					onclick={() => recordInput?.click()}
				>
					<Icon name="video" size={18} /> Record video
				</button>
			</div>
		{/if}

		{#if selectedIsVideo}
			<!-- Videos are compressed to the 1080p box and have no EXIF GPS; location stays a photo-only feature. -->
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
					<p
						class="mt-1.5 text-xs leading-snug text-[var(--ink-soft)]"
						data-video-compress-hint
						aria-live="polite"
					>
						{videoCompressHint}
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
			<div
				class="mt-3 flex items-start justify-between gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3"
			>
				<div class="min-w-0">
					<p class="font-display text-[15px] leading-tight">Compress photo for sending</p>
					<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]" aria-live="polite">
						{compressHint}
					</p>
				</div>
				<Switch
					checked={compressPhoto}
					onchange={toggleCompress}
					label="Compress photo for sending"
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
						On iPhone, the photo picker only shares location when you tap Options → Include Location.
						Photos taken with the in-app camera don't include a GPS tag.
					</p>
				{/if}
			</div>
		{/if}

		{#if duplicate}
			<div
				class="mt-3 flex items-start gap-3 rounded-[18px] border-2 border-[var(--pop-border)] bg-[var(--butter-soft)] px-3.5 py-3"
				role="alert"
			>
				<span
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
					aria-hidden="true"
				>
					<Icon name="copy" size={20} />
				</span>
				<div class="min-w-0 flex-1">
					<p class="font-display text-[16px] leading-tight">{duplicate.headline}</p>
					<p class="mt-0.5 text-sm font-medium">{duplicate.sentence}</p>
					<p class="mt-1 text-xs leading-snug text-[var(--ink-soft)]">
						The same picture is already in your shared thread or history, so it wasn't uploaded again.
					</p>
					<button type="button" class="btn btn-sm mt-2" onclick={() => (duplicate = null)}>OK</button>
				</div>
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

		<button
			type="button"
			class="btn btn-primary btn-lg btn-block mt-4"
			disabled={!valid || busy}
			onclick={() => void send()}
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
	</div>
{/if}

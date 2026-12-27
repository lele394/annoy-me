<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { api, ApiError, errorMessage } from '#lib/client/api.ts';
	import {
		createVideoPoster,
		isVideoFile,
		prepareTripImage,
		readTripVideoMeta
	} from '#lib/client/images.ts';
	import { LIMITS } from '#lib/shared/constants.ts';
	import { DEFAULT_ACCENTS, resolveAccentColor } from '#lib/shared/accents.ts';
	import {
		duplicateHeadline,
		duplicateUploaderNames,
		parseDuplicateDetails
	} from '#lib/shared/duplicates.ts';
	import { imageExtension, isVideoMime, mediaCountLabel, mediaNoun, videoExtension } from '#lib/shared/media.ts';
	import {
		clampSlideWindow,
		slideWindowDown,
		slideWindowUp
	} from '#lib/shared/window.ts';
	import { formatClock, formatCoords, formatDateTime } from '#lib/client/format.ts';
	import { createVisiblePoller } from '#lib/client/poller.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import Icon from '#lib/components/Icon.svelte';
	import LikeBadges from '#lib/components/LikeBadges.svelte';
	import LikeSummary from '#lib/components/LikeSummary.svelte';
	import Pip from '#lib/components/Pip.svelte';
	import Sheet from '#lib/components/Sheet.svelte';
	import Switch from '#lib/components/Switch.svelte';
	import TripMap from '#lib/components/TripMap.svelte';
	import { likesAriaSuffix } from '#lib/shared/likes.ts';
	import { groupTripImagesByDay, tripDayLabel, tripTimeWindow } from '#lib/shared/trip-order.ts';
	import type { PhotoLocation, Role, TripDetail, TripImage, TripPhotoOrder } from '#lib/shared/types.ts';

	let me = $derived(session.me);
	let myRole = $derived<Role>(me?.user.role ?? 'owner');
	let otherRole = $derived<Role>(myRole === 'owner' ? 'partner' : 'owner');
	let otherName = $derived(me?.partner && me.partner.claimed ? me.partner.displayName : 'your person');
	let tripId = $derived(page.params.id ?? '');
	// Each person's chosen colour (Settings → Your color); defaults: owner sky, partner coral.
	let myColor = $derived(resolveAccentColor(myRole, me?.user.accentColor));
	let otherColor = $derived(
		me?.partner?.accentColor ?? resolveAccentColor(otherRole, DEFAULT_ACCENTS[otherRole])
	);

	let trip = $state<TripDetail | null>(null);
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let notFound = $state(false);
	let nowMs = $state(Date.now());

	// ---- sheets & editing
	let viewer = $state<TripImage | null>(null);
	let clusterImages = $state<TripImage[] | null>(null);
	let deletingImage = $state(false);
	let favoriting = $state(false);
	let editOpen = $state(false);
	let editTitle = $state('');
	let editNotes = $state('');
	let savingEdit = $state(false);
	let editError = $state<string | null>(null);
	let deletingTrip = $state(false);

	// ---- adding photos
	let filesInput = $state<HTMLInputElement | undefined>(undefined);
	let cameraInput = $state<HTMLInputElement | undefined>(undefined);
	let keepLocation = $state(true);
	let uploading = $state(false);
	let uploadDone = $state(0);
	let uploadTotal = $state(0);
	/** Popup after a batch: duplicate pictures that were skipped, and who already uploaded them. */
	let duplicatePopup = $state<{
		count: number;
		uploaders: Array<{ name: string; count: number }>;
	} | null>(null);

	interface PhotoMetaEntry {
		name: string;
		gps: { lat: number; lon: number } | null;
		takenAt: number | null;
		takenAtSource: 'exif' | 'file' | null;
	}

	/** Phone-side metadata report for the last batch of added photos (geotags + date-time). */
	let photoMetaReport = $state<{ entries: PhotoMetaEntry[] } | null>(null);
	let metaReportSummary = $derived.by(() => {
		const entries = photoMetaReport?.entries ?? [];
		if (entries.length === 0) return null;
		return {
			photos: entries.length,
			withGps: entries.filter((entry) => entry.gps !== null).length,
			withTakenAt: entries.filter((entry) => entry.takenAt !== null).length
		};
	});
	let showIosPickerHint = $derived.by(() => {
		if (typeof navigator === 'undefined') return false;
		const ua = navigator.userAgent || '';
		return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
	});

	let locatedImages = $derived(trip ? trip.images.filter((image) => image.location !== null) : []);
	/** Photos without GPS info in the file — listed as a count, never pinned on the map. */
	let untaggedCount = $derived(trip ? trip.images.length - locatedImages.length : 0);
	/** Per-user setting (Settings → History): oldest first (default) or newest first. */
	let photoOrder = $derived<TripPhotoOrder>(me?.config.tripPhotoOrder === 'newest' ? 'newest' : 'oldest');
	/** Time window from the first to the last dated item: "MM/YY" or "MM/YY - MM/YY". */
	let tripWindow = $derived(trip ? tripTimeWindow(trip.firstTakenAt, trip.lastTakenAt) : '');

	/** Photos grouped by the day they were taken (from each image's own date), in the chosen order. */
	let days = $derived(groupTripImagesByDay(trip?.images ?? [], photoOrder, nowMs));
	/** Same items as a flat list in display order (index 0 = top of the wall). */
	let orderedImages = $derived(days.flatMap((day) => day.items));

	// ---- sliding window: at most `timelineWindow` tiles in the DOM (50 default); scrolling to the
	// bottom renders the next `timelineStep` (25) and unloads the top 25 (in the wall's own order).
	let windowSize = $derived(me?.config.timelineWindow ?? LIMITS.timelineWindowDefault);
	let stepSize = $derived(me?.config.timelineStep ?? LIMITS.timelineStepDefault);
	let winStart = $state(0);
	let win = $derived(clampSlideWindow(winStart, orderedImages.length, windowSize));
	let visibleImages = $derived(orderedImages.slice(win.start, win.end));
	let visibleDays = $derived(groupTripImagesByDay(visibleImages, photoOrder, nowMs));
	let sliding = $state(false);
	let wallEl = $state<HTMLDivElement | undefined>(undefined);
	let rafId = 0;
	let lastScrollY = 0;
	let armedDown = true;
	let armedUp = true;

	function colorFor(role: Role): string {
		return role === myRole ? myColor : otherColor;
	}

	function isVideo(image: TripImage): boolean {
		return isVideoMime(image.media.mime);
	}

	function windowAnchor(): { key: string; top: number } | null {
		if (!wallEl) return null;
		const elements = wallEl.querySelectorAll<HTMLElement>('[data-trip-key]');
		for (const el of elements) {
			const rect = el.getBoundingClientRect();
			if (rect.bottom > 0) return { key: el.dataset.tripKey ?? '', top: rect.top };
		}
		return null;
	}

	async function restoreAnchor(anchor: { key: string; top: number } | null): Promise<void> {
		if (!anchor || !wallEl) return;
		await tick();
		const next = wallEl.querySelector<HTMLElement>(
			`[data-trip-key="${anchor.key.replace(/["\\]/g, '\\$&')}"]`
		);
		if (next) window.scrollBy(0, next.getBoundingClientRect().top - anchor.top);
	}

	async function slideDown(): Promise<void> {
		if (sliding || win.end >= orderedImages.length) return;
		sliding = true;
		try {
			const anchor = windowAnchor();
			winStart = slideWindowDown(win, orderedImages.length, stepSize, windowSize).start;
			await restoreAnchor(anchor);
		} finally {
			sliding = false;
		}
	}

	async function slideUp(): Promise<void> {
		if (sliding || win.start <= 0) return;
		sliding = true;
		try {
			const anchor = windowAnchor();
			winStart = slideWindowUp(win, orderedImages.length, stepSize, windowSize).start;
			await restoreAnchor(anchor);
		} finally {
			sliding = false;
		}
	}

	function onWallScroll(): void {
		if (rafId) return;
		rafId = requestAnimationFrame(() => {
			rafId = 0;
			const y = window.scrollY;
			const dy = y - lastScrollY;
			lastScrollY = y;
			if (dy > 2) {
				armedDown = true;
				armedUp = false;
			} else if (dy < -2) {
				armedUp = true;
				armedDown = false;
			}
			// Don't shift the wall behind an open sheet or while uploading.
			if (viewer || clusterImages || editOpen || uploading) return;
			const doc = document.documentElement;
			const atBottom = y + window.innerHeight >= doc.scrollHeight - 160;
			const atTop = y <= 140;
			if (atBottom && armedDown && !sliding && win.end < orderedImages.length) {
				armedDown = false;
				void slideDown();
			} else if (atTop && armedUp && !sliding && win.start > 0) {
				armedUp = false;
				void slideUp();
			}
		});
	}

	function lowerNameOf(role: Role): string {
		return role === myRole ? 'you' : otherName;
	}

	function nameOf(role: Role): string {
		return role === myRole ? 'You' : otherName;
	}

	function shortDate(iso: string): string {
		const date = new Date(iso);
		if (Number.isNaN(date.getTime())) return '';
		return date.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
	}

	/** "Today" / "Sat, Dec 27" from the photo's own date; "date unknown" when it has none. */
	function takenLabel(image: TripImage): string {
		if (!image.takenAt) return 'date unknown';
		const ms = Date.parse(image.takenAt);
		return Number.isFinite(ms) ? tripDayLabel(ms, nowMs) : 'date unknown';
	}

	/** "Sat, Dec 27, 2026 · 2:30 PM" from the photo's own date; "Date unknown" when it has none. */
	function takenFull(image: TripImage): string {
		if (!image.takenAt) return 'Date unknown';
		const date = new Date(image.takenAt);
		if (Number.isNaN(date.getTime())) return 'Date unknown';
		const day = date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
		return `${day} · ${formatClock(image.takenAt)}`;
	}

	function mapUrlFor(location: PhotoLocation): string {
		return `https://www.openstreetmap.org/?mlat=${location.lat.toFixed(6)}&mlon=${location.lon.toFixed(6)}#map=16/${location.lat.toFixed(5)}/${location.lon.toFixed(5)}`;
	}

	// ---- loading / refreshing
	async function load(initial = true) {
		if (!navigator.onLine || session.readOnly) {
			if (initial) {
				loadError = "You're offline — trips need a connection.";
				loading = false;
			}
			return;
		}
		try {
			const res = await api.get<{ trip: TripDetail }>(`/api/v1/trips/${encodeURIComponent(tripId)}`);
			// Only anchor when the window was scrolled away from the top (at the top, new items should show).
			const anchorId =
				trip && trip.id === res.trip.id && win.start > 0 ? (orderedImages[win.start]?.id ?? null) : null;
			trip = res.trip;
			notFound = false;
			loadError = null;
			nowMs = Date.now();
			// Keep the visible window on the same first photo when items were added/removed elsewhere.
			const nextOrdered = groupTripImagesByDay(res.trip.images, photoOrder, nowMs).flatMap(
				(day) => day.items
			);
			if (anchorId) {
				const idx = nextOrdered.findIndex((image) => image.id === anchorId);
				if (idx >= 0) winStart = idx;
			}
			winStart = clampSlideWindow(winStart, nextOrdered.length, windowSize).start;
			// Keep an open photo sheet in sync (or close it if the photo was deleted elsewhere).
			if (viewer) viewer = res.trip.images.find((image) => image.id === viewer?.id) ?? null;
			if (clusterImages) {
				const ids = new Set(clusterImages.map((image) => image.id));
				const fresh = res.trip.images.filter((image) => ids.has(image.id));
				clusterImages = fresh.length > 0 ? fresh : null;
			}
		} catch (err) {
			if (err instanceof ApiError && err.status === 404) {
				notFound = true;
				trip = null;
			} else if (initial && !trip) {
				loadError = errorMessage(err, "Couldn't load this trip.");
			}
		} finally {
			loading = false;
		}
	}

	onMount(() => {
		const onOnline = () => void load(!trip);
		window.addEventListener('online', onOnline);
		window.addEventListener('scroll', onWallScroll, { passive: true });
		lastScrollY = window.scrollY;
		const poller = createVisiblePoller(() => void load(false), 30_000);
		const ticker = window.setInterval(() => (nowMs = Date.now()), 15_000);
		void (async () => {
			await load(true);
			poller.start();
		})();
		return () => {
			poller.stop();
			clearInterval(ticker);
			if (rafId) cancelAnimationFrame(rafId);
			window.removeEventListener('online', onOnline);
			window.removeEventListener('scroll', onWallScroll);
		};
	});

	// ---- editing the trip (name + notes; owner(s) only)
	function openEdit() {
		if (!trip) return;
		editTitle = trip.title;
		editNotes = trip.notes;
		editError = null;
		editOpen = true;
	}

	async function saveEdit(event: SubmitEvent) {
		event.preventDefault();
		if (savingEdit || !trip) return;
		const title = editTitle.trim();
		if (!title) {
			editError = 'Give your trip a name first.';
			return;
		}
		savingEdit = true;
		editError = null;
		try {
			const res = await api.patch<{ trip: TripDetail }>(`/api/v1/trips/${trip.id}`, {
				title,
				notes: editNotes
			});
			trip = res.trip;
			editOpen = false;
			toasts.show('Trip saved', 'success');
		} catch (err) {
			editError = errorMessage(err, "Couldn't save the trip.");
		} finally {
			savingEdit = false;
		}
	}

	async function deleteTrip() {
		if (!trip || deletingTrip) return;
		const count = trip.images.length;
		const message = `Delete "${trip.title}"? ${count > 0 ? `Its ${mediaCountLabel(count, trip.videoCount)} will be removed for both of you. ` : ''}This can't be undone.`;
		if (!window.confirm(message)) return;
		deletingTrip = true;
		try {
			await api.del(`/api/v1/trips/${trip.id}`);
			toasts.show('Trip deleted');
			await goto('/history?tab=trips', { replace: true });
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't delete that trip."), 'error');
			deletingTrip = false;
		}
	}

	// ---- photos: add a batch (each photo's own EXIF GPS + capture date; never the device's
	// current location or time; toggle off = no location saved)
	async function onFilesChosen(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		input.value = '';
		if (files.length === 0) return;
		await addFiles(files);
	}

	async function addFiles(files: File[]) {
		if (!trip || uploading || !trip.canEdit) return;
		const tripRef = trip.id;
		const maxBytes = me?.config.maxUploadBytes ?? 12 * 1024 * 1024;
		uploading = true;
		uploadDone = 0;
		uploadTotal = files.length;
		photoMetaReport = null;
		const metaEntries: PhotoMetaEntry[] = [];
		let added = 0;
		let addedVideos = 0;
		let failed = 0;
		let duplicates = 0;
		const duplicateCounts = new Map<string, number>();
		let firstError = '';
		try {
			for (const file of files) {
				try {
					if (isVideoFile(file)) {
						// Videos keep the original bytes; a poster frame is grabbed from the video in
						// the browser. No location (browsers cannot read video GPS tags) and the date
						// comes from the MP4/QuickTime header, else the file's own date — never "now".
						if (file.size > LIMITS.maxVideoUploadBytes) {
							const mb = Math.round(LIMITS.maxVideoUploadBytes / (1024 * 1024));
							throw new ApiError(400, 'validation_error', `That video is too large (max ${mb} MB).`);
						}
						const meta = await readTripVideoMeta(file);
						let poster;
						try {
							poster = await createVideoPoster(file);
						} catch {
							throw new ApiError(400, 'validation_error', "Couldn't read that video — try another one (MP4, MOV or WebM).");
						}
						const form = new FormData();
						form.append('file', new File([file], file.name || 'video.mp4', { type: file.type || 'video/mp4' }));
						form.append('poster', new File([poster.blob], 'poster.jpg', { type: 'image/jpeg' }));
						const uploaded = await api.upload<{ media: { id: string } }>('/api/v1/media', form);
						const payload: Record<string, unknown> = {
							mediaId: uploaded.media.id,
							takenAt: meta.takenAt !== null ? new Date(meta.takenAt).toISOString() : null
						};
						await api.post<{ image: TripImage }>(`/api/v1/trips/${tripRef}/images`, payload);
						added += 1;
						addedVideos += 1;
						continue;
					}
					// Photos: read the image's own metadata from the original file, downscale to JPEG
					// and re-attach its EXIF to that JPEG (so the stored/served file keeps its tags).
					// With the location switch OFF the EXIF stays but its GPS tags are removed.
					const prepared = await prepareTripImage(file, { maxBytes, keepLocation });
					const meta = prepared.meta;
					const blob = prepared.blob;
					// Phone-extracted metadata (geotag + capture date) is sent as separate JSON fields
					// below — location and takenAt do not depend on EXIF surviving inside the image bytes.
					let location: PhotoLocation | null = null;
					if (keepLocation && meta.gps) {
						location = { lat: meta.gps.lat, lon: meta.gps.lon, accuracyM: null, source: 'exif' };
					}
					const form = new FormData();
					form.append('file', new File([blob], 'upload.jpg', { type: 'image/jpeg' }));
					const uploaded = await api.upload<{ media: { id: string } }>('/api/v1/media', form);
					const payload: Record<string, unknown> = {
						mediaId: uploaded.media.id,
						// The photo's own capture date (EXIF, else the file's date); null when unknown.
						takenAt: meta.takenAt !== null ? new Date(meta.takenAt).toISOString() : null
					};
					if (location) payload.location = location;
					await api.post<{ image: TripImage }>(`/api/v1/trips/${tripRef}/images`, payload);
					added += 1;
					metaEntries.push({
						name: file.name || 'photo',
						gps: meta.gps,
						takenAt: meta.takenAt,
						takenAtSource: meta.takenAtSource
					});
				} catch (err) {
					if (err instanceof ApiError && err.code === 'duplicate_media') {
						// Same picture already uploaded (by either person): skip it and remember who did.
						duplicates += 1;
						const details = parseDuplicateDetails(err.details);
						if (details) {
							for (const name of duplicateUploaderNames(details, myRole)) {
								duplicateCounts.set(name, (duplicateCounts.get(name) ?? 0) + 1);
							}
						}
					} else {
						failed += 1;
						if (failed === 1) firstError = errorMessage(err, "Couldn't add that file.");
					}
				} finally {
					uploadDone += 1;
				}
			}
		} finally {
			uploading = false;
		}
		if (metaEntries.length > 0) photoMetaReport = { entries: metaEntries };
		if (added > 0) await load(false);
		if (duplicates > 0) {
			duplicatePopup = {
				count: duplicates,
				uploaders: [...duplicateCounts.entries()]
					.map(([name, count]) => ({ name, count }))
					.sort((a, b) => b.count - a.count)
			};
		}
		const addedPhotos = added - addedVideos;
		const addedLabel =
			added === 1
				? addedVideos === 1
					? 'Video added'
					: 'Photo added'
				: addedVideos === 0
					? `${added} photos added`
					: addedPhotos === 0
						? `${added} videos added`
						: `${added} photos & videos added`;
		if (added > 0 && failed === 0 && duplicates === 0) {
			toasts.show(addedLabel, 'success');
		} else if (added > 0 && failed > 0) {
			toasts.show(
				`Added ${added} — ${failed} failed${duplicates > 0 ? `, ${duplicates} duplicate${duplicates === 1 ? '' : 's'} skipped` : ''}`,
				'error'
			);
		} else if (added > 0 && duplicates > 0) {
			toasts.show(`${addedLabel} — ${duplicates} duplicate${duplicates === 1 ? '' : 's'} skipped`, 'success');
		} else if (failed > 0) {
			toasts.show(firstError || "Couldn't add those files.", 'error');
		}
	}

	// ---- hearting one photo or video (shared favorite)
	async function toggleFavorite(image: TripImage) {
		if (!trip || favoriting) return;
		if (!navigator.onLine || session.readOnly) {
			toasts.show("You're offline — favorites need a connection.", 'error');
			return;
		}
		favoriting = true;
		try {
			const res = await api.patch<{ image: TripImage }>(
				`/api/v1/trips/${trip.id}/images/${image.id}/favorite`,
				{ favorite: !image.favorite }
			);
			trip = {
				...trip,
				images: trip.images.map((item) => (item.id === res.image.id ? res.image : item))
			};
			if (viewer?.id === res.image.id) viewer = res.image;
			if (clusterImages) {
				clusterImages = clusterImages.map((item) => (item.id === res.image.id ? res.image : item));
			}
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't update that favorite."), 'error');
		} finally {
			favoriting = false;
		}
	}

	// ---- deleting one item (photo or video)
	async function deleteImage(image: TripImage) {
		if (!trip || deletingImage) return;
		if (!window.confirm(`Delete this ${mediaNoun(image.media.mime)} from the trip for good?`)) return;
		deletingImage = true;
		try {
			await api.del(`/api/v1/trips/${trip.id}/images/${image.id}`);
			viewer = null;
			toasts.show('Photo deleted');
			await load(false);
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't delete that photo."), 'error');
		} finally {
			deletingImage = false;
		}
	}
</script>

<svelte:head>
	<title>{trip ? `${trip.title} · Trips` : 'Trip'} · Annoy Me</title>
</svelte:head>

<main class="screen page-pad">
	<a href="/history?tab=trips" class="link-quiet mb-3 inline-flex items-center gap-1.5 text-sm">
		<Icon name="chevron-left" size={16} /> Trips
	</a>

	{#if loading && !trip}
		<div class="space-y-4">
			<div class="skeleton h-8 w-2/3"></div>
			<div class="skeleton h-5 w-1/2"></div>
			<div class="skeleton h-[300px] w-full !rounded-[22px]"></div>
			<div class="skeleton h-28 w-full !rounded-[24px]"></div>
		</div>
	{:else if notFound}
		<div class="card-pop mt-6 flex flex-col items-center px-6 py-8 text-center">
			<Pip size={112} pose="sleepy" soft />
			<h1 class="mt-2 text-[24px] leading-tight">Trip not found</h1>
			<p class="mt-1 max-w-[280px] text-sm leading-relaxed text-[var(--ink-soft)]">
				It may have been deleted. Head back to your trips to see what's still around.
			</p>
			<a class="btn btn-primary mt-4" href="/history?tab=trips"><Icon name="suitcase" size={18} /> All trips</a>
		</div>
	{:else if loadError && !trip}
		<div class="card-pop mt-6 p-5">
			<div class="flex items-center gap-3">
				<Pip size={64} pose="sleepy" soft />
				<div>
					<p class="font-display text-[17px] leading-tight">Couldn't load this trip</p>
					<p class="text-sm text-[var(--ink-soft)]">{loadError}</p>
				</div>
			</div>
			<button type="button" class="btn btn-sm mt-4" onclick={() => load(true)}>
				<Icon name="refresh" size={16} /> Try again
			</button>
		</div>
	{:else if trip}
		<header>
			<div class="flex items-start justify-between gap-3">
				<div class="min-w-0">
					<p class="eyebrow">{trip.kind === 'duo' ? 'duo trip' : 'personal trip'}</p>
					<h1 class="mt-1 break-words text-[30px] leading-[1.05]">{trip.title}</h1>
				</div>
				{#if trip.canEdit}
					<button
						type="button"
						class="icon-btn card-pop-sm mt-1 !h-11 !w-11 shrink-0"
						aria-label="Edit trip name and notes"
						onclick={openEdit}
					>
						<Icon name="pencil" size={19} />
					</button>
				{/if}
			</div>
			<div class="mt-2.5 flex flex-wrap items-center gap-1.5">
				<span class="pill {trip.kind === 'duo' ? 'pill-coral' : 'pill-sky'}">
					<Icon name={trip.kind === 'duo' ? 'users' : 'user'} size={13} />
					{trip.kind === 'duo' ? 'Duo' : 'Personal'}
				</span>
				<span class="pill pill-soft">
					<Icon name="image" size={13} /> {mediaCountLabel(trip.imageCount, trip.videoCount)}
				</span>
				{#if tripWindow}
					<span class="pill pill-soft" aria-label={`Trip time window: ${tripWindow}`}>
						<Icon name="clock" size={13} /> {tripWindow}
					</span>
				{/if}
				<span class="text-xs text-[var(--ink-soft)]">
					{trip.createdBy === myRole ? 'made by you' : `made by ${otherName}`} · {shortDate(trip.createdAt)}
				</span>
			</div>
		</header>

		<!-- Map: every geolocated photo, grouped by spot -->
		{#if locatedImages.length > 0}
			<section class="mt-5" aria-label="Trip map">
				<div class="relative isolate h-[320px]">
					<TripMap
						images={trip.images}
						onselect={(image) => (viewer = image)}
						oncluster={(images) => (clusterImages = images)}
					/>
				</div>
				<p class="mt-2 text-center text-[11px] leading-relaxed text-[var(--ink-soft)]">
					Map data © OpenStreetMap contributors · Tiles by OpenFreeMap · {locatedImages.length} of {trip.images.length}
					item{trip.images.length === 1 ? '' : 's'} on the map
				</p>
				<p class="mt-1 text-center text-xs text-[var(--ink-soft)]">
					Tap a pin to see its photo — pins with a number hold several photos taken at the same spot.
				</p>
				{#if untaggedCount > 0}
					<p
						class="mx-auto mt-2.5 flex w-fit items-center gap-1.5 rounded-full border-2 border-dashed border-[var(--hairline)] px-3 py-1 text-xs font-medium text-[var(--ink-soft)]"
					>
						<Icon name="image" size={13} />
						{untaggedCount} image{untaggedCount === 1 ? '' : 's'} with no geo-tag
					</p>
				{/if}
			</section>
		{:else if trip.images.length > 0}
			<div
				class="mt-5 rounded-[18px] border-2 border-dashed border-[var(--hairline)] px-4 py-3.5 text-center"
			>
				<p class="font-display text-[15px] leading-tight">
					{trip.images.length} image{trip.images.length === 1 ? '' : 's'} with no geo-tag
				</p>
				<p class="mt-1 text-xs leading-relaxed text-[var(--ink-soft)]">
					Pins come only from each photo's own GPS info, never from where you are when uploading — and videos don't
					carry a usable geo-tag — so there's nothing on the map.
				</p>
			</div>
		{/if}

		<!-- Notes -->
		<section class="card mt-5 overflow-hidden" aria-labelledby="trip-notes-heading">
			<div class="flex items-center justify-between gap-3 border-b-2 border-dashed border-[var(--hairline)] px-4 py-3.5">
				<h2 id="trip-notes-heading" class="font-display text-[19px]">What happened</h2>
				{#if trip.canEdit}
					<button type="button" class="btn btn-sm btn-quiet" onclick={openEdit}>
						<Icon name="pencil" size={15} /> Edit
					</button>
				{/if}
			</div>
			<div class="px-4 py-4">
				{#if trip.notes.trim()}
					<p class="whitespace-pre-wrap break-words text-[15px] leading-relaxed">{trip.notes}</p>
				{:else}
					<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
						{trip.canEdit
							? 'Nothing written yet — tap Edit and jot down what you did on this trip.'
							: 'No notes yet.'}
					</p>
				{/if}
				{#if !trip.canEdit}
					<p class="mt-3 flex items-start gap-1.5 text-xs leading-snug text-[var(--ink-soft)]">
						<Icon name="lock" size={13} class="mt-0.5 shrink-0" />
						This is a personal trip — only {otherName} can edit it or add photos.
					</p>
				{/if}
			</div>
		</section>

		<!-- Photos & videos -->
		<section class="mt-6" aria-labelledby="trip-photos-heading">
			<div class="flex flex-wrap items-end justify-between gap-2">
				<div>
					<h2 id="trip-photos-heading" class="text-[24px] leading-none">Photos &amp; videos</h2>
					<p class="mt-1.5 text-sm text-[var(--ink-soft)]">
						{#if trip.kind === 'duo'}
							Both of you can add photos and videos to this duo trip.
						{:else if trip.canEdit}
							Only you can add photos and videos to this personal trip.
						{:else}
							Personal trip — only {otherName} can add photos and videos.
						{/if}
					</p>
				</div>
			</div>

			{#if trip.canEdit}
				<input
					bind:this={filesInput}
					type="file"
					accept="image/*,video/*"
					multiple
					class="sr-only"
					tabindex="-1"
					aria-hidden="true"
					onchange={onFilesChosen}
				/>
				<input
					bind:this={cameraInput}
					type="file"
					accept="image/*,video/*"
					capture="environment"
					class="sr-only"
					tabindex="-1"
					aria-hidden="true"
					onchange={onFilesChosen}
				/>
				<div class="mt-3 flex gap-2">
					<button
						type="button"
						class="btn btn-sm btn-primary flex-1"
						disabled={uploading}
						onclick={() => filesInput?.click()}
					>
						{#if uploading}
							<span
								class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
								aria-hidden="true"
							></span>
							Adding {uploadDone}/{uploadTotal}…
						{:else}
							<Icon name="image" size={16} /> Add photos &amp; videos
						{/if}
					</button>
					<button
						type="button"
						class="btn btn-sm btn-sky"
						disabled={uploading}
						onclick={() => cameraInput?.click()}
					>
						<Icon name="camera" size={16} /> Take photo
					</button>
				</div>
				<div
					class="mt-2.5 flex items-start justify-between gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--card)] px-3.5 py-3"
				>
					<div class="min-w-0">
						<p class="font-display text-[15px] leading-tight">Save location with these photos</p>
						<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
							From each photo's own GPS tags when the file has them — never your current location. Videos stay off
							the map. Off = no location saved.
						</p>
					</div>
					<Switch
						checked={keepLocation}
						onchange={(next) => (keepLocation = next)}
						label="Save location with these photos"
						tone="sky"
						disabled={uploading}
					/>
				</div>
				{#if uploading}
					<p class="mt-2 text-center text-xs text-[var(--ink-soft)]" role="status" aria-live="polite">
						Adding {Math.min(uploadDone + 1, uploadTotal)} of {uploadTotal}… keep this screen open.
					</p>
				{/if}
				{#if photoMetaReport && metaReportSummary}
					<div
						class="mt-3 rounded-[18px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] px-3.5 py-3 text-xs leading-relaxed"
						role="status"
						aria-live="polite"
					>
						<div class="flex items-center justify-between gap-2">
							<p class="eyebrow text-[10px]">Read on this phone</p>
							<button
								type="button"
								class="link-quiet text-[11px]"
								onclick={() => (photoMetaReport = null)}
							>
								Hide
							</button>
						</div>
						<p class="mt-1 font-display text-[15px] leading-tight">
							{#if metaReportSummary.withGps === metaReportSummary.photos}
								{metaReportSummary.photos === 1
									? 'Geotag found in this photo'
									: `Geotags found in all ${metaReportSummary.photos} photos`}
							{:else if metaReportSummary.withGps > 0}
								Geotag found in {metaReportSummary.withGps} of {metaReportSummary.photos} photos
							{:else}
								{metaReportSummary.photos === 1
									? 'No geotag found in this photo'
									: `No geotags found in these ${metaReportSummary.photos} photos`}
							{/if}
						</p>
						<p class="mt-0.5 text-[var(--ink-soft)]">
							Date-time found in {metaReportSummary.withTakenAt} of {metaReportSummary.photos}
							{metaReportSummary.photos === 1 ? 'photo' : 'photos'}. This metadata is read locally from the
							original file and sent separately from the image.
						</p>
						<ul class="mt-2 space-y-1">
							{#each photoMetaReport.entries.slice(0, 6) as entry, index (index)}
								<li class="flex flex-wrap gap-x-1.5">
									<span class="font-semibold">{entry.name}</span>
									<span class="text-[var(--ink-soft)]">
										{#if entry.gps}
											geotag {formatCoords(entry.gps.lat, entry.gps.lon)}
										{:else}
											no geotag
										{/if}
										·
										{#if entry.takenAt !== null}
											{formatDateTime(new Date(entry.takenAt).toISOString())}{#if entry.takenAtSource === 'file'}{' '}
												(file date){/if}
										{:else}
											no date-time
										{/if}
									</span>
								</li>
							{/each}
							{#if photoMetaReport.entries.length > 6}
								<li class="text-[var(--ink-soft)]">+{photoMetaReport.entries.length - 6} more…</li>
							{/if}
						</ul>
						{#if showIosPickerHint && metaReportSummary.withGps < metaReportSummary.photos}
							<p class="mt-2 text-[var(--ink-soft)]">
								On iPhone, the photo picker only shares location when you tap Options → Include Location. Photos
								taken with the in-app camera don't include a GPS tag.
							</p>
						{/if}
					</div>
				{/if}
			{/if}

			{#if trip.images.length === 0}
				<div class="card-pop mt-4 flex flex-col items-center px-6 py-8 text-center">
					<Pip size={104} pose="wink" soft />
					<h3 class="mt-2 text-[21px] leading-tight">No photos or videos in this trip yet</h3>
					<p class="mt-1 max-w-[270px] text-sm leading-relaxed text-[var(--ink-soft)]">
						{trip.canEdit
							? 'Add the first one — photos with GPS info in the file show up as pins on the map; videos and the rest join the wall by the day they were taken.'
							: 'Nothing here yet. Check back later.'}
					</p>
				</div>
			{:else}
				<div bind:this={wallEl}>
				{#if orderedImages.length > windowSize}
					<p
						class="mt-3 text-center text-[11px] leading-relaxed text-[var(--ink-soft)]"
						role="status"
						aria-live="polite"
					>
						Showing {win.start + 1}–{win.end} of {orderedImages.length} · scroll for the next {stepSize} (the top
						{stepSize} unload)
					</p>
				{/if}
				{#each visibleDays as day (day.key)}
					<section class="mt-5" aria-label={day.label}>
						<h3 class="eyebrow mb-2.5 px-1">{day.label}</h3>
						<div class="grid grid-cols-3 gap-2 min-[520px]:grid-cols-4">
							{#each day.items as image (image.id)}
								<button
									type="button"
									data-trip-key={image.id}
									onclick={() => (viewer = image)}
									class="relative aspect-square overflow-hidden rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[2px_2px_0_0_var(--pop-shadow)] transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
									aria-label={`Open ${mediaNoun(image.media.mime)} taken ${takenLabel(image)} — added by ${lowerNameOf(image.addedBy)}${likesAriaSuffix(image.likes, myRole, otherName)}`}
								>
									<img src={image.media.thumbUrl} alt="" class="h-full w-full object-cover" loading="lazy" />
									{#if (image.likes?.owner || image.likes?.partner)}
										<span class="absolute left-1.5 top-1.5">
											<LikeBadges
												likes={image.likes}
												viewerRole={myRole}
												{otherName}
												{myColor}
												{otherColor}
											/>
										</span>
									{/if}
									{#if isVideo(image)}
										<span class="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
											<span
												class="flex h-9 w-9 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--card)]/90 text-[var(--ink)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
											>
												<Icon name="play" size={16} />
											</span>
										</span>
									{/if}
									{#if trip.kind === 'duo'}
										<span
											class="absolute right-1.5 top-1.5 h-3 w-3 rounded-full border-2 border-[var(--pop-border)]"
											style="background: {colorFor(image.addedBy)};"
											title={`Added by ${lowerNameOf(image.addedBy)}`}
										></span>
									{/if}
									{#if image.location}
										<span
											class="absolute bottom-1.5 left-1.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--card)] text-[var(--ink)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
											aria-hidden="true"
										>
											<Icon name="map-pin" size={13} />
										</span>
									{/if}
								</button>
							{/each}
						</div>
					</section>
				{/each}
				</div>
			{/if}
		</section>

		{#if trip.canEdit}
			<div class="mt-8 flex items-center justify-between gap-3 rounded-[20px] border-2 border-dashed border-[var(--hairline)] px-4 py-3.5">
				<p class="text-xs leading-relaxed text-[var(--ink-soft)]">
					Deleting the trip removes its photos for both of you. Gone for good.
				</p>
				<button
					type="button"
					class="btn btn-danger btn-sm shrink-0"
					disabled={deletingTrip}
					onclick={deleteTrip}
				>
					<Icon name="trash" size={15} /> {deletingTrip ? 'Deleting…' : 'Delete trip'}
				</button>
			</div>
		{/if}

		<p class="mt-8 text-center text-xs text-[var(--ink-soft)]">made for two · self-hosted with love</p>
	{/if}
</main>

<!-- Edit name + notes (owner(s) only; notes have no length limit) -->
<Sheet open={editOpen} title="Edit trip" onclose={() => { if (!savingEdit) editOpen = false; }}>
	{#if trip}
		<form onsubmit={saveEdit} class="space-y-4">
			<div>
				<label class="field-label" for="trip-edit-title">Trip name</label>
				<input
					id="trip-edit-title"
					class="input"
					type="text"
					maxlength="80"
					value={editTitle}
					oninput={(event) => (editTitle = event.currentTarget.value)}
					disabled={savingEdit}
				/>
			</div>
			<div>
				<label class="field-label" for="trip-edit-notes">What happened</label>
				<textarea
					id="trip-edit-notes"
					class="input textarea min-h-[180px]"
					rows="8"
					placeholder="Where you went, what you did, what you'd remember…"
					value={editNotes}
					oninput={(event) => (editNotes = event.currentTarget.value)}
					disabled={savingEdit}
				></textarea>
				<p class="mt-1.5 text-xs leading-relaxed text-[var(--ink-soft)]">
					No length limit — write as much as you like.
					{trip.kind === 'duo' ? 'Both of you can edit this trip.' : 'Only you can edit this personal trip.'}
				</p>
			</div>
			{#if editError}
				<p
					class="rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
					role="alert"
				>
					{editError}
				</p>
			{/if}
			<button type="submit" class="btn btn-primary btn-lg btn-block" disabled={savingEdit || !editTitle.trim()}>
				{#if savingEdit}
					<span
						class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
						aria-hidden="true"
					></span>
					Saving…
				{:else}
					<Icon name="check" size={18} /> Save changes
				{/if}
			</button>
		</form>
	{/if}
</Sheet>

<!-- Photos taken at the same spot (cluster pin) -->
<Sheet
	open={clusterImages !== null}
	title="Photos here"
	onclose={() => (clusterImages = null)}
>
	{#if clusterImages}
		<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
			{clusterImages.length} photos taken at (roughly) the same spot. Tap one to open it.
		</p>
		<div class="mt-3 grid grid-cols-3 gap-2">
			{#each clusterImages as image (image.id)}
				<button
					type="button"
					onclick={() => {
						clusterImages = null;
						viewer = image;
					}}
					class="relative aspect-square overflow-hidden rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[2px_2px_0_0_var(--pop-shadow)] transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
					aria-label={`Open ${mediaNoun(image.media.mime)} taken ${takenLabel(image)} — added by ${lowerNameOf(image.addedBy)}`}
				>
					<img src={image.media.thumbUrl} alt="" class="h-full w-full object-cover" loading="lazy" />
					{#if isVideo(image)}
						<span class="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
							<span
								class="flex h-8 w-8 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--card)]/90 text-[var(--ink)]"
							>
								<Icon name="play" size={14} />
							</span>
						</span>
					{/if}
				</button>
			{/each}
		</div>
	{/if}
</Sheet>

<!-- One photo or video -->
<Sheet open={viewer !== null} title={viewer && isVideo(viewer) ? 'Video' : 'Photo'} onclose={() => (viewer = null)}>
	{#if viewer && trip}
		<div class="space-y-4">
			<div class="flex items-center gap-3">
				<span
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				>
					<Icon name={isVideo(viewer) ? 'play' : 'image'} size={18} />
				</span>
				<div class="min-w-0">
					<p class="truncate font-display text-lg leading-tight">{trip.title}</p>
					<p class="flex items-center gap-1.5 text-xs text-[var(--ink-soft)]">
						<span
							class="h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--pop-border)]"
							style="background: {colorFor(viewer.addedBy)};"
							aria-hidden="true"
						></span>
						added by {lowerNameOf(viewer.addedBy)}
					</p>
					<p class="text-xs text-[var(--ink-soft)]">
						{#if viewer.takenAt}
							Taken {takenFull(viewer)}
						{:else}
							Date unknown
						{/if}
					</p>
				</div>
			</div>

			{#if isVideo(viewer)}
				<figure
					class="overflow-hidden rounded-[20px] border-2 border-[var(--pop-border)] bg-black shadow-[3px_3px_0_0_var(--pop-shadow)]"
				>
					<!-- svelte-ignore a11y_media_has_caption -->
					<video
						src={viewer.media.fullUrl}
						poster={viewer.media.thumbUrl}
						controls
						playsinline
						preload="metadata"
						class="block max-h-[58dvh] w-full bg-black object-contain"
					></video>
				</figure>
			{:else}
				<figure
					class="overflow-hidden rounded-[20px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[3px_3px_0_0_var(--pop-shadow)]"
				>
					<img
						src={viewer.media.fullUrl}
						alt={`Photo from ${trip.title}`}
						class="block max-h-[58dvh] w-full object-contain"
					/>
				</figure>
			{/if}

			{#if viewer.location}
				<div class="flex items-center gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--paper)] px-3.5 py-3">
					<span
						class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
					>
						<Icon name="map-pin" size={19} />
					</span>
					<div class="min-w-0 flex-1">
						<p class="eyebrow text-[10px]">Saved location</p>
						<p class="font-display text-[16px] leading-tight">
							{formatCoords(viewer.location.lat, viewer.location.lon)}
						</p>
						<p class="text-xs text-[var(--ink-soft)]">From the photo's own GPS tags</p>
					</div>
					<a
						class="btn btn-sm btn-sky shrink-0"
						href={mapUrlFor(viewer.location)}
						target="_blank"
						rel="noopener noreferrer"
						aria-label="Open this location in OpenStreetMap"
					>
						Map ↗
					</a>
				</div>
			{:else}
				<p class="text-xs text-[var(--ink-soft)]">
					This {mediaNoun(viewer.media.mime)} has no geo-tag — it stays off the map.
				</p>
			{/if}

			<LikeSummary likes={viewer.likes} viewerRole={myRole} {otherName} {myColor} {otherColor} />

			<div class="flex flex-wrap items-center gap-2">
				<button
					type="button"
					class="btn btn-sm {viewer.favorite ? 'btn-coral' : ''}"
					aria-pressed={viewer.favorite}
					aria-label={viewer.favorite ? 'Remove your like' : 'Like this'}
					disabled={favoriting}
					onclick={() => {
						if (viewer) void toggleFavorite(viewer);
					}}
				>
					<Icon name="heart" size={16} />
					{favoriting ? 'Saving…' : viewer.favorite ? 'Favorited' : 'Favorite'}
				</button>
				<a
					class="btn btn-sm"
					href={viewer.media.originalUrl}
					download={`trip-${trip.id}-${viewer.id}.${isVideo(viewer) ? videoExtension(viewer.media.mime) : imageExtension(viewer.media.mime)}`}
					rel="noopener"
				>
					<Icon name="download" size={16} /> Save {mediaNoun(viewer.media.mime)}
				</a>
			</div>

			{#if trip.canEdit}
				<div class="flex items-center justify-between gap-3 border-t-2 border-dashed border-[var(--hairline)] pt-4">
					<p class="text-xs text-[var(--ink-soft)]">Gone for good once deleted.</p>
					<button
						type="button"
						class="btn btn-danger btn-sm"
						disabled={deletingImage}
						onclick={() => {
							if (viewer) void deleteImage(viewer);
						}}
					>
						<Icon name="trash" size={16} /> {deletingImage ? 'Deleting…' : 'Delete'}
					</button>
				</div>
			{/if}
		</div>
	{/if}
</Sheet>

<!-- Duplicate images found during an upload batch -->
<Sheet
	open={duplicatePopup !== null}
	title={duplicatePopup?.count === 1 ? 'Duplicate image skipped' : 'Duplicate images skipped'}
	onclose={() => (duplicatePopup = null)}
>
	{#if duplicatePopup}
		<div class="space-y-3">
			<div class="flex items-center gap-3">
				<span
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				>
					<Icon name="copy" size={20} />
				</span>
				<p class="font-display text-[19px] leading-tight">{duplicateHeadline(duplicatePopup.count)}</p>
			</div>
			{#if duplicatePopup.uploaders.length > 0}
				<ul class="space-y-1.5">
					{#each duplicatePopup.uploaders as uploader (uploader.name)}
						<li
							class="flex items-center justify-between gap-3 rounded-[14px] border-2 border-[var(--hairline)] bg-[var(--paper)] px-3.5 py-2.5 text-sm"
						>
							<span>Already uploaded by <span class="font-semibold">{uploader.name}</span></span>
							<span class="pill pill-soft !px-2 !py-0.5 !text-[11px]">{uploader.count}</span>
						</li>
					{/each}
				</ul>
			{/if}
			<p class="text-xs leading-relaxed text-[var(--ink-soft)]">
				The same picture{duplicatePopup.count === 1 ? ' is' : 's are'} already saved in your shared history or trips, so
				{duplicatePopup.count === 1 ? 'it was' : 'they were'} not uploaded again.
			</p>
			<button type="button" class="btn btn-primary btn-block" onclick={() => (duplicatePopup = null)}>OK</button>
		</div>
	{/if}
</Sheet>

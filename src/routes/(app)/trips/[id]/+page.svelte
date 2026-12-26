<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { api, ApiError, errorMessage } from '#lib/client/api.ts';
	import { currentDeviceLocation, downscaleImage, readExifGps } from '#lib/client/images.ts';
	import { dayLabel, formatClock, formatCoords, timeAgo } from '#lib/client/format.ts';
	import { createVisiblePoller } from '#lib/client/poller.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import Icon from '#lib/components/Icon.svelte';
	import Pip from '#lib/components/Pip.svelte';
	import Sheet from '#lib/components/Sheet.svelte';
	import Switch from '#lib/components/Switch.svelte';
	import TripMap from '#lib/components/TripMap.svelte';
	import type { PhotoLocation, Role, TripDetail, TripImage } from '#lib/shared/types.ts';

	let me = $derived(session.me);
	let myRole = $derived<Role>(me?.user.role ?? 'owner');
	let otherName = $derived(me?.partner && me.partner.claimed ? me.partner.displayName : 'your person');
	let tripId = $derived(page.params.id ?? '');

	let trip = $state<TripDetail | null>(null);
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let notFound = $state(false);
	let nowMs = $state(Date.now());

	// ---- sheets & editing
	let viewer = $state<TripImage | null>(null);
	let clusterImages = $state<TripImage[] | null>(null);
	let deletingImage = $state(false);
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

	let locatedImages = $derived(trip ? trip.images.filter((image) => image.location !== null) : []);

	/** Photos grouped by day (oldest first — story order). */
	let days = $derived.by(() => {
		const groups: Array<{ label: string; items: TripImage[] }> = [];
		for (const image of trip?.images ?? []) {
			const label = dayLabel(image.createdAt, nowMs);
			const last = groups[groups.length - 1];
			if (last && last.label === label && image.createdAt.slice(0, 10) === last.items[0].createdAt.slice(0, 10)) {
				last.items.push(image);
			} else {
				groups.push({ label, items: [image] });
			}
		}
		return groups;
	});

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
			trip = res.trip;
			notFound = false;
			loadError = null;
			nowMs = Date.now();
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
		const poller = createVisiblePoller(() => void load(false), 30_000);
		const ticker = window.setInterval(() => (nowMs = Date.now()), 15_000);
		void (async () => {
			await load(true);
			poller.start();
		})();
		return () => {
			poller.stop();
			clearInterval(ticker);
			window.removeEventListener('online', onOnline);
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
		const message = `Delete "${trip.title}"? ${count > 0 ? `Its ${count} photo${count === 1 ? '' : 's'} will be removed for both of you. ` : ''}This can't be undone.`;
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

	// ---- photos: add a batch (EXIF GPS first, device location fallback; toggle off = no location)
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
		let added = 0;
		let failed = 0;
		let firstError = '';
		let missingLocation = false;
		let deviceLocation: PhotoLocation | null | undefined;
		try {
			for (const file of files) {
				try {
					const exif = keepLocation ? await readExifGps(file) : null;
					const blob = await downscaleImage(file, { maxBytes });
					let location: PhotoLocation | null = null;
					if (keepLocation) {
						if (exif) {
							location = { lat: exif.lat, lon: exif.lon, accuracyM: null, source: 'exif' };
						} else {
							if (deviceLocation === undefined) deviceLocation = await currentDeviceLocation();
							location = deviceLocation;
							if (!location) missingLocation = true;
						}
					}
					const form = new FormData();
					form.append('file', new File([blob], 'upload.jpg', { type: 'image/jpeg' }));
					const uploaded = await api.upload<{ media: { id: string } }>('/api/v1/media', form);
					const payload: Record<string, unknown> = { mediaId: uploaded.media.id };
					if (location) payload.location = location;
					await api.post<{ image: TripImage }>(`/api/v1/trips/${tripRef}/images`, payload);
					added += 1;
				} catch (err) {
					failed += 1;
					if (failed === 1) firstError = errorMessage(err, "Couldn't add that photo.");
				} finally {
					uploadDone += 1;
				}
			}
		} finally {
			uploading = false;
		}
		if (added > 0) await load(false);
		if (added > 0 && failed === 0) {
			toasts.show(added === 1 ? 'Photo added' : `${added} photos added`, 'success');
		} else if (added > 0 && failed > 0) {
			toasts.show(`Added ${added} photo${added === 1 ? '' : 's'} — ${failed} failed`, 'error');
		} else if (failed > 0) {
			toasts.show(firstError || "Couldn't add those photos.", 'error');
		}
		if (missingLocation && added > 0) {
			toasts.show("Couldn't get your location — those photos were added without it.", 'default');
		}
	}

	// ---- deleting one photo
	async function deleteImage(image: TripImage) {
		if (!trip || deletingImage) return;
		if (!window.confirm('Delete this photo from the trip for good?')) return;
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
					<Icon name="image" size={13} /> {trip.imageCount} photo{trip.imageCount === 1 ? '' : 's'}
				</span>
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
					photo{trip.images.length === 1 ? '' : 's'} on the map
				</p>
				<p class="mt-1 text-center text-xs text-[var(--ink-soft)]">
					Tap a pin to see its photo — pins with a number hold several photos taken at the same spot.
				</p>
			</section>
		{:else if trip.images.length > 0}
			<p class="mt-5 rounded-[18px] border-2 border-dashed border-[var(--hairline)] px-4 py-3 text-center text-xs leading-relaxed text-[var(--ink-soft)]">
				None of these photos have a saved location yet, so there's nothing on the map — photos added with location on
				show up here as pins.
			</p>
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

		<!-- Photos -->
		<section class="mt-6" aria-labelledby="trip-photos-heading">
			<div class="flex flex-wrap items-end justify-between gap-2">
				<div>
					<h2 id="trip-photos-heading" class="text-[24px] leading-none">Photos</h2>
					<p class="mt-1.5 text-sm text-[var(--ink-soft)]">
						{#if trip.kind === 'duo'}
							Both of you can add photos to this duo trip.
						{:else if trip.canEdit}
							Only you can add photos to this personal trip.
						{:else}
							Personal trip — only {otherName} can add photos.
						{/if}
					</p>
				</div>
			</div>

			{#if trip.canEdit}
				<input
					bind:this={filesInput}
					type="file"
					accept="image/*"
					multiple
					class="sr-only"
					tabindex="-1"
					aria-hidden="true"
					onchange={onFilesChosen}
				/>
				<input
					bind:this={cameraInput}
					type="file"
					accept="image/*"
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
							<Icon name="image" size={16} /> Add photos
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
							Uses each photo's own GPS tags when it has them, otherwise your current location. Off = no location
							saved.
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
						Adding photo {Math.min(uploadDone + 1, uploadTotal)} of {uploadTotal}… keep this screen open.
					</p>
				{/if}
			{/if}

			{#if trip.images.length === 0}
				<div class="card-pop mt-4 flex flex-col items-center px-6 py-8 text-center">
					<Pip size={104} pose="wink" soft />
					<h3 class="mt-2 text-[21px] leading-tight">No photos in this trip yet</h3>
					<p class="mt-1 max-w-[270px] text-sm leading-relaxed text-[var(--ink-soft)]">
						{trip.canEdit
							? 'Add the first one — photos with a location show up as pins on the map.'
							: 'Nothing here yet. Check back later.'}
					</p>
				</div>
			{:else}
				{#each days as day (day.label + day.items[0].id)}
					<section class="mt-5" aria-label={day.label}>
						<h3 class="eyebrow mb-2.5 px-1">{day.label}</h3>
						<div class="grid grid-cols-3 gap-2 min-[520px]:grid-cols-4">
							{#each day.items as image (image.id)}
								<button
									type="button"
									onclick={() => (viewer = image)}
									class="relative aspect-square overflow-hidden rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[2px_2px_0_0_var(--pop-shadow)] transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
									aria-label={`Open photo added by ${lowerNameOf(image.addedBy)} ${timeAgo(image.createdAt, nowMs)}`}
								>
									<img src={image.media.thumbUrl} alt="" class="h-full w-full object-cover" loading="lazy" />
									{#if trip.kind === 'duo'}
										<span
											class="absolute right-1.5 top-1.5 h-3 w-3 rounded-full border-2 border-[var(--pop-border)] {image.addedBy === myRole
												? 'bg-[var(--sky)]'
												: 'bg-[var(--coral)]'}"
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
					class="aspect-square overflow-hidden rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[2px_2px_0_0_var(--pop-shadow)] transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
					aria-label={`Open photo added by ${lowerNameOf(image.addedBy)}`}
				>
					<img src={image.media.thumbUrl} alt="" class="h-full w-full object-cover" loading="lazy" />
				</button>
			{/each}
		</div>
	{/if}
</Sheet>

<!-- One photo -->
<Sheet open={viewer !== null} title="Photo" onclose={() => (viewer = null)}>
	{#if viewer && trip}
		<div class="space-y-4">
			<div class="flex items-center gap-3">
				<span
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				>
					<Icon name="image" size={18} />
				</span>
				<div class="min-w-0">
					<p class="truncate font-display text-lg leading-tight">{trip.title}</p>
					<p class="text-xs text-[var(--ink-soft)]">
						added by {lowerNameOf(viewer.addedBy)} · {dayLabel(viewer.createdAt, nowMs)} · {formatClock(viewer.createdAt)}
					</p>
				</div>
			</div>

			<figure
				class="overflow-hidden rounded-[20px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[3px_3px_0_0_var(--pop-shadow)]"
			>
				<img
					src={viewer.media.fullUrl}
					alt={`Photo from ${trip.title}`}
					class="block max-h-[58dvh] w-full object-contain"
				/>
			</figure>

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
						<p class="text-xs text-[var(--ink-soft)]">
							{viewer.location.source === 'exif'
								? "From the photo's own GPS tags"
								: viewer.addedBy === myRole
									? 'From your device location'
									: `From ${otherName}’s device location`}{#if viewer.location.source === 'device' && viewer.location.accuracyM}{' '}· ± {Math.round(viewer.location.accuracyM)} m{/if}
						</p>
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
				<p class="text-xs text-[var(--ink-soft)]">No location saved for this photo.</p>
			{/if}

			<a
				class="btn btn-sm"
				href={viewer.media.fullUrl}
				download={`trip-${trip.id}-${viewer.id}.webp`}
				rel="noopener"
			>
				<Icon name="download" size={16} /> Save image
			</a>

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

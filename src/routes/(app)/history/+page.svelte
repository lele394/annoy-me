<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { cachedMessages } from '#lib/client/idb.ts';
	import { formatClock, formatCoords, monthLabel, timeAgo } from '#lib/client/format.ts';
	import { createVisiblePoller } from '#lib/client/poller.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { unread } from '#lib/client/unread.svelte.ts';
	import Icon from '#lib/components/Icon.svelte';
	import MessageDetail from '#lib/components/MessageDetail.svelte';
	import PhotoMap from '#lib/components/PhotoMap.svelte';
	import Pip from '#lib/components/Pip.svelte';
	import Sheet from '#lib/components/Sheet.svelte';
	import { isVideoMime, mediaCountLabel, mediaNoun, videoExtension } from '#lib/shared/media.ts';
	import { tripDayLabel, tripTimeWindow } from '#lib/shared/trip-order.ts';
	import type {
		Message,
		PhotoHistoryResponse,
		TripDetail,
		TripHistoryItem,
		TripHistoryResponse,
		TripImage,
		TripKind,
		TripSummary,
		TripsResponse
	} from '#lib/shared/types.ts';

	type HistoryView = 'timeline' | 'map' | 'trips';

	let me = $derived(session.me);
	let myRole = $derived(me?.user.role ?? 'owner');
	let otherName = $derived(me?.partner?.displayName ?? 'them');

	let photos = $state<Message[]>([]); // newest first, kind === 'picture'
	let hasMore = $state(false);
	let loading = $state(true);
	let loadingOlder = $state(false);
	let loadError = $state<string | null>(null);
	let offlineMode = $state(false);
	let view = $state<HistoryView>(initialView());
	let selectedSeq = $state<number | null>(null);
	let detail = $state<Message | null>(null);
	let deleting = $state(false);
	let nowMs = $state(Date.now());

	// ---- Favorites filter (timeline only): server-filtered favorites list, separate from `photos`
	// so the Map tab keeps showing every located picture while favorites are filtered.
	let favoritePhotos = $state<Message[]>([]);
	let favoriteHasMore = $state(false);
	let favoritesOnly = $state(false);
	let favoritesLoading = $state(false);

	// ---- Trip photos & videos in the timeline (per-user setting includeTripMediaInTimeline)
	let tripItems = $state<TripHistoryItem[]>([]);
	let tripItemDetail = $state<TripHistoryItem | null>(null);
	let tripFavoriting = $state(false);

	// ---- Trips tab
	let trips = $state<TripSummary[]>([]);
	/** Trip time window label per trip id ("MM/YY" or "MM/YY - MM/YY"); '' when undated. */
	let tripWindows = $derived(
		new Map(trips.map((trip) => [trip.id, tripTimeWindow(trip.firstTakenAt, trip.lastTakenAt)]))
	);
	let tripsLoading = $state(false);
	let tripsError = $state<string | null>(null);
	let tripsLoadedOnce = $state(false);
	let createOpen = $state(false);
	let newTitle = $state('');
	let newKind = $state<TripKind>('duo');
	let newNotes = $state('');
	let creating = $state(false);
	let createError = $state<string | null>(null);

	function initialView(): HistoryView {
		const tab = page.url.searchParams.get('tab');
		return tab === 'map' || tab === 'trips' ? tab : 'timeline';
	}

	function selectView(next: HistoryView) {
		view = next;
		if (next === 'trips') void loadTrips(!tripsLoadedOnce);
	}

	async function loadTrips(initial = true) {
		if (!navigator.onLine || session.readOnly) {
			if (initial) tripsError = "You're offline — trips need a connection.";
			tripsLoading = false;
			return;
		}
		if (initial) tripsLoading = true;
		try {
			const res = await api.get<TripsResponse>('/api/v1/trips');
			trips = res.trips;
			tripsLoadedOnce = true;
			tripsError = null;
		} catch (err) {
			if (initial || trips.length === 0) tripsError = errorMessage(err, "Couldn't load your trips.");
		} finally {
			tripsLoading = false;
		}
	}

	function openCreate() {
		newTitle = '';
		newKind = 'duo';
		newNotes = '';
		createError = null;
		createOpen = true;
	}

	async function createTrip(event: SubmitEvent) {
		event.preventDefault();
		if (creating) return;
		const title = newTitle.trim();
		if (!title) {
			createError = 'Give your trip a name first.';
			return;
		}
		creating = true;
		createError = null;
		try {
			const res = await api.post<{ trip: TripDetail }>('/api/v1/trips', {
				title,
				kind: newKind,
				notes: newNotes
			});
			createOpen = false;
			toasts.show('Trip created', 'success');
			await goto(`/trips/${res.trip.id}`);
		} catch (err) {
			createError = errorMessage(err, "Couldn't create that trip.");
		} finally {
			creating = false;
		}
	}

	// The timeline lists pictures and drawings; the map shows only the newest N located pictures
	// (Settings → History, default 30). Drawings never carry a location.
	let mapLimit = $derived(me?.config.historyMapLimit ?? 30);
	let pictures = $derived(photos.filter((photo) => photo.kind === 'picture'));
	let locatedPhotos = $derived(pictures.filter((photo) => photo.location !== null));
	let locatedCount = $derived(locatedPhotos.length);
	let mappedPhotos = $derived(locatedPhotos.slice(0, mapLimit));
	// Same for both people: either of you can delete any picture in the shared history.
	let canDeleteDetail = $derived(Boolean(detail));

	/** Per-user setting: also list the photos & videos added to trips in the timeline. */
	let includeTripItems = $derived(Boolean(me?.config.includeTripMediaInTimeline));
	/** Messages shown in the timeline: all pictures/drawings, or only favorites when filtered. */
	let timelinePhotos = $derived(favoritesOnly ? favoritePhotos : photos);
	let timelineHasMore = $derived(favoritesOnly ? favoriteHasMore : hasMore);
	let displayedTripItems = $derived(
		includeTripItems ? (favoritesOnly ? tripItems.filter((item) => item.favorite) : tripItems) : []
	);
	let timelineCount = $derived(timelinePhotos.length + displayedTripItems.length);

	interface TimelineTile {
		key: string;
		date: string;
		message: Message | null;
		tripItem: TripHistoryItem | null;
		thumbUrl: string | null;
		mediaKind: 'picture' | 'drawing' | 'trip-photo' | 'trip-video';
		isVideo: boolean;
		unread: boolean;
		favorite: boolean;
		hasLocation: boolean;
		ariaLabel: string;
	}

	/**
	 * Timeline tiles: pictures & drawings (grouped by send time) merged with trip photos/videos
	 * when the setting is on (grouped by the day they were taken, else when they were added) —
	 * newest first, then grouped into month sections ("December 2026" → square tiles).
	 */
	let months = $derived.by(() => {
		const tiles: TimelineTile[] = [];
		for (const photo of timelinePhotos) {
			const sender = photo.sender === myRole ? 'you' : otherName;
			const kindWord = photo.kind === 'drawing' ? 'Doodle' : 'Picture';
			tiles.push({
				key: `m-${photo.seq}`,
				date: photo.createdAt,
				message: photo,
				tripItem: null,
				thumbUrl: photo.media?.thumbUrl ?? null,
				mediaKind: photo.kind === 'drawing' ? 'drawing' : 'picture',
				isVideo: false,
				unread: photo.sender !== myRole && !photo.readAt,
				favorite: photo.favorite === true,
				hasLocation: photo.location !== null,
				ariaLabel: `${kindWord} from ${sender} on ${monthLabel(photo.createdAt)} at ${formatClock(photo.createdAt)}${photo.favorite ? ' · favorite' : ''}`
			});
		}
		for (const item of displayedTripItems) {
			const isVideo = isVideoMime(item.media.mime);
			const month = monthLabel(item.takenAt ?? item.createdAt);
			const when = item.takenAt ? `taken ${tripDayLabel(Date.parse(item.takenAt), nowMs)}` : 'date unknown';
			tiles.push({
				key: `t-${item.id}`,
				date: item.takenAt ?? item.createdAt,
				message: null,
				tripItem: item,
				thumbUrl: item.media.thumbUrl,
				mediaKind: isVideo ? 'trip-video' : 'trip-photo',
				isVideo,
				unread: false,
				favorite: item.favorite,
				hasLocation: item.location !== null,
				ariaLabel: `${isVideo ? 'Video' : 'Photo'} from trip ${item.tripTitle}, ${when} (${month})${item.favorite ? ' · favorite' : ''}`
			});
		}
		tiles.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
		const groups: Array<{ label: string; items: TimelineTile[] }> = [];
		for (const tile of tiles) {
			const label = monthLabel(tile.date);
			const last = groups[groups.length - 1];
			if (last && last.label === label) last.items.push(tile);
			else groups.push({ label, items: [tile] });
		}
		return groups;
	});

	function openTile(tile: TimelineTile) {
		if (tile.message) void openPhoto(tile.message);
		else if (tile.tripItem) tripItemDetail = tile.tripItem;
	}

	function tripItemTakenFull(item: TripHistoryItem): string {
		if (!item.takenAt) return 'Date unknown';
		const date = new Date(item.takenAt);
		if (Number.isNaN(date.getTime())) return 'Date unknown';
		const day = date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
		return `${day} · ${formatClock(item.takenAt)}`;
	}

	function tripItemMapUrl(item: TripHistoryItem): string {
		const loc = item.location;
		if (!loc) return '';
		return `https://www.openstreetmap.org/?mlat=${loc.lat.toFixed(6)}&mlon=${loc.lon.toFixed(6)}#map=16/${loc.lat.toFixed(5)}/${loc.lon.toFixed(5)}`;
	}

	/** Tapping a map pin selects it and brings its card in the photo rail into view. */
	function selectPhoto(photo: Message) {
		selectedSeq = photo.seq;
		document
			.getElementById(`photo-card-${photo.seq}`)
			?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
	}

	/** Trip photos & videos for the timeline (all trips, newest taken first). */
	async function loadTripItems() {
		if (!navigator.onLine || session.readOnly) return;
		try {
			const res = await api.get<TripHistoryResponse>('/api/v1/history/trips');
			tripItems = res.items;
			if (tripItemDetail) {
				tripItemDetail = res.items.find((item) => item.id === tripItemDetail?.id) ?? null;
			}
		} catch {
			// keep what we have; retried on the next sync
		}
	}

	async function load(initial = true) {
		if (!navigator.onLine || session.readOnly) {
			offlineMode = true;
			photos = (await cachedMessages()).filter(
				(message) => message.kind === 'picture' || message.kind === 'drawing'
			);
			loading = false;
			return;
		}
		if (includeTripItems) void loadTripItems();
		try {
			const res = await api.get<PhotoHistoryResponse>('/api/v1/history/photos?limit=100');
			photos = res.photos;
			hasMore = res.hasMore;
			nowMs = Date.now();
			loadError = null;
		} catch (err) {
			if (initial) loadError = errorMessage(err, "Couldn't load the picture history.");
		} finally {
			loading = false;
		}
	}

	/** Refresh the favorites list's newest page (when the timeline is filtered to favorites). */
	async function syncFavorites() {
		if (!favoritesOnly || !navigator.onLine || session.readOnly || offlineMode) return;
		try {
			const res = await api.get<PhotoHistoryResponse>('/api/v1/history/photos?limit=100&favorite=1');
			const newestSeqs = new Set(res.photos.map((photo) => photo.seq));
			const lowerThanPage = res.photos.length > 0 ? res.photos[res.photos.length - 1].seq : null;
			const keptOlder = favoritePhotos.filter(
				(photo) => !newestSeqs.has(photo.seq) && (lowerThanPage === null || photo.seq < lowerThanPage)
			);
			favoritePhotos = [...res.photos, ...keptOlder];
			favoriteHasMore = keptOlder.length > 0 ? favoriteHasMore : res.hasMore;
		} catch {
			// retried on the next poll
		}
	}

	/** Refresh the newest page while visible: picks up new pictures and read-state changes. */
	async function sync() {
		if (!navigator.onLine || session.readOnly || offlineMode) return;
		if (includeTripItems) void loadTripItems();
		void syncFavorites();
		try {
			const res = await api.get<PhotoHistoryResponse>('/api/v1/history/photos?limit=100');
			const newestSeqs = new Set(res.photos.map((photo) => photo.seq));
			const lowerThanPage = res.photos.length > 0 ? res.photos[res.photos.length - 1].seq : null;
			const keptOlder = photos.filter(
				(photo) =>
					!newestSeqs.has(photo.seq) && (lowerThanPage === null || photo.seq < lowerThanPage)
			);
			photos = [...res.photos, ...keptOlder];
			// If older pages were already loaded, keep the existing "hasMore"; otherwise trust the server.
			hasMore = keptOlder.length > 0 ? hasMore : res.hasMore;
			nowMs = Date.now();
			if (selectedSeq !== null && !photos.some((photo) => photo.seq === selectedSeq)) {
				selectedSeq = null;
			}
			if (detail) {
				const fresh = photos.find((photo) => photo.seq === detail?.seq);
				if (fresh) detail = fresh;
			}
		} catch {
			// retried on the next poll
		}
	}

	/** Toggle the timeline's Favorites filter (loads hearted pictures/drawings from the server). */
	async function toggleFavoritesOnly() {
		if (favoritesLoading) return;
		if (favoritesOnly) {
			favoritesOnly = false;
			return;
		}
		favoritesOnly = true;
		if (offlineMode || !navigator.onLine) {
			favoritePhotos = photos.filter((photo) => photo.favorite === true);
			favoriteHasMore = false;
			return;
		}
		favoritesLoading = true;
		favoritePhotos = [];
		favoriteHasMore = false;
		try {
			const res = await api.get<PhotoHistoryResponse>('/api/v1/history/photos?limit=100&favorite=1');
			if (!favoritesOnly) return;
			favoritePhotos = res.photos;
			favoriteHasMore = res.hasMore;
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't load favorites."), 'error');
			favoritesOnly = false;
		} finally {
			favoritesLoading = false;
		}
	}

	/** Heart / unheart a picture or drawing (shared pair state); keeps lists + open sheet in sync. */
	async function favoriteDetail(message: Message, favorite: boolean) {
		if (!navigator.onLine || session.readOnly) {
			toasts.show("You're offline — favorites need a connection.", 'error');
			return;
		}
		try {
			const res = await api.patch<{ message: Message }>(`/api/v1/messages/${message.seq}/favorite`, {
				favorite
			});
			const updated = res.message;
			photos = photos.map((photo) =>
				photo.seq === updated.seq ? { ...photo, favorite: updated.favorite } : photo
			);
			if (updated.favorite) {
				const without = favoritePhotos.filter((photo) => photo.seq !== updated.seq);
				favoritePhotos = [updated, ...without].sort((a, b) => b.seq - a.seq);
			} else {
				favoritePhotos = favoritePhotos.filter((photo) => photo.seq !== updated.seq);
			}
			if (detail?.seq === updated.seq) detail = { ...detail, favorite: updated.favorite };
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't update that favorite."), 'error');
		}
	}

	/** Heart / unheart a trip photo or video from the timeline's trip sheet. */
	async function favoriteTripItem(item: TripHistoryItem) {
		if (tripFavoriting) return;
		if (!navigator.onLine || session.readOnly) {
			toasts.show("You're offline — favorites need a connection.", 'error');
			return;
		}
		tripFavoriting = true;
		try {
			const res = await api.patch<{ image: TripImage }>(
				`/api/v1/trips/${item.tripId}/images/${item.id}/favorite`,
				{ favorite: !item.favorite }
			);
			const next: TripHistoryItem = { ...item, ...res.image };
			tripItems = tripItems.map((entry) => (entry.id === next.id ? next : entry));
			if (tripItemDetail?.id === next.id) tripItemDetail = next;
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't update that favorite."), 'error');
		} finally {
			tripFavoriting = false;
		}
	}

	async function loadOlder() {
		if (loadingOlder || !timelineHasMore || !navigator.onLine || offlineMode) return;
		if (favoritesOnly) {
			const oldest = favoritePhotos[favoritePhotos.length - 1]?.seq;
			if (!oldest) return;
			loadingOlder = true;
			try {
				const res = await api.get<PhotoHistoryResponse>(
					`/api/v1/history/photos?before=${oldest}&limit=100&favorite=1`
				);
				favoritePhotos = [...favoritePhotos, ...res.photos];
				favoriteHasMore = res.hasMore;
			} catch (err) {
				toasts.show(errorMessage(err, "Couldn't load older favorites."), 'error');
			} finally {
				loadingOlder = false;
			}
			return;
		}
		const oldest = photos[photos.length - 1]?.seq;
		if (!oldest) return;
		loadingOlder = true;
		try {
			const res = await api.get<PhotoHistoryResponse>(`/api/v1/history/photos?before=${oldest}&limit=100`);
			photos = [...photos, ...res.photos];
			hasMore = res.hasMore;
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't load older pictures."), 'error');
		} finally {
			loadingOlder = false;
		}
	}

	async function openPhoto(photo: Message) {
		detail = photo;
		if (photo.sender !== myRole && !photo.readAt) {
			const stamp = new Date().toISOString();
			photos = photos.map((item) =>
				item.seq <= photo.seq && item.sender !== myRole && !item.readAt ? { ...item, readAt: stamp } : item
			);
			detail = { ...photo, readAt: stamp };
			if (!session.readOnly && !offlineMode) {
				try {
					const res = await api.post<{ unreadCount: number }>('/api/v1/messages/read', {
						upTo: photo.seq
					});
					unread.set(res.unreadCount);
				} catch {
					// reconciled on the next sync
				}
			}
		}
	}

	async function deleteDetail() {
		const message = detail;
		if (!message || deleting) return;
		if (!window.confirm('Delete this picture for good?')) return;
		deleting = true;
		try {
			await api.del(`/api/v1/messages/${message.seq}`);
			photos = photos.filter((photo) => photo.seq !== message.seq);
			favoritePhotos = favoritePhotos.filter((photo) => photo.seq !== message.seq);
			if (selectedSeq === message.seq) selectedSeq = null;
			toasts.show('Deleted');
			detail = null;
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't delete that picture."), 'error');
		} finally {
			deleting = false;
		}
	}

	onMount(() => {
		const onOnline = () => {
			offlineMode = false;
			void sync();
			if (view === 'trips') void loadTrips(false);
		};
		window.addEventListener('online', onOnline);
		const poller = createVisiblePoller(() => {
			void sync();
			if (view === 'trips') void loadTrips(false);
		}, 30_000);
		const ticker = window.setInterval(() => (nowMs = Date.now()), 15_000);
		void (async () => {
			if (view === 'trips') void loadTrips(true);
			await load(true);
			poller.start();
		})();
		return () => {
			poller.stop();
			clearInterval(ticker);
			window.removeEventListener('online', onOnline);
		};
	});
</script>

<svelte:head>
	<title>History · Annoy Me</title>
</svelte:head>

<main class="screen page-pad">
	<header class="flex items-end justify-between gap-3 pt-2">
		<div>
			<p class="eyebrow">your memory wall</p>
			<h1 class="mt-1 text-[32px] leading-none">History</h1>
		</div>
		<span class="pill pill-soft mb-1">
			{#if view === 'trips'}
				{trips.length} trip{trips.length === 1 ? '' : 's'}
			{:else if view === 'timeline'}
				{timelineCount}{timelineHasMore ? '+' : ''} {timelineCount === 1 ? 'memory' : 'memories'}
			{:else}
				{photos.length}{hasMore ? '+' : ''} {photos.length === 1 ? 'memory' : 'memories'}
			{/if}
		</span>
	</header>
	<p class="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
		{#if view === 'trips'}
			Trips you've taken — on your own or together — each with its own photo &amp; video wall, notes and map.
		{:else if includeTripItems}
			Every picture and doodle you send each other — plus the photos and videos from your trips — grouped by month.
			Pictures with a saved location are pinned on a map too.
		{:else}
			Every picture and doodle you send each other, grouped by month — pictures with a saved location are
			pinned on a map too.
		{/if}
	</p>

	<!-- view switch -->
	<div class="mt-4 grid grid-cols-3 gap-2" role="tablist" aria-label="History view">
		<button
			type="button"
			role="tab"
			aria-selected={view === 'timeline'}
			onclick={() => selectView('timeline')}
			class="flex min-h-11 items-center justify-center gap-1.5 rounded-[16px] border-2 px-1 font-display text-[14px] font-semibold transition-transform active:scale-[0.98] {view === 'timeline'
				? 'border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
				: 'border-[var(--hairline)] bg-[var(--card)] text-[var(--ink-soft)]'}"
		>
			<Icon name="clock" size={17} /> Timeline
		</button>
		<button
			type="button"
			role="tab"
			aria-selected={view === 'map'}
			onclick={() => selectView('map')}
			class="flex min-h-11 items-center justify-center gap-1.5 rounded-[16px] border-2 px-1 font-display text-[14px] font-semibold transition-transform active:scale-[0.98] {view === 'map'
				? 'border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
				: 'border-[var(--hairline)] bg-[var(--card)] text-[var(--ink-soft)]'}"
		>
			<Icon name="map-pin" size={17} /> Map
			{#if mappedPhotos.length > 0}
				<span class="pill pill-soft !border-0 !px-1.5 !py-0 !text-[11px]">{mappedPhotos.length}</span>
			{/if}
		</button>
		<button
			type="button"
			role="tab"
			aria-selected={view === 'trips'}
			onclick={() => selectView('trips')}
			class="flex min-h-11 items-center justify-center gap-1.5 rounded-[16px] border-2 px-1 font-display text-[14px] font-semibold transition-transform active:scale-[0.98] {view === 'trips'
				? 'border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
				: 'border-[var(--hairline)] bg-[var(--card)] text-[var(--ink-soft)]'}"
		>
			<Icon name="suitcase" size={17} /> Trips
			{#if tripsLoadedOnce && trips.length > 0}
				<span class="pill pill-soft !border-0 !px-1.5 !py-0 !text-[11px]">{trips.length}</span>
			{/if}
		</button>
	</div>

	{#if view === 'trips'}
		<!-- Trips tab -->
		<div class="mt-4 flex items-center justify-between gap-3">
			<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
				Create a trip for a getaway or a day out. Add photos and videos — photos with a location light up on the trip's
				map.
			</p>
			<button type="button" class="btn btn-sm btn-coral shrink-0" onclick={openCreate}>
				<Icon name="plus" size={16} /> New trip
			</button>
		</div>

		{#if tripsLoading && !tripsLoadedOnce}
			<div class="mt-4 space-y-3">
				{#each [0, 1] as index (index)}
					<div class="card-pop-sm flex gap-3 p-3">
						<div class="skeleton h-[92px] w-[92px] !rounded-[16px]"></div>
						<div class="flex-1 space-y-2 py-1">
							<div class="skeleton h-4 w-1/2"></div>
							<div class="skeleton h-3 w-1/3"></div>
							<div class="skeleton h-3 w-3/4"></div>
						</div>
					</div>
				{/each}
			</div>
		{:else if tripsError && trips.length === 0}
			<div class="card-pop mt-4 p-5">
				<div class="flex items-center gap-3">
					<Pip size={64} pose="sleepy" soft />
					<div>
						<p class="font-display text-[17px] leading-tight">Couldn't load your trips</p>
						<p class="text-sm text-[var(--ink-soft)]">{tripsError}</p>
					</div>
				</div>
				<button type="button" class="btn btn-sm mt-4" onclick={() => loadTrips(true)}>
					<Icon name="refresh" size={16} /> Try again
				</button>
			</div>
		{:else if trips.length === 0}
			<div class="card-pop mt-4 flex flex-col items-center px-6 py-8 text-center">
				<Pip size={112} pose="happy" />
				<h2 class="mt-2 text-[22px] leading-tight">No trips yet</h2>
				<p class="mt-1 max-w-[280px] text-sm leading-relaxed text-[var(--ink-soft)]">
					Create a trip for a getaway or a day out. Add photos and videos — photos with a location light up on the
					trip's map.
				</p>
				<button type="button" class="btn btn-primary mt-4" onclick={openCreate}>
					<Icon name="suitcase" size={18} /> Create a trip
				</button>
			</div>
		{:else}
			<ul class="mt-4 space-y-3">
				{#each trips as trip (trip.id)}
					<li>
						<a
							href={`/trips/${trip.id}`}
							class="card-pop-sm flex items-stretch gap-3 overflow-hidden p-3 transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
							aria-label={`Open trip ${trip.title}`}
						>
							<span
								class="relative flex h-[92px] w-[92px] shrink-0 items-center justify-center overflow-hidden rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
							>
								{#if trip.coverThumbUrl}
									<img src={trip.coverThumbUrl} alt="" class="h-full w-full object-cover" loading="lazy" />
								{:else}
									<Icon name="suitcase" size={30} class="text-[var(--ink-soft)]" />
								{/if}
								{#if trip.imageCount > 0}
									<span
										class="absolute bottom-1 right-1 rounded-full border-2 border-[var(--pop-border)] bg-[var(--card)] px-1.5 text-[10px] font-bold leading-[15px]"
									>
										{trip.imageCount}
									</span>
								{/if}
							</span>
							<span class="min-w-0 flex-1 py-0.5">
								<span class="flex items-start justify-between gap-2">
									<span class="line-clamp-2 font-display text-[19px] font-semibold leading-[1.1]">{trip.title}</span>
									<Icon name="chevron-right" size={18} class="mt-0.5 shrink-0 text-[var(--ink-soft)]" />
								</span>
								<span class="mt-1.5 flex flex-wrap items-center gap-1.5">
									<span class="pill {trip.kind === 'duo' ? 'pill-coral' : 'pill-sky'} !px-2 !py-0.5 !text-[11px]">
										<Icon name={trip.kind === 'duo' ? 'users' : 'user'} size={12} />
										{trip.kind === 'duo' ? 'Duo' : 'Personal'}
									</span>
									{#if tripWindows.get(trip.id)}
										<span
											class="pill pill-soft !px-2 !py-0.5 !text-[11px]"
											aria-label={`Trip time window: ${tripWindows.get(trip.id)}`}
										>
											<Icon name="clock" size={12} /> {tripWindows.get(trip.id)}
										</span>
									{/if}
									<span class="text-[11px] text-[var(--ink-soft)]">
										{trip.createdBy === myRole ? 'by you' : `by ${otherName}`} · {mediaCountLabel(trip.imageCount, trip.videoCount)}{#if trip.locatedCount > 0}{' · '}{trip.locatedCount} on the map{/if}
									</span>
								</span>
								<span class="mt-1 line-clamp-2 block text-xs leading-snug text-[var(--ink-soft)]">
									{trip.notesPreview || 'No notes yet.'}
								</span>
							</span>
						</a>
					</li>
				{/each}
			</ul>
		{/if}
	{:else if loading}
		<div class="mt-5 space-y-2.5">
			{#each [0, 1, 2] as index (index)}
				<div class="card-pop-sm flex items-center gap-3 p-3">
					<div class="skeleton h-[72px] w-[72px] !rounded-[16px]"></div>
					<div class="flex-1 space-y-2">
						<div class="skeleton h-3.5 w-28"></div>
						<div class="skeleton h-3.5 w-1/2"></div>
						<div class="skeleton h-3.5 w-2/5"></div>
					</div>
				</div>
			{/each}
		</div>
	{:else if loadError && photos.length === 0}
		<div class="card-pop mt-5 p-5">
			<div class="flex items-center gap-3">
				<Pip size={64} pose="sleepy" soft />
				<div>
					<p class="font-display text-[17px] leading-tight">Couldn't load the history</p>
					<p class="text-sm text-[var(--ink-soft)]">{loadError}</p>
				</div>
			</div>
			<button type="button" class="btn btn-sm mt-4" onclick={() => load(true)}>
				<Icon name="refresh" size={16} /> Try again
			</button>
		</div>
	{:else if view === 'timeline'}
		{#if timelineCount > 0 || favoritesOnly}
			<div class="mt-4 flex flex-wrap items-center justify-between gap-2">
				<button
					type="button"
					class="btn btn-sm {favoritesOnly ? 'btn-coral' : ''}"
					aria-pressed={favoritesOnly}
					disabled={favoritesLoading}
					onclick={() => void toggleFavoritesOnly()}
				>
					<Icon name="heart" size={16} />
					{favoritesLoading ? 'Loading…' : favoritesOnly ? 'Showing favorites' : 'Favorites'}
				</button>
				{#if favoritesOnly}
					<span class="text-xs text-[var(--ink-soft)]">Hearted pictures, doodles, trip photos &amp; videos</span>
				{/if}
			</div>
		{/if}
		{#if months.length === 0}
			{#if favoritesOnly}
				<div class="card-pop mt-5 flex flex-col items-center px-6 py-8 text-center">
					<Pip size={116} pose="happy" soft />
					<h2 class="mt-2 text-[22px] leading-tight">No favorites yet</h2>
					<p class="mt-1 max-w-[280px] text-sm leading-relaxed text-[var(--ink-soft)]">
						Tap Favorite on a picture, video or doodle and it will show up here.
					</p>
					<button type="button" class="btn mt-4" onclick={() => void toggleFavoritesOnly()}>
						<Icon name="chevron-left" size={16} /> Show all memories
					</button>
				</div>
			{:else}
				<div class="card-pop mt-5 flex flex-col items-center px-6 py-8 text-center">
					<Pip size={116} pose="wink" soft />
					<h2 class="mt-2 text-[22px] leading-tight">Nothing here yet</h2>
					<p class="mt-1 max-w-[280px] text-sm leading-relaxed text-[var(--ink-soft)]">
						{#if includeTripItems}
							Send a picture or a doodle from Home — or add photos and videos to a trip — and it will live here.
						{:else}
							Send a picture or a doodle from Home and it will live here — with its location, if you keep it.
						{/if}
					</p>
					<a class="btn btn-primary mt-4" href="/"><Icon name="image" size={18} /> Send a picture</a>
				</div>
			{/if}
		{:else}
			<div class="mt-3">
				{#each months as month (month.label)}
					<section class="mt-6 first:mt-0" aria-label={month.label}>
						<h3 class="eyebrow mb-2.5 px-1">{month.label}</h3>
						<div class="grid grid-cols-3 gap-2 min-[520px]:grid-cols-4">
							{#each month.items as tile (tile.key)}
								<button
									type="button"
									onclick={() => openTile(tile)}
									class="relative aspect-square overflow-hidden rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[2px_2px_0_0_var(--pop-shadow)] transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
									aria-label={tile.ariaLabel}
								>
									{#if tile.thumbUrl}
										<img src={tile.thumbUrl} alt="" class="h-full w-full object-cover" loading="lazy" />
									{:else}
										<span class="flex h-full w-full items-center justify-center text-[var(--ink-soft)]">
											<Icon name={tile.isVideo ? 'play' : 'image'} size={22} />
										</span>
									{/if}
									{#if tile.isVideo}
										<span class="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
											<span
												class="flex h-9 w-9 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--card)]/90 text-[var(--ink)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
											>
												<Icon name="play" size={16} />
											</span>
										</span>
									{/if}
									{#if tile.unread}
										<span
											class="absolute right-1.5 top-1.5 h-3 w-3 rounded-full border-2 border-[var(--pop-border)] bg-[var(--coral)]"
											aria-label="Unread"
										></span>
									{/if}
									{#if tile.favorite}
										<span
											class="absolute left-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--coral)] text-[var(--on-accent)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
											aria-hidden="true"
										>
											<Icon name="heart" size={13} />
										</span>
									{/if}
									{#if tile.hasLocation}
										<span
											class="absolute bottom-1.5 left-1.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--card)] text-[var(--ink)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
											aria-hidden="true"
										>
											<Icon name="map-pin" size={13} />
										</span>
									{:else if tile.mediaKind === 'drawing'}
										<span
											class="absolute bottom-1.5 left-1.5 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--mint)] text-[var(--on-accent)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
											aria-hidden="true"
										>
											<Icon name="pencil" size={13} />
										</span>
									{/if}
								</button>
							{/each}
						</div>
					</section>
				{/each}
				{#if timelineHasMore && !offlineMode}
					<button type="button" class="btn btn-sm btn-block mt-5" disabled={loadingOlder} onclick={loadOlder}>
						{loadingOlder ? 'Loading…' : 'Load older'}
					</button>
				{/if}
			</div>
		{/if}
	{:else if pictures.length === 0}
		<div class="card-pop mt-5 flex flex-col items-center px-6 py-8 text-center">
			<Pip size={116} pose="wink" soft />
			<h2 class="mt-2 text-[22px] leading-tight">No pictures yet</h2>
			<p class="mt-1 max-w-[270px] text-sm leading-relaxed text-[var(--ink-soft)]">
				Pictures with a saved location show up as pins on this map.
			</p>
			<a class="btn btn-primary mt-4" href="/"><Icon name="image" size={18} /> Send a picture</a>
		</div>
	{:else if locatedCount === 0}
		<div class="card-pop mt-5 flex flex-col items-center px-6 py-8 text-center">
			<Pip size={116} pose="sleepy" soft />
			<h2 class="mt-2 text-[22px] leading-tight">No locations saved yet</h2>
			<p class="mt-1 max-w-[280px] text-sm leading-relaxed text-[var(--ink-soft)]">
				Switch on "Save location with this picture" when sending a photo — it uses the photo's own GPS, or your
				current location if the photo has none.
			</p>
			<a class="btn btn-primary mt-4" href="/"><Icon name="image" size={18} /> Send a picture</a>
		</div>
	{:else}
		<div class="relative isolate mt-4 h-[56dvh] max-h-[600px] min-h-[340px]">
			<PhotoMap photos={mappedPhotos} selectedSeq={selectedSeq} onselect={selectPhoto} />
		</div>
		<p class="mt-3 text-center text-xs text-[var(--ink-soft)]">Tap a pin or a picture to open it.</p>
		<!-- Photo rail: swipe through the mapped pictures; tap a card to open the detail sheet -->
		<div
			class="photo-rail mt-3 flex snap-x gap-2.5 overflow-x-auto px-0.5 pb-2"
			aria-label="Pictures with a saved location"
		>
			{#each mappedPhotos as photo (photo.seq)}
				{const selected = $derived(selectedSeq === photo.seq)}
				<button
					type="button"
					id={`photo-card-${photo.seq}`}
					onclick={() => openPhoto(photo)}
					class="w-[152px] shrink-0 snap-start overflow-hidden rounded-[18px] border-2 bg-[var(--card)] text-left shadow-[2px_2px_0_0_var(--pop-shadow)] transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none {selected
						? 'border-[var(--coral)]'
						: 'border-[var(--pop-border)]'}"
					aria-label={`Open picture from ${photo.sender === myRole ? 'you' : otherName}: ${photo.body?.trim() || 'Picture'}`}
				>
					<span class="block aspect-[4/3] w-full overflow-hidden border-b-2 border-[var(--pop-border)] bg-[var(--sunken)]">
						{#if photo.media}
							<img src={photo.media.thumbUrl} alt="" class="h-full w-full object-cover" loading="lazy" />
						{/if}
					</span>
					<span class="block p-2.5">
						<span class="block truncate font-display text-[13px] font-semibold leading-tight">
							{photo.sender === myRole ? 'You' : otherName} · {timeAgo(photo.createdAt, nowMs)}
						</span>
						{#if photo.body?.trim()}
							<span class="mt-0.5 block truncate text-xs text-[var(--ink-soft)]">{photo.body}</span>
						{/if}
						{#if photo.location}
							<span class="mt-0.5 block truncate text-[11px] tabular-nums text-[var(--ink-soft)]">
								{formatCoords(photo.location.lat, photo.location.lon)}
							</span>
						{/if}
					</span>
				</button>
			{/each}
		</div>
		<p class="mt-2 text-center text-[11px] leading-relaxed text-[var(--ink-soft)]">
			Map data © OpenStreetMap contributors · Tiles by OpenFreeMap ·
			{#if locatedCount > mappedPhotos.length}
				newest {mappedPhotos.length} of {locatedCount} located pictures (change the limit in Settings)
			{:else}
				{locatedCount} of {pictures.length} picture{pictures.length === 1 ? '' : 's'} {pictures.length === 1 ? 'has' : 'have'} a
				location
			{/if}
		</p>
	{/if}
</main>

<Sheet
	open={detail !== null}
	title={detail?.kind === 'drawing' ? 'Doodle' : 'Picture'}
	onclose={() => (detail = null)}
>
	{#if detail}
		<MessageDetail
			message={detail}
			viewerRole={myRole}
			{otherName}
			canDelete={canDeleteDetail}
			busy={deleting}
			ondelete={deleteDetail}
			onfavorite={favoriteDetail}
		/>
	{/if}
</Sheet>

<!-- One photo or video from a trip (when "Include trips in the timeline" is on) -->
<Sheet
	open={tripItemDetail !== null}
	title={tripItemDetail && isVideoMime(tripItemDetail.media.mime) ? 'Video' : 'Photo'}
	onclose={() => (tripItemDetail = null)}
>
	{#if tripItemDetail}
		<div class="space-y-4">
			<div class="flex items-center gap-3">
				<span
					class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				>
					<Icon name={isVideoMime(tripItemDetail.media.mime) ? 'play' : 'image'} size={18} />
				</span>
				<div class="min-w-0">
					<p class="truncate font-display text-lg leading-tight">{tripItemDetail.tripTitle}</p>
					<p class="text-xs text-[var(--ink-soft)]">
						from trip · {tripItemDetail.tripKind === 'duo' ? 'Duo' : 'Personal'} · added by {tripItemDetail.addedBy ===
						myRole
							? 'you'
							: otherName}
					</p>
					<p class="text-xs text-[var(--ink-soft)]">
						{tripItemDetail.takenAt ? `Taken ${tripItemTakenFull(tripItemDetail)}` : 'Date unknown'}
					</p>
				</div>
			</div>

			{#if isVideoMime(tripItemDetail.media.mime)}
				<figure
					class="overflow-hidden rounded-[20px] border-2 border-[var(--pop-border)] bg-black shadow-[3px_3px_0_0_var(--pop-shadow)]"
				>
					<!-- svelte-ignore a11y_media_has_caption -->
					<video
						src={tripItemDetail.media.fullUrl}
						poster={tripItemDetail.media.thumbUrl}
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
						src={tripItemDetail.media.fullUrl}
						alt={`Photo from ${tripItemDetail.tripTitle}`}
						class="block max-h-[58dvh] w-full object-contain"
					/>
				</figure>
			{/if}

			{#if tripItemDetail.location}
				<div class="flex items-center gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--paper)] px-3.5 py-3">
					<span
						class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
					>
						<Icon name="map-pin" size={19} />
					</span>
					<div class="min-w-0 flex-1">
						<p class="eyebrow text-[10px]">Saved location</p>
						<p class="font-display text-[16px] leading-tight">
							{formatCoords(tripItemDetail.location.lat, tripItemDetail.location.lon)}
						</p>
						<p class="text-xs text-[var(--ink-soft)]">From the photo's own GPS tags</p>
					</div>
					<a
						class="btn btn-sm btn-sky shrink-0"
						href={tripItemMapUrl(tripItemDetail)}
						target="_blank"
						rel="noopener noreferrer"
						aria-label="Open this location in OpenStreetMap"
					>
						Map ↗
					</a>
				</div>
			{:else}
				<p class="text-xs text-[var(--ink-soft)]">
					This {mediaNoun(tripItemDetail.media.mime)} has no geo-tag — it stays off the map.
				</p>
			{/if}

			<div class="flex flex-wrap items-center gap-2">
				<button
					type="button"
					class="btn btn-sm {tripItemDetail.favorite ? 'btn-coral' : ''}"
					aria-pressed={tripItemDetail.favorite}
					aria-label={tripItemDetail.favorite ? 'Remove from favorites' : 'Add to favorites'}
					disabled={tripFavoriting}
					onclick={() => {
						const item = tripItemDetail;
						if (item) void favoriteTripItem(item);
					}}
				>
					<Icon name="heart" size={16} />
					{tripFavoriting ? 'Saving…' : tripItemDetail.favorite ? 'Favorited' : 'Favorite'}
				</button>
				<a
					class="btn btn-sm"
					href={tripItemDetail.media.fullUrl}
					download={`trip-${tripItemDetail.tripId}-${tripItemDetail.id}.${isVideoMime(tripItemDetail.media.mime)
						? videoExtension(tripItemDetail.media.mime)
						: 'webp'}`}
					rel="noopener"
				>
					<Icon name="download" size={16} /> Save {mediaNoun(tripItemDetail.media.mime)}
				</a>
				<a class="btn btn-sm" href={`/trips/${tripItemDetail.tripId}`}>
					<Icon name="suitcase" size={16} /> Open trip
				</a>
			</div>
		</div>
	{/if}
</Sheet>

<!-- Create a trip -->
<Sheet open={createOpen} title="New trip" onclose={() => { if (!creating) createOpen = false; }}>
	<form onsubmit={createTrip} class="space-y-4">
		<div>
			<label class="field-label" for="trip-title">Trip name</label>
			<input
				id="trip-title"
				class="input"
				type="text"
				maxlength="80"
				placeholder="Lisbon weekend, Summer road trip…"
				value={newTitle}
				oninput={(event) => (newTitle = event.currentTarget.value)}
				disabled={creating}
			/>
		</div>

		<fieldset>
			<legend class="field-label">Who's it for?</legend>
			<div class="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Trip kind">
				<button
					type="button"
					role="radio"
					aria-checked={newKind === 'personal'}
					disabled={creating}
					onclick={() => (newKind = 'personal')}
					class="rounded-[18px] border-2 p-3 text-left transition-transform active:scale-[0.98] {newKind === 'personal'
						? 'border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
						: 'border-[var(--hairline)] bg-[var(--card)]'}"
				>
					<span class="flex items-center gap-2 font-display text-[16px] font-semibold leading-none">
						<Icon name="user" size={18} /> Personal
					</span>
					<span class="mt-1.5 block text-xs leading-snug {newKind === 'personal' ? 'opacity-90' : 'text-[var(--ink-soft)]'}">
						Just yours — only you can add photos and edit it.
					</span>
				</button>
				<button
					type="button"
					role="radio"
					aria-checked={newKind === 'duo'}
					disabled={creating}
					onclick={() => (newKind = 'duo')}
					class="rounded-[18px] border-2 p-3 text-left transition-transform active:scale-[0.98] {newKind === 'duo'
						? 'border-[var(--pop-border)] bg-[var(--coral)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
						: 'border-[var(--hairline)] bg-[var(--card)]'}"
				>
					<span class="flex items-center gap-2 font-display text-[16px] font-semibold leading-none">
						<Icon name="users" size={18} /> Duo
					</span>
					<span class="mt-1.5 block text-xs leading-snug {newKind === 'duo' ? 'opacity-90' : 'text-[var(--ink-soft)]'}">
						Both of you can add photos and edit it.
					</span>
				</button>
			</div>
		</fieldset>

		<div>
			<label class="field-label" for="trip-notes">What happened? <span class="normal-case tracking-normal opacity-70">(optional — you can edit it later)</span></label>
			<textarea
				id="trip-notes"
				class="input textarea"
				rows="4"
				placeholder="Where you went, what you did, what you'd remember…"
				value={newNotes}
				oninput={(event) => (newNotes = event.currentTarget.value)}
				disabled={creating}
			></textarea>
		</div>

		{#if createError}
			<p
				class="rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
				role="alert"
			>
				{createError}
			</p>
		{/if}

		<button type="submit" class="btn btn-primary btn-lg btn-block" disabled={creating || !newTitle.trim()}>
			{#if creating}
				<span
					class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
					aria-hidden="true"
				></span>
				Creating…
			{:else}
				<Icon name="suitcase" size={19} /> Create trip
			{/if}
		</button>
	</form>
</Sheet>

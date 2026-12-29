<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { cache } from '#lib/client/cache-manager.ts';
	import { cacheResources } from '#lib/client/cache-resources.ts';
	import { cachedMessages } from '#lib/client/idb.ts';
	import { cacheHistoryPhotos } from '#lib/client/offline-cache.ts';
	import { online } from '#lib/client/online.svelte.ts';
	import { formatClock, formatCoords, formatDurationMs, timeAgo } from '#lib/client/format.ts';
	import { createVisiblePoller } from '#lib/client/poller.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { waitForSheetHistory } from '#lib/client/sheet-history.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { unread } from '#lib/client/unread.svelte.ts';
	import Icon from '#lib/components/Icon.svelte';
	import LikeBadges from '#lib/components/LikeBadges.svelte';
	import LikeSummary from '#lib/components/LikeSummary.svelte';
	import MessageDetail from '#lib/components/MessageDetail.svelte';
	import PhotoMap from '#lib/components/PhotoMap.svelte';
	import Pip from '#lib/components/Pip.svelte';
	import Sheet from '#lib/components/Sheet.svelte';
	import StorageFootprint from '#lib/components/StorageFootprint.svelte';
	import { DEFAULT_ACCENTS, resolveAccentColor } from '#lib/shared/accents.ts';
	import { groupByDay } from '#lib/shared/day-group.ts';
	import {
		emptyLikes,
		filterByLikes,
		likeFilterValue,
		likesAriaSuffix,
		matchesLikeFilter,
		type LikeFilter,
		type LikeFilterState
	} from '#lib/shared/likes.ts';
	import { imageExtension, isVideoMime, mediaCountLabel, mediaNoun, videoExtension } from '#lib/shared/media.ts';
	import { tripDayLabel, tripTimeWindow } from '#lib/shared/trip-order.ts';
	import { clampSlideWindow, slideWindowDown, slideWindowUp } from '#lib/shared/window.ts';
	import { LIMITS } from '#lib/shared/constants.ts';
	import type {
		Likes,
		Me,
		Message,
		PhotoHistoryResponse,
		Role,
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
	let otherRole = $derived<Role>(myRole === 'owner' ? 'partner' : 'owner');
	let otherName = $derived(me?.partner?.displayName ?? 'them');
	// Each person's chosen colour (Settings → Your color); defaults: owner sky, partner coral.
	let myColor = $derived(resolveAccentColor(myRole, me?.user.accentColor));
	let otherColor = $derived(
		me?.partner?.accentColor ?? resolveAccentColor(otherRole, DEFAULT_ACCENTS[otherRole])
	);
	function colorFor(role: Role): string {
		return role === myRole ? myColor : otherColor;
	}

	let photos = $state<Message[]>([]); // newest first, pictures + drawings + voice messages
	let hasMore = $state(false);
	let loading = $state(true);
	let loadingOlder = $state(false);
	let loadError = $state<string | null>(null);
	/** Functional offline (guards, older pages): immediate. */
	let offline = $derived(online.offline || session.readOnly);
	/** Visible offline notice/copy: delayed ~1 s so startup does not flash offline UI. */
	let showOffline = $derived(online.uiOffline || session.uiOffline);
	let view = $state<HistoryView>(initialView());
	let selectedSeq = $state<number | null>(null);
	let detail = $state<Message | null>(null);
	let deleting = $state(false);
	let nowMs = $state(Date.now());

	// ---- Per-person like filters (timeline only): "Liked by you" and "Liked by <name>" can be
	// combined — both pressed = only items liked by both people. When any filter is active,
	// server-filtered lists are used, separate from the unfiltered `photos`/`tripItems` so the
	// Map tab keeps showing every located picture.
	let likeByYou = $state(false);
	let likeByOther = $state(false);
	let likeFilterState = $derived<LikeFilterState>({ you: likeByYou, other: likeByOther });
	let activeLikeFilter = $derived<LikeFilter | null>(likeFilterValue(likeFilterState));
	let likeFilterLoading = $state(false);
	let filteredPhotos = $state<Message[]>([]);
	let filteredHasMore = $state(false);
	let filteredTripItems = $state<TripHistoryItem[]>([]);
	let filteredTripHasMore = $state(false);
	let filteredTripCursor = $state<string | null>(null);

	// ---- Trip photos & videos in the timeline (per-user setting includeTripMediaInTimeline,
	// ON by default). Both streams are keyset-paged (50 newest per page, 25 per scroll step).
	let tripItems = $state<TripHistoryItem[]>([]);
	let tripHasMore = $state(false);
	let tripCursor = $state<string | null>(null);
	let tripItemDetail = $state<TripHistoryItem | null>(null);
	let tripFavoriting = $state(false);

	// ---- Sliding window over the merged timeline (newest first). At most `timelineWindow` tiles
	// (default 50) are rendered; scrolling to the bottom fetches/renders the next `timelineStep`
	// (default 25) and unloads the top 25; scrolling back to the top does the reverse.
	let timelineWindow = $derived(me?.config.timelineWindow ?? LIMITS.timelineWindowDefault);
	let timelineStep = $derived(me?.config.timelineStep ?? LIMITS.timelineStepDefault);
	let windowStart = $state(0);
	let sliding = $state(false);
	let timelineEl = $state<HTMLDivElement | undefined>(undefined);
	let rafId = 0;
	let lastScrollY = 0;
	let armedDown = true;
	let armedUp = true;
	let mapLoadingMore = false;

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
		if (next === 'map') void ensureMapPhotos();
		if (next === 'timeline') lastScrollY = window.scrollY;
	}

	async function loadTrips(initial = true) {
		if (online.offline || session.readOnly) {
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
			// Let the closing sheet pop its history guard first, then navigate (Back from the new
			// trip lands on /history, not on a stale sheet entry).
			await waitForSheetHistory();
			toasts.show('Trip created', 'success');
			await goto(`/trips/${res.trip.id}`);
		} catch (err) {
			createError = errorMessage(err, "Couldn't create that trip.");
		} finally {
			creating = false;
		}
	}

	// The timeline lists pictures (photos and videos), drawings and voice messages; the map shows
	// only the newest N located photos (Settings → History, default 30). Drawings, videos and voice
	// messages never carry a location.
	let mapLimit = $derived(me?.config.historyMapLimit ?? 30);
	let pictures = $derived(photos.filter((photo) => photo.kind === 'picture'));
	let locatedPhotos = $derived(pictures.filter((photo) => photo.location !== null));
	let locatedCount = $derived(locatedPhotos.length);
	let mappedPhotos = $derived(locatedPhotos.slice(0, mapLimit));
	// Same for both people: either of you can delete any picture in the shared history.
	let canDeleteDetail = $derived(Boolean(detail));

	/** Per-user setting: also list the photos & videos added to trips in the timeline (default ON). */
	let includeTripItems = $derived(me?.config.includeTripMediaInTimeline !== false);
	/** Streams shown in the timeline: everything, or only the items matching the active like filter. */
	let activePhotos = $derived(activeLikeFilter ? filteredPhotos : photos);
	let activeTripItems = $derived(
		includeTripItems ? (activeLikeFilter ? filteredTripItems : tripItems) : []
	);
	let activeMessageHasMore = $derived(activeLikeFilter ? filteredHasMore : hasMore);
	let activeTripHasMore = $derived(
		includeTripItems && (activeLikeFilter ? filteredTripHasMore : tripHasMore)
	);
	let activeHasMore = $derived(activeMessageHasMore || activeTripHasMore);
	/** Query-string suffix for filtered API calls ("&likedBy=me|other|both"), or ''. */
	function likeQuery(filter: LikeFilter | null = activeLikeFilter): string {
		return filter ? `&likedBy=${filter}` : '';
	}

	interface TimelineTile {
		key: string;
		date: string;
		createdMs: number;
		message: Message | null;
		tripItem: TripHistoryItem | null;
		thumbUrl: string | null;
		mediaKind: 'picture' | 'drawing' | 'voice' | 'trip-photo' | 'trip-video';
		isVideo: boolean;
		unread: boolean;
		likes: Likes;
		/** Who uploaded/sent the memory (message sender or trip media uploader) — accent dot. */
		owner: Role;
		hasLocation: boolean;
		ariaLabel: string;
	}

	/**
	 * Merged timeline tiles, newest first: pictures, drawings & voice messages by send time, plus
	 * trip photos and videos by the day they were taken (else when they were added) when the
	 * setting is on. Only a sliding window of `timelineWindow` tiles is rendered, grouped by local
	 * calendar day.
	 */
	let allTiles = $derived.by(() => {
		const tiles: TimelineTile[] = [];
		for (const photo of activePhotos) {
			const sender = photo.sender === myRole ? 'you' : otherName;
			const voice = photo.kind === 'voice';
			const video = photo.kind === 'picture' && isVideoMime(photo.media?.mime);
			const kindWord = voice
				? 'Voice message'
				: photo.kind === 'drawing'
					? 'Doodle'
					: video
						? 'Video'
						: 'Picture';
			const when = tripDayLabel(Date.parse(photo.createdAt), nowMs);
			tiles.push({
				key: `m-${photo.seq}`,
				date: photo.createdAt,
				createdMs: Date.parse(photo.createdAt) || 0,
				message: photo,
				tripItem: null,
				thumbUrl: voice ? null : (photo.media?.thumbUrl ?? null),
				mediaKind: voice ? 'voice' : photo.kind === 'drawing' ? 'drawing' : 'picture',
				isVideo: video,
				unread: photo.sender !== myRole && !photo.readAt,
				likes: photo.likes ?? emptyLikes(),
				owner: photo.sender,
				hasLocation: photo.location !== null,
				ariaLabel: `${kindWord} from ${sender} on ${when} at ${formatClock(photo.createdAt)}${likesAriaSuffix(photo.likes, myRole, otherName)}`
			});
		}
		for (const item of activeTripItems) {
			const isVideo = isVideoMime(item.media.mime);
			const when = item.takenAt ? `taken ${tripDayLabel(Date.parse(item.takenAt), nowMs)}` : 'date unknown';
			tiles.push({
				key: `t-${item.id}`,
				date: item.takenAt ?? item.createdAt,
				createdMs: Date.parse(item.createdAt) || 0,
				message: null,
				tripItem: item,
				thumbUrl: item.media.thumbUrl,
				mediaKind: isVideo ? 'trip-video' : 'trip-photo',
				isVideo,
				unread: false,
				likes: item.likes ?? emptyLikes(),
				owner: item.addedBy,
				hasLocation: item.location !== null,
				ariaLabel: `${isVideo ? 'Video' : 'Photo'} from trip ${item.tripTitle}, ${when}, added by ${item.addedBy === myRole ? 'you' : otherName}${likesAriaSuffix(item.likes, myRole, otherName)}`
			});
		}
		tiles.sort((a, b) => {
			const diff = (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0);
			if (diff !== 0) return diff;
			const created = b.createdMs - a.createdMs;
			if (created !== 0) return created;
			return b.key.localeCompare(a.key);
		});
		return tiles;
	});

	/** The rendered window over `allTiles` (at most `timelineWindow` tiles) and its day sections. */
	let win = $derived(clampSlideWindow(windowStart, allTiles.length, timelineWindow));
	let visibleTiles = $derived(allTiles.slice(win.start, win.end));
	let days = $derived(groupByDay(visibleTiles, (tile) => tile.date, nowMs));
	let timelineCount = $derived(allTiles.length);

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

	// ---- stream order + newest-page refresh helpers -----------------------------------------
	function compareTripDesc(a: TripHistoryItem, b: TripHistoryItem): number {
		const aMs = Date.parse(a.takenAt ?? a.createdAt) || 0;
		const bMs = Date.parse(b.takenAt ?? b.createdAt) || 0;
		if (aMs !== bMs) return bMs - aMs;
		const created = (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
		if (created !== 0) return created;
		return b.id.localeCompare(a.id);
	}

	function tripCursorFor(item: TripHistoryItem): string {
		const sortMs = Date.parse(item.takenAt ?? item.createdAt);
		const createdMs = Date.parse(item.createdAt);
		return `${Number.isFinite(sortMs) ? sortMs : 0}:${Number.isFinite(createdMs) ? createdMs : 0}:${item.id}`;
	}

	function mergeNewestMessages(
		existing: Message[],
		fresh: Message[]
	): { list: Message[]; keptOlder: number } {
		const freshSeqs = new Set(fresh.map((photo) => photo.seq));
		const last = fresh[fresh.length - 1];
		const keptOlder = last
			? existing.filter((photo) => !freshSeqs.has(photo.seq) && photo.seq < last.seq)
			: [];
		return { list: [...fresh, ...keptOlder], keptOlder: keptOlder.length };
	}

	function mergeNewestTrips(
		existing: TripHistoryItem[],
		fresh: TripHistoryItem[]
	): { list: TripHistoryItem[]; keptOlder: number } {
		const freshIds = new Set(fresh.map((item) => item.id));
		const last = fresh[fresh.length - 1];
		const keptOlder = last
			? existing.filter((item) => !freshIds.has(item.id) && compareTripDesc(item, last) > 0)
			: [];
		return { list: [...fresh, ...keptOlder].sort(compareTripDesc), keptOlder: keptOlder.length };
	}

	async function refreshMessagesNewest(limit: number): Promise<void> {
		const res = await api.get<PhotoHistoryResponse>(`/api/v1/history/photos?limit=${limit}`);
		const merged = mergeNewestMessages(photos, res.photos);
		photos = merged.list;
		hasMore = merged.keptOlder > 0 ? hasMore : res.hasMore;
	}

	async function refreshFilteredNewest(limit: number): Promise<void> {
		const filter = activeLikeFilter;
		if (!filter) return;
		const res = await api.get<PhotoHistoryResponse>(
			`/api/v1/history/photos?limit=${limit}&likedBy=${filter}`
		);
		const merged = mergeNewestMessages(filteredPhotos, res.photos);
		filteredPhotos = merged.list;
		filteredHasMore = merged.keptOlder > 0 ? filteredHasMore : res.hasMore;
	}

	async function refreshTripItemsNewest(filter: LikeFilter | null, limit: number): Promise<void> {
		const res = await api.get<TripHistoryResponse>(
			`/api/v1/history/trips?limit=${limit}${likeQuery(filter)}`
		);
		if (filter) {
			const merged = mergeNewestTrips(filteredTripItems, res.items);
			filteredTripItems = merged.list;
			filteredTripHasMore = merged.keptOlder > 0 ? filteredTripHasMore : res.hasMore;
			filteredTripCursor =
				filteredTripHasMore && merged.list.length > 0
					? tripCursorFor(merged.list[merged.list.length - 1])
					: null;
		} else {
			const merged = mergeNewestTrips(tripItems, res.items);
			tripItems = merged.list;
			tripHasMore = merged.keptOlder > 0 ? tripHasMore : res.hasMore;
			tripCursor =
				tripHasMore && merged.list.length > 0
					? tripCursorFor(merged.list[merged.list.length - 1])
					: null;
		}
	}

	/** Load one more page (step tiles) from each active stream that still has older items. */
	async function fetchOlderForActive(): Promise<void> {
		if (offline) return;
		const limit = Math.max(1, timelineStep);
		const jobs: Array<Promise<void>> = [];
		const filter = activeLikeFilter;

		if (activeMessageHasMore) {
			if (filter) {
				const oldest = filteredPhotos[filteredPhotos.length - 1]?.seq;
				if (oldest !== undefined) {
					jobs.push(
						(async () => {
							const res = await api.get<PhotoHistoryResponse>(
								`/api/v1/history/photos?before=${oldest}&limit=${limit}&likedBy=${filter}`
							);
							const have = new Set(filteredPhotos.map((photo) => photo.seq));
							filteredPhotos = [
								...filteredPhotos,
								...res.photos.filter((photo) => !have.has(photo.seq))
							];
							filteredHasMore = res.hasMore;
						})()
					);
				}
			} else {
				const oldest = photos[photos.length - 1]?.seq;
				if (oldest !== undefined) {
					jobs.push(
						(async () => {
							const res = await api.get<PhotoHistoryResponse>(
								`/api/v1/history/photos?before=${oldest}&limit=${limit}`
							);
							const have = new Set(photos.map((photo) => photo.seq));
							photos = [...photos, ...res.photos.filter((photo) => !have.has(photo.seq))];
							hasMore = res.hasMore;
						})()
					);
				}
			}
		}

		if (activeTripHasMore) {
			if (filter) {
				const cursor = filteredTripCursor;
				if (cursor) {
					jobs.push(
						(async () => {
							const res = await api.get<TripHistoryResponse>(
								`/api/v1/history/trips?before=${encodeURIComponent(cursor)}&limit=${limit}&likedBy=${filter}`
							);
							const have = new Set(filteredTripItems.map((item) => item.id));
							filteredTripItems = [
								...filteredTripItems,
								...res.items.filter((item) => !have.has(item.id))
							];
							filteredTripHasMore = res.hasMore;
							filteredTripCursor =
								res.nextCursor ??
								(filteredTripItems.length > 0
									? tripCursorFor(filteredTripItems[filteredTripItems.length - 1])
									: null);
						})()
					);
				}
			} else {
				const cursor = tripCursor;
				if (cursor) {
					jobs.push(
						(async () => {
							const res = await api.get<TripHistoryResponse>(
								`/api/v1/history/trips?before=${encodeURIComponent(cursor)}&limit=${limit}`
							);
							const have = new Set(tripItems.map((item) => item.id));
							tripItems = [...tripItems, ...res.items.filter((item) => !have.has(item.id))];
							tripHasMore = res.hasMore;
							tripCursor =
								res.nextCursor ??
								(tripItems.length > 0 ? tripCursorFor(tripItems[tripItems.length - 1]) : null);
						})()
					);
				}
			}
		}

		await Promise.all(jobs);
	}

	/**
	 * Render cached memories immediately: the saved History snapshot (newest window) or the wider
	 * local message cache as fallback. Returns true when something was available to show.
	 */
	async function hydrateFromCache(): Promise<boolean> {
		const snapshot = await cache.get(cacheResources.historyPhotos);
		if (snapshot && snapshot.value.photos.length > 0) {
			photos = snapshot.value.photos.slice(0, timelineWindow);
			hasMore = snapshot.value.hasMore;
			return true;
		}
		const fallback = (await cachedMessages())
			.filter(
				(message) =>
					message.kind === 'picture' || message.kind === 'drawing' || message.kind === 'voice'
			)
			.slice(0, timelineWindow);
		if (fallback.length > 0) {
			photos = fallback;
			hasMore = false;
			return true;
		}
		return false;
	}

	/** Fetch the newest server window + trips + profile, merging new items over cached ones. */
	async function refreshFromServer(initial: boolean): Promise<void> {
		if (offline) {
			loading = false;
			return;
		}
		try {
			const limit = timelineWindow;
			const [msgRes, tripRes, freshMe] = await Promise.all([
				api.get<PhotoHistoryResponse>(`/api/v1/history/photos?limit=${limit}`),
				includeTripItems
					? api.get<TripHistoryResponse>(`/api/v1/history/trips?limit=${limit}`)
					: Promise.resolve(null),
				api.get<Me>('/api/v1/me')
			]);
			// Pick up the other person's name / accent colour (and keep our own config in sync).
			session.setMe(freshMe);
			// Merge fresh newest items over the cached window so older cached tiles stay until the
			// person scrolls/fetches older; metadata (likes, read state) comes fresh from the server.
			const merged = mergeNewestMessages(photos, msgRes.photos);
			photos = merged.list;
			hasMore = merged.keptOlder > 0 ? hasMore : msgRes.hasMore;
			// Trip items are network-only (not cached): replace on initial load, refresh on sync.
			if (tripRes) {
				if (initial) {
					tripItems = tripRes.items;
					tripHasMore = tripRes.hasMore;
					tripCursor =
						tripHasMore && tripItems.length > 0
							? (tripRes.nextCursor ?? tripCursorFor(tripItems[tripItems.length - 1]))
							: null;
				} else {
					const mergedTrips = mergeNewestTrips(tripItems, tripRes.items);
					tripItems = mergedTrips.list;
					tripHasMore = mergedTrips.keptOlder > 0 ? tripHasMore : tripRes.hasMore;
					tripCursor =
						tripHasMore && tripItems.length > 0
							? (tripRes.nextCursor ?? tripCursorFor(tripItems[tripItems.length - 1]))
							: null;
				}
			}
			if (initial) windowStart = 0;
			nowMs = Date.now();
			loadError = null;
			// Save the newest window + the last N sent images locally for offline viewing.
			void cacheHistoryPhotos(photos.slice(0, limit), hasMore, limit);
			if (view === 'map') void ensureMapPhotos();
		} catch (err) {
			if (initial && photos.length === 0 && !online.offline) {
				loadError = errorMessage(err, "Couldn't load the picture history.");
			}
		} finally {
			loading = false;
		}
	}

	/**
	 * Cache-first History: show the saved window immediately (no network wait), then refresh the
	 * newest window in the background and let new/updated items appear when the response arrives.
	 */
	async function load(initial = true) {
		if (initial) {
			const hadCache = await hydrateFromCache();
			loading = !hadCache;
			if (hadCache) loadError = null;
		}
		await refreshFromServer(initial);
	}

	/** When the Map tab is opened: top up the message list to the newest 100 (like before). */
	async function ensureMapPhotos() {
		if (offline || mapLoadingMore) return;
		if (photos.length >= 100 || !hasMore) return;
		mapLoadingMore = true;
		try {
			const oldest = photos[photos.length - 1]?.seq;
			if (oldest === undefined) return;
			const res = await api.get<PhotoHistoryResponse>(`/api/v1/history/photos?before=${oldest}&limit=100`);
			const have = new Set(photos.map((photo) => photo.seq));
			photos = [...photos, ...res.photos.filter((photo) => !have.has(photo.seq))];
			hasMore = res.hasMore;
		} catch {
			// keep what we have; the next sync retries
		} finally {
			mapLoadingMore = false;
		}
	}

	/** Refresh the newest pages while visible: picks up new pictures, trip items and likes. */
	async function sync() {
		if (online.offline || session.readOnly) return;
		const anchorKey = windowStart > 0 ? (allTiles[win.start]?.key ?? null) : null;
		const limit = timelineWindow;
		const filter = activeLikeFilter;
		const jobs: Array<Promise<unknown>> = [];
		if (filter) jobs.push(refreshFilteredNewest(limit));
		else jobs.push(refreshMessagesNewest(limit));
		if (includeTripItems) jobs.push(refreshTripItemsNewest(filter, limit));
		await Promise.allSettled(jobs);
		nowMs = Date.now();
		// Refresh the offline snapshot + last-N image cache with the newest window.
		if (!filter) void cacheHistoryPhotos(photos, hasMore, limit);
		// Keep the same first visible tile in view when new items arrived above an older window.
		if (anchorKey) {
			const idx = allTiles.findIndex((tile) => tile.key === anchorKey);
			if (idx >= 0) windowStart = idx;
		}
		windowStart = clampSlideWindow(windowStart, allTiles.length, timelineWindow).start;
		if (selectedSeq !== null && !photos.some((photo) => photo.seq === selectedSeq)) {
			selectedSeq = null;
		}
		if (detail) {
			const fresh =
				photos.find((photo) => photo.seq === detail?.seq) ??
				filteredPhotos.find((photo) => photo.seq === detail?.seq);
			if (fresh) detail = fresh;
		}
		if (tripItemDetail) {
			const fresh = [...tripItems, ...filteredTripItems].find((item) => item.id === tripItemDetail?.id);
			if (fresh) tripItemDetail = fresh;
		}
	}

	/** Toggle one of the timeline's like filters ("Liked by you" / "Liked by <name>"). */
	function toggleLikeFilter(which: 'you' | 'other') {
		if (likeFilterLoading) return;
		const previous: LikeFilterState = { you: likeByYou, other: likeByOther };
		if (which === 'you') likeByYou = !likeByYou;
		else likeByOther = !likeByOther;
		windowStart = 0;
		if (!activeLikeFilter) return; // both off → back to the unfiltered streams
		void applyLikeFilterChange(previous);
	}

	/** Clear both filter buttons (back to all memories). */
	function clearLikeFilters() {
		if (likeFilterLoading) return;
		likeByYou = false;
		likeByOther = false;
		windowStart = 0;
	}

	/**
	 * Load the server-filtered streams for the active filter: liked by you (`me`), by the other
	 * person (`other`) or by both (`both`). Offline, filters the already loaded lists locally.
	 */
	async function applyLikeFilterChange(previous: LikeFilterState) {
		const filter = activeLikeFilter;
		if (!filter) return;
		if (offline) {
			filteredPhotos = filterByLikes(photos, myRole, likeFilterState);
			filteredHasMore = false;
			filteredTripItems = includeTripItems ? filterByLikes(tripItems, myRole, likeFilterState) : [];
			filteredTripHasMore = false;
			filteredTripCursor = null;
			return;
		}
		likeFilterLoading = true;
		filteredPhotos = [];
		filteredHasMore = false;
		filteredTripItems = [];
		filteredTripHasMore = false;
		filteredTripCursor = null;
		const limit = timelineWindow;
		try {
			const [msgRes, tripRes] = await Promise.all([
				api.get<PhotoHistoryResponse>(`/api/v1/history/photos?limit=${limit}&likedBy=${filter}`),
				includeTripItems
					? api.get<TripHistoryResponse>(`/api/v1/history/trips?limit=${limit}&likedBy=${filter}`)
					: Promise.resolve(null)
			]);
			if (activeLikeFilter !== filter) return;
			filteredPhotos = msgRes.photos;
			filteredHasMore = msgRes.hasMore;
			if (tripRes) {
				filteredTripItems = tripRes.items;
				filteredTripHasMore = tripRes.hasMore;
				filteredTripCursor =
					tripRes.hasMore && filteredTripItems.length > 0
						? (tripRes.nextCursor ?? tripCursorFor(filteredTripItems[filteredTripItems.length - 1]))
						: null;
			}
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't load liked memories."), 'error');
			likeByYou = previous.you;
			likeByOther = previous.other;
		} finally {
			likeFilterLoading = false;
		}
	}

	/** Update one message inside the filtered stream (add / update / remove based on the active filter). */
	function updateFilteredPhotos(updated: Message): void {
		if (!activeLikeFilter) return;
		const matches = matchesLikeFilter(updated.likes, myRole, likeFilterState);
		const has = filteredPhotos.some((photo) => photo.seq === updated.seq);
		if (!matches) {
			filteredPhotos = filteredPhotos.filter((photo) => photo.seq !== updated.seq);
		} else if (has) {
			filteredPhotos = filteredPhotos
				.map((photo) => (photo.seq === updated.seq ? updated : photo))
				.sort((a, b) => b.seq - a.seq);
		} else {
			filteredPhotos = [updated, ...filteredPhotos].sort((a, b) => b.seq - a.seq);
		}
	}

	/** Like / unlike a picture or drawing as the signed-in person; keeps lists + open sheet in sync. */
	async function favoriteDetail(message: Message, favorite: boolean) {
		if (online.offline || session.readOnly) {
			toasts.show("You're offline — likes need a connection.", 'error');
			return;
		}
		try {
			const res = await api.patch<{ message: Message }>(`/api/v1/messages/${message.seq}/favorite`, {
				favorite
			});
			const updated = res.message;
			photos = photos.map((photo) =>
				photo.seq === updated.seq
					? { ...photo, favorite: updated.favorite, likes: updated.likes }
					: photo
			);
			updateFilteredPhotos(updated);
			if (detail?.seq === updated.seq) {
				detail = { ...detail, favorite: updated.favorite, likes: updated.likes };
			}
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't update that like."), 'error');
		}
	}

	/** Like / unlike a trip photo or video from the timeline's trip sheet (own like only). */
	async function favoriteTripItem(item: TripHistoryItem) {
		if (tripFavoriting) return;
		if (online.offline || session.readOnly) {
			toasts.show("You're offline — likes need a connection.", 'error');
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
			if (activeLikeFilter) {
				const matches = matchesLikeFilter(next.likes, myRole, likeFilterState);
				const has = filteredTripItems.some((entry) => entry.id === next.id);
				if (!matches) {
					filteredTripItems = filteredTripItems.filter((entry) => entry.id !== next.id);
				} else if (has) {
					filteredTripItems = filteredTripItems
						.map((entry) => (entry.id === next.id ? next : entry))
						.sort(compareTripDesc);
				} else {
					filteredTripItems = [next, ...filteredTripItems].sort(compareTripDesc);
				}
			}
			if (tripItemDetail?.id === next.id) tripItemDetail = next;
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't update that like."), 'error');
		} finally {
			tripFavoriting = false;
		}
	}

	// ---- sliding window over the merged timeline (scroll down = older, scroll up = newer) ------

	function captureAnchor(): { key: string; top: number } | null {
		if (!timelineEl) return null;
		for (const el of timelineEl.querySelectorAll<HTMLElement>('[data-timeline-key]')) {
			const rect = el.getBoundingClientRect();
			if (rect.bottom > 0) return { key: el.dataset.timelineKey ?? '', top: rect.top };
		}
		return null;
	}

	async function restoreAnchor(anchor: { key: string; top: number } | null): Promise<void> {
		if (!anchor || !timelineEl) return;
		await tick();
		const next = timelineEl.querySelector<HTMLElement>(
			`[data-timeline-key="${anchor.key.replace(/["\\]/g, '\\$&')}"]`
		);
		if (next) window.scrollBy(0, next.getBoundingClientRect().top - anchor.top);
	}

	function clampTimelineWindow(): void {
		const clamped = clampSlideWindow(windowStart, allTiles.length, timelineWindow).start;
		if (clamped !== windowStart) windowStart = clamped;
	}

	/**
	 * Scroll down at the bottom: make sure the next `step` older items are loaded (fetching from
	 * the server when needed), then render them and unload the top `step` — keeping the visible
	 * tiles anchored so the page doesn't jump.
	 */
	async function slideDownTimeline(): Promise<void> {
		if (sliding || loadingOlder) return;
		sliding = true;
		loadingOlder = true;
		try {
			if (win.end >= allTiles.length && activeHasMore) {
				await fetchOlderForActive();
			}
			const current = clampSlideWindow(windowStart, allTiles.length, timelineWindow);
			if (current.end >= allTiles.length || current.end - current.start <= 0) return;
			const anchor = captureAnchor();
			windowStart = slideWindowDown(current, allTiles.length, timelineStep, timelineWindow).start;
			await restoreAnchor(anchor);
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't load older memories."), 'error');
		} finally {
			sliding = false;
			loadingOlder = false;
		}
	}

	/** Scroll up at the top: bring back the previous `step` newer tiles and unload the bottom. */
	async function slideUpTimeline(): Promise<void> {
		if (sliding || loadingOlder) return;
		const current = clampSlideWindow(windowStart, allTiles.length, timelineWindow);
		if (current.start <= 0) return;
		sliding = true;
		try {
			const anchor = captureAnchor();
			windowStart = slideWindowUp(current, allTiles.length, timelineStep, timelineWindow).start;
			await restoreAnchor(anchor);
		} finally {
			sliding = false;
		}
	}

	function onTimelineScroll(): void {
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
			if (view !== 'timeline' || detail || tripItemDetail || createOpen || loading) return;
			const doc = document.documentElement;
			const atBottom = y + window.innerHeight >= doc.scrollHeight - 160;
			const atTop = y <= 140;
			if (atBottom && armedDown && !sliding && (win.end < allTiles.length || activeHasMore)) {
				armedDown = false;
				void slideDownTimeline();
			} else if (atTop && armedUp && !sliding && win.start > 0) {
				armedUp = false;
				void slideUpTimeline();
			}
		});
	}

	async function openPhoto(photo: Message) {
		detail = photo;
		if (photo.sender !== myRole && !photo.readAt) {
			const stamp = new Date().toISOString();
			const markRead = (list: Message[]) =>
				list.map((item) =>
					item.seq <= photo.seq && item.sender !== myRole && !item.readAt
						? { ...item, readAt: stamp }
						: item
				);
			photos = markRead(photos);
			filteredPhotos = markRead(filteredPhotos);
			detail = { ...photo, readAt: stamp };
			if (!session.readOnly && !offline) {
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
		if (online.offline || session.readOnly) {
			toasts.show("You're offline — deleting needs a connection.", 'error');
			return;
		}
		const noun =
			message.kind === 'voice'
				? 'voice message'
				: message.kind === 'drawing'
					? 'doodle'
					: isVideoMime(message.media?.mime)
						? 'video'
						: 'picture';
		if (!window.confirm(`Delete this ${noun} for good?`)) return;
		deleting = true;
		try {
			await api.del(`/api/v1/messages/${message.seq}`);
			photos = photos.filter((photo) => photo.seq !== message.seq);
			filteredPhotos = filteredPhotos.filter((photo) => photo.seq !== message.seq);
			if (selectedSeq === message.seq) selectedSeq = null;
			void cacheHistoryPhotos(photos, hasMore, timelineWindow);
			toasts.show('Deleted');
			detail = null;
			clampTimelineWindow();
		} catch (err) {
			toasts.show(errorMessage(err, `Couldn't delete that ${noun}.`), 'error');
		} finally {
			deleting = false;
		}
	}

	onMount(() => {
		const onResumed = () => {
			void sync();
			if (view === 'trips') void loadTrips(false);
			if (view === 'map') void ensureMapPhotos();
		};
		window.addEventListener('am:resumed', onResumed);
		window.addEventListener('scroll', onTimelineScroll, { passive: true });
		lastScrollY = window.scrollY;
		const poller = createVisiblePoller(() => {
			void sync();
			if (view === 'trips') void loadTrips(false);
		}, 30_000);
		const ticker = window.setInterval(() => (nowMs = Date.now()), 15_000);
		void (async () => {
			if (view === 'trips') void loadTrips(true);
			await load(true);
			lastScrollY = window.scrollY;
			poller.start();
		})();
		return () => {
			poller.stop();
			clearInterval(ticker);
			if (rafId) cancelAnimationFrame(rafId);
			window.removeEventListener('am:resumed', onResumed);
			window.removeEventListener('scroll', onTimelineScroll);
		};
	});
</script>

<svelte:head>
	<title>History · Annoy Me</title>
</svelte:head>

<main class="screen page-pad">
	<header class="flex items-end justify-between gap-3 pt-2">
		<div>
			<h1 class="text-[32px] leading-none">History</h1>
		</div>
		<span class="pill pill-soft mb-1">
			{#if view === 'trips'}
				{trips.length} trip{trips.length === 1 ? '' : 's'}
			{:else if view === 'timeline'}
				{timelineCount}{activeHasMore && !offline ? '+' : ''} {timelineCount === 1 ? 'memory' : 'memories'}
			{:else}
				{photos.length}{hasMore && !offline ? '+' : ''} {photos.length === 1 ? 'memory' : 'memories'}
			{/if}
		</span>
	</header>
	{#if showOffline && view !== 'trips'}
		<p
			class="mt-3 rounded-[16px] border-2 border-[var(--hairline)] bg-[var(--butter-soft)] px-3.5 py-2.5 text-xs leading-relaxed"
			role="status"
		>
			Offline — showing the memories saved on this device (with up to the newest {timelineWindow}
			images). Trips and older memories come back when you reconnect.
		</p>
	{/if}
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
		<div class="mt-4 flex items-center justify-end gap-3">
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
		{#if timelineCount > 0 || activeLikeFilter || likeFilterLoading}
			<div class="mt-4 flex flex-wrap items-center justify-between gap-2">
				<div class="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by likes">
					<button
						type="button"
						class="btn btn-sm {likeByYou ? 'btn-coral' : ''}"
						aria-pressed={likeByYou}
						disabled={likeFilterLoading}
						onclick={() => toggleLikeFilter('you')}
					>
						<Icon name="heart" size={16} />
						Liked by you
					</button>
					<button
						type="button"
						class="btn btn-sm {likeByOther ? 'btn-coral' : ''}"
						aria-pressed={likeByOther}
						disabled={likeFilterLoading}
						onclick={() => toggleLikeFilter('other')}
					>
						<Icon name="heart" size={16} />
						Liked by {otherName}
					</button>
				</div>
				{#if likeFilterLoading}
					<span class="text-xs text-[var(--ink-soft)]" role="status">Loading…</span>
				{:else if activeLikeFilter === 'both'}
					<span class="text-xs text-[var(--ink-soft)]">
						Showing everything liked by both of you
						<button type="button" class="link-quiet ml-1" onclick={clearLikeFilters}>Show all</button>
					</span>
				{:else if activeLikeFilter === 'me'}
					<span class="text-xs text-[var(--ink-soft)]">
						Showing everything liked by you
						<button type="button" class="link-quiet ml-1" onclick={clearLikeFilters}>Show all</button>
					</span>
				{:else if activeLikeFilter === 'other'}
					<span class="text-xs text-[var(--ink-soft)]">
						Showing everything liked by {otherName}
						<button type="button" class="link-quiet ml-1" onclick={clearLikeFilters}>Show all</button>
					</span>
				{/if}
			</div>
		{/if}
		{#if allTiles.length === 0 && !loadingOlder}
			{#if activeLikeFilter}
				<div class="card-pop mt-5 flex flex-col items-center px-6 py-8 text-center">
					<Pip size={116} pose="happy" soft />
					<h2 class="mt-2 text-[22px] leading-tight">
						{#if activeLikeFilter === 'both'}
							Nothing liked by both yet
						{:else if activeLikeFilter === 'me'}
							You haven't liked anything yet
						{:else}
							Nothing liked by {otherName} yet
						{/if}
					</h2>
					<button type="button" class="btn mt-4" onclick={clearLikeFilters}>
						<Icon name="chevron-left" size={16} /> Show all memories
					</button>
				</div>
			{:else}
				<div class="card-pop mt-5 flex flex-col items-center px-6 py-8 text-center">
					<Pip size={116} pose="wink" soft />
					<h2 class="mt-2 text-[22px] leading-tight">Nothing here yet</h2>
					<a class="btn btn-primary mt-4" href="/"><Icon name="image" size={18} /> Send a picture or video</a>
				</div>
			{/if}
		{:else}
			<div class="mt-3" bind:this={timelineEl}>
				{#if allTiles.length > timelineWindow}
					<p
						class="mt-3 text-center text-[11px] leading-relaxed text-[var(--ink-soft)]"
						role="status"
						aria-live="polite"
					>
						Showing {win.start + 1}–{win.end} of {allTiles.length}{activeHasMore ? '+' : ''}
					</p>
				{/if}
				{#each days as day (day.key)}
					<section class="mt-6 first:mt-0" aria-label={day.label}>
						<h3 class="eyebrow mb-2.5 px-1">{day.label}</h3>
						<div class="grid grid-cols-3 gap-2 min-[520px]:grid-cols-4">
							{#each day.items as tile (tile.key)}
								<button
									type="button"
									data-timeline-key={tile.key}
									onclick={() => openTile(tile)}
									class="relative aspect-square overflow-hidden rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[2px_2px_0_0_var(--pop-shadow)] transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
									aria-label={tile.ariaLabel}
								>
									{#if tile.mediaKind === 'voice'}
										<!-- Voice messages have no thumbnail: a butter-yellow voice tile with a mic,
										     waveform bars and the recording length, matching the Voice tab / KindTile. -->
										<span
											class="relative flex h-full w-full flex-col items-center justify-center gap-1.5 bg-[linear-gradient(145deg,var(--butter)_0%,var(--butter-soft)_55%,var(--card)_100%)] p-2"
										>
											<span
												class="flex h-11 w-11 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
												aria-hidden="true"
											>
												<Icon name="mic" size={22} />
											</span>
											<span class="flex h-4 items-end gap-[3px]" aria-hidden="true">
												<span class="h-1.5 w-[3px] rounded-full bg-[var(--pop-border)]/65"></span>
												<span class="h-3 w-[3px] rounded-full bg-[var(--pop-border)]/65"></span>
												<span class="h-4 w-[3px] rounded-full bg-[var(--pop-border)]/80"></span>
												<span class="h-2.5 w-[3px] rounded-full bg-[var(--pop-border)]/65"></span>
												<span class="h-1 w-[3px] rounded-full bg-[var(--pop-border)]/55"></span>
											</span>
											<span
												class="rounded-full border-2 border-[var(--pop-border)] bg-[var(--card)] px-2 py-px font-display text-[11px] font-semibold leading-[15px] tabular-nums text-[var(--ink)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
											>
												{tile.message?.media?.durationMs
													? formatDurationMs(tile.message.media.durationMs)
													: 'Voice'}
											</span>
										</span>
									{:else if tile.thumbUrl}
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
									{#if tile.likes.owner || tile.likes.partner}
										<span class="absolute left-1.5 top-1.5">
											<LikeBadges
												likes={tile.likes}
												viewerRole={myRole}
												{otherName}
												{myColor}
												{otherColor}
											/>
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
									<!-- Upload owner dot: who sent this media/voice message or added this trip photo/video -->
									<span
										class="pointer-events-none absolute bottom-1.5 right-1.5 h-3.5 w-3.5 rounded-full border-2 border-[var(--pop-border)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
										style="background: {colorFor(tile.owner)};"
										title={`Added by ${tile.owner === myRole ? 'you' : otherName}`}
										aria-hidden="true"
									></span>
								</button>
							{/each}
						</div>
					</section>
				{/each}
				{#if (win.end < allTiles.length || (activeHasMore && !offline)) && !offline}
					<button
						type="button"
						class="btn btn-sm btn-block mt-5"
						disabled={loadingOlder || sliding}
						onclick={() => void slideDownTimeline()}
					>
						{loadingOlder || sliding ? 'Loading…' : 'Show older'}
					</button>
				{/if}
			</div>
		{/if}
	{:else if pictures.length === 0}
		<div class="card-pop mt-5 flex flex-col items-center px-6 py-8 text-center">
			<Pip size={116} pose="wink" soft />
			<h2 class="mt-2 text-[22px] leading-tight">No pictures or videos yet</h2>
			<a class="btn btn-primary mt-4" href="/"><Icon name="image" size={18} /> Send a picture or video</a>
		</div>
	{:else if locatedCount === 0}
		<div class="card-pop mt-5 flex flex-col items-center px-6 py-8 text-center">
			<Pip size={116} pose="sleepy" soft />
			<h2 class="mt-2 text-[22px] leading-tight">No locations saved yet</h2>
			<a class="btn btn-primary mt-4" href="/"><Icon name="image" size={18} /> Send a picture</a>
		</div>
	{:else}
		<div class="relative isolate mt-4 h-[56dvh] max-h-[600px] min-h-[340px]">
			<PhotoMap photos={mappedPhotos} selectedSeq={selectedSeq} onselect={selectPhoto} />
		</div>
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
			Map data © OpenStreetMap contributors · Tiles by OpenFreeMap
		</p>
	{/if}
</main>

<Sheet
	open={detail !== null}
	title={detail?.kind === 'drawing'
		? 'Doodle'
		: detail?.kind === 'voice'
			? 'Voice message'
			: isVideoMime(detail?.media?.mime)
				? 'Video'
				: 'Picture'}
	onclose={() => (detail = null)}
>
	{#if detail}
		<MessageDetail
			message={detail}
			viewerRole={myRole}
			{otherName}
			senderColor={colorFor(detail.sender)}
			{myColor}
			{otherColor}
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
					<p class="flex items-center gap-1.5 text-xs text-[var(--ink-soft)]">
						<span
							class="h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--pop-border)]"
							style="background: {colorFor(tripItemDetail.addedBy)};"
							aria-hidden="true"
						></span>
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
			{/if}

			<LikeSummary
				likes={tripItemDetail.likes}
				viewerRole={myRole}
				{otherName}
				{myColor}
				{otherColor}
			/>

			<div class="flex flex-wrap items-center gap-2">
				<button
					type="button"
					class="btn btn-sm {tripItemDetail.favorite ? 'btn-coral' : ''}"
					aria-pressed={tripItemDetail.favorite}
					aria-label={tripItemDetail.favorite ? 'Remove your like' : 'Like this'}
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
					href={tripItemDetail.media.originalUrl}
					download={`trip-${tripItemDetail.tripId}-${tripItemDetail.id}.${isVideoMime(tripItemDetail.media.mime)
						? videoExtension(tripItemDetail.media.mime)
						: imageExtension(tripItemDetail.media.mime)}`}
					rel="noopener"
				>
					<Icon name="download" size={16} /> Save {mediaNoun(tripItemDetail.media.mime)}
				</a>
				<a class="btn btn-sm" href={`/trips/${tripItemDetail.tripId}`}>
					<Icon name="suitcase" size={16} /> Open trip
				</a>
			</div>

			<StorageFootprint
				totalBytes={tripItemDetail.media.storageBytes}
				fullLabel={isVideoMime(tripItemDetail.media.mime) ? 'Video' : 'Photo'}
				fullBytes={tripItemDetail.media.sizeBytes}
				thumbLabel={isVideoMime(tripItemDetail.media.mime) ? 'Poster' : 'Thumbnail'}
				thumbBytes={Math.max(0, tripItemDetail.media.storageBytes - tripItemDetail.media.sizeBytes)}
			/>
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
						Only you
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
						Both of you
					</span>
				</button>
			</div>
		</fieldset>

		<div>
			<label class="field-label" for="trip-notes">What happened? <span class="normal-case tracking-normal opacity-70">(optional)</span></label>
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

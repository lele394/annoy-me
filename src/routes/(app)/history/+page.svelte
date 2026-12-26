<script lang="ts">
	import { onMount } from 'svelte';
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
	import type { Message, PhotoHistoryResponse } from '#lib/shared/types.ts';

	let me = $derived(session.me);
	let myRole = $derived(me?.user.role ?? 'owner');
	let otherName = $derived(me?.partner?.displayName ?? 'them');

	let photos = $state<Message[]>([]); // newest first, kind === 'picture'
	let hasMore = $state(false);
	let loading = $state(true);
	let loadingOlder = $state(false);
	let loadError = $state<string | null>(null);
	let offlineMode = $state(false);
	let view = $state<'timeline' | 'map'>('timeline');
	let selectedSeq = $state<number | null>(null);
	let detail = $state<Message | null>(null);
	let deleting = $state(false);
	let nowMs = $state(Date.now());

	// The map shows only the newest N located pictures (Settings → History, default 30).
	let mapLimit = $derived(me?.config.historyMapLimit ?? 30);
	let locatedPhotos = $derived(photos.filter((photo) => photo.location !== null));
	let locatedCount = $derived(locatedPhotos.length);
	let mappedPhotos = $derived(locatedPhotos.slice(0, mapLimit));
	// Same for both people: either of you can delete any picture in the shared history.
	let canDeleteDetail = $derived(Boolean(detail));

	/** Timeline groups: newest month first, "December 2026" style headings, square tiles inside. */
	let months = $derived.by(() => {
		const groups: Array<{ label: string; items: Message[] }> = [];
		for (const photo of photos) {
			const label = monthLabel(photo.createdAt);
			const last = groups[groups.length - 1];
			if (last && last.label === label) last.items.push(photo);
			else groups.push({ label, items: [photo] });
		}
		return groups;
	});

	/** Tapping a map pin selects it and brings its card in the photo rail into view. */
	function selectPhoto(photo: Message) {
		selectedSeq = photo.seq;
		document
			.getElementById(`photo-card-${photo.seq}`)
			?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
	}

	async function load(initial = true) {
		if (!navigator.onLine || session.readOnly) {
			offlineMode = true;
			photos = (await cachedMessages()).filter((message) => message.kind === 'picture');
			loading = false;
			return;
		}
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

	/** Refresh the newest page while visible: picks up new pictures and read-state changes. */
	async function sync() {
		if (!navigator.onLine || session.readOnly || offlineMode) return;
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

	async function loadOlder() {
		if (loadingOlder || !hasMore || !navigator.onLine || offlineMode) return;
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
		};
		window.addEventListener('online', onOnline);
		const poller = createVisiblePoller(() => sync(), 30_000);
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
			{photos.length}{hasMore ? '+' : ''} picture{photos.length === 1 ? '' : 's'}
		</span>
	</header>
	<p class="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
		Every picture you send each other, grouped by month — and pinned on a map whenever a location was saved.
	</p>

	<!-- view switch -->
	<div class="mt-4 grid grid-cols-2 gap-2" role="tablist" aria-label="History view">
		<button
			type="button"
			role="tab"
			aria-selected={view === 'timeline'}
			onclick={() => (view = 'timeline')}
			class="flex min-h-11 items-center justify-center gap-2 rounded-[16px] border-2 font-display text-[14px] font-semibold transition-transform active:scale-[0.98] {view === 'timeline'
				? 'border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
				: 'border-[var(--hairline)] bg-[var(--card)] text-[var(--ink-soft)]'}"
		>
			<Icon name="clock" size={17} /> Timeline
		</button>
		<button
			type="button"
			role="tab"
			aria-selected={view === 'map'}
			onclick={() => (view = 'map')}
			class="flex min-h-11 items-center justify-center gap-2 rounded-[16px] border-2 font-display text-[14px] font-semibold transition-transform active:scale-[0.98] {view === 'map'
				? 'border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]'
				: 'border-[var(--hairline)] bg-[var(--card)] text-[var(--ink-soft)]'}"
		>
			<Icon name="map-pin" size={17} /> Map
			{#if mappedPhotos.length > 0}
				<span class="pill pill-soft !border-0 !px-1.5 !py-0 !text-[11px]">{mappedPhotos.length}</span>
			{/if}
		</button>
	</div>

	{#if loading}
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
		{#if photos.length === 0}
			<div class="card-pop mt-5 flex flex-col items-center px-6 py-8 text-center">
				<Pip size={116} pose="wink" soft />
				<h2 class="mt-2 text-[22px] leading-tight">No pictures yet</h2>
				<p class="mt-1 max-w-[270px] text-sm leading-relaxed text-[var(--ink-soft)]">
					Send one from Home and it will live here — with its location, if you keep it.
				</p>
				<a class="btn btn-primary mt-4" href="/"><Icon name="image" size={18} /> Send a picture</a>
			</div>
		{:else}
			<div class="mt-3">
				{#each months as month (month.label)}
					<section class="mt-6 first:mt-0" aria-label={month.label}>
						<h3 class="eyebrow mb-2.5 px-1">{month.label}</h3>
						<div class="grid grid-cols-3 gap-2 min-[520px]:grid-cols-4">
							{#each month.items as photo (photo.seq)}
								<button
									type="button"
									onclick={() => openPhoto(photo)}
									class="relative aspect-square overflow-hidden rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[2px_2px_0_0_var(--pop-shadow)] transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
									aria-label={`Picture from ${photo.sender === myRole ? 'you' : otherName} on ${month.label} at ${formatClock(photo.createdAt)}`}
								>
									{#if photo.media}
										<img
											src={photo.media.thumbUrl}
											alt=""
											class="h-full w-full object-cover"
											loading="lazy"
										/>
									{:else}
										<span class="flex h-full w-full items-center justify-center text-[var(--ink-soft)]">
											<Icon name="image" size={22} />
										</span>
									{/if}
									{#if photo.sender !== myRole && !photo.readAt}
										<span
											class="absolute right-1.5 top-1.5 h-3 w-3 rounded-full border-2 border-[var(--pop-border)] bg-[var(--coral)]"
											aria-label="Unread"
										></span>
									{/if}
									{#if photo.location}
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
				{#if hasMore && !offlineMode}
					<button type="button" class="btn btn-sm btn-block mt-5" disabled={loadingOlder} onclick={loadOlder}>
						{loadingOlder ? 'Loading…' : 'Load older'}
					</button>
				{/if}
			</div>
		{/if}
	{:else if photos.length === 0}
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
				{locatedCount} of {photos.length} pictures have a location
			{/if}
		</p>
	{/if}
</main>

<Sheet open={detail !== null} title="Picture" onclose={() => (detail = null)}>
	{#if detail}
		<MessageDetail
			message={detail}
			viewerRole={myRole}
			{otherName}
			canDelete={canDeleteDetail}
			busy={deleting}
			ondelete={deleteDetail}
		/>
	{/if}
</Sheet>

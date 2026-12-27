<script lang="ts">
	import { onMount } from 'svelte';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { formatCoords, presenceLabel, timeAgo } from '#lib/client/format.ts';
	import { DEFAULT_ACCENTS, resolveAccentColor } from '#lib/shared/accents.ts';
	import { formatDistance, haversineMeters } from '#lib/shared/distance.ts';
	import { createVisiblePoller } from '#lib/client/poller.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { telemetry } from '#lib/client/telemetry.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import Icon from '#lib/components/Icon.svelte';
	import MapView, { type MapLayer } from '#lib/components/MapView.svelte';
	import Pip from '#lib/components/Pip.svelte';
	import type { Me, PersonStatus, Role, StatusResponse } from '#lib/shared/types.ts';

	let me = $derived(session.me);
	let otherName = $derived(me?.partner?.displayName ?? 'them');
	let myRole = $derived(me?.user.role ?? 'owner');
	let otherRole = $derived<Role>(myRole === 'owner' ? 'partner' : 'owner');
	// Each person's chosen colour (Settings → Your color); defaults: owner sky, partner coral.
	let myColor = $derived(resolveAccentColor(myRole, me?.user.accentColor));
	let otherColor = $derived(
		me?.partner?.accentColor ?? resolveAccentColor(otherRole, DEFAULT_ACCENTS[otherRole])
	);

	// Live location only: the latest spot of each person (no tracks/history).
	let self = $state<PersonStatus | null>(null);
	let other = $state<PersonStatus | null>(null);
	let nowMs = $state(Date.now());
	let loading = $state(true);
	let loadError = $state<string | null>(null);
	let mapRef = $state<{ recenter: () => void } | null>(null);

	let requesting = $state(false);
	let requested = $state(false);
	let cooldownTimer: number | undefined;
	let followUpTimer: number | undefined;

	let selfMarker = $derived(self?.location ?? null);
	let otherMarker = $derived(other?.location ?? null);
	let selfPaused = $derived(Boolean(self && !self.sharing.locationEnabled));
	let otherPaused = $derived(Boolean(other && !other.sharing.locationEnabled));

	// Straight-line distance between the two latest spots, always metric (m under 1 km, else km).
	let distanceMeters = $derived(
		selfMarker && otherMarker ? haversineMeters(selfMarker, otherMarker) : null
	);
	let distanceLabel = $derived(
		distanceMeters !== null && Number.isFinite(distanceMeters)
			? formatDistance(distanceMeters)
			: null
	);

	let layers = $derived<MapLayer[]>([
		{ marker: selfMarker, theme: 'sky', color: myColor, label: 'You' },
		{ marker: otherMarker, theme: 'coral', color: otherColor, label: otherName }
	]);

	let geoMessage = $derived.by(() => {
		switch (telemetry.geoStatus) {
			case 'denied':
				return 'Location is blocked. Allow it for this site in your browser.';
			case 'unavailable':
				return "Couldn't get a position right now.";
			case 'timeout':
				return "Couldn't get a position in time — trying again shortly.";
			case 'error':
				return "Couldn't get your position — trying again shortly.";
			default:
				return null;
		}
	});

	async function refresh(initial = false) {
		if (!navigator.onLine || session.readOnly) {
			loading = false;
			return;
		}
		try {
			const [s, fresh] = await Promise.all([
				api.get<StatusResponse>('/api/v1/status'),
				api.get<Me>('/api/v1/me')
			]);
			self = s.self;
			other = s.other;
			session.setMe(fresh);
			telemetry.applyExternalSharing(s.self.sharing);
			nowMs = Date.now();
			loadError = null;
		} catch (err) {
			if (initial) loadError = errorMessage(err, "Couldn't load the map.");
		} finally {
			loading = false;
		}
	}

	function shareNow() {
		if (!self?.sharing.locationEnabled) {
			toasts.show('Location sharing is off — turn it on in Settings → Sharing.', 'error');
			return;
		}
		telemetry.shareNow();
		toasts.show('Getting your position…');
	}

	async function requestUpdate() {
		if (requesting || requested) return;
		requesting = true;
		try {
			const res = await api.post<{ sent: number; failed: number }>('/api/v1/telemetry/request', {});
			if (res.sent > 0) {
				toasts.show('Request sent');
				requested = true;
				cooldownTimer = window.setTimeout(() => (requested = false), 15_000);
				// Their app usually answers within a few seconds — check again soon.
				followUpTimer = window.setTimeout(() => void refresh(false), 8_000);
			} else {
				toasts.show(`Couldn't send — ${otherName} has notifications off.`, 'error');
			}
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't send the request."), 'error');
		} finally {
			requesting = false;
		}
	}

	onMount(() => {
		const poller = createVisiblePoller(() => refresh(false), 30_000);
		poller.start();
		const ticker = window.setInterval(() => (nowMs = Date.now()), 15_000);
		void refresh(true);
		return () => {
			poller.stop();
			clearInterval(ticker);
			clearTimeout(cooldownTimer);
			clearTimeout(followUpTimer);
		};
	});

	let presence = $derived(presenceLabel(other?.lastSeenAt, other?.appState, nowMs));
	let otherAge = $derived(otherMarker ? timeAgo(otherMarker.recordedAt, nowMs) : '');
	let selfAge = $derived(selfMarker ? timeAgo(selfMarker.recordedAt, nowMs) : '');
	let spots24h = $derived(self?.sampleCount24h ?? 0);
</script>

<svelte:head>
	<title>Live map · Annoy Me</title>
</svelte:head>

<main class="screen page-pad">
	<a href="/" class="link-quiet mb-3 inline-flex items-center gap-1.5 text-sm">
		<Icon name="chevron-left" size={16} /> Home
	</a>
	<header class="flex items-end justify-between gap-3 pt-2">
		<div>
			<p class="eyebrow">live location</p>
			<h1 class="mt-1 text-[32px] leading-none">Live map</h1>
		</div>
		{#if other && !otherPaused}
			<span class="pill {presence.active ? 'pill-mint' : 'pill-soft'} mb-1">{presence.text}</span>
		{/if}
	</header>

	<p class="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
		{#if otherMarker}
			{otherName}'s last spot:
			<span class="font-semibold text-[var(--ink)]">{formatCoords(otherMarker.lat, otherMarker.lon)}</span>
			· {otherAge}
		{:else if otherPaused}
			{otherName} isn't sharing their location.
		{:else}
			No location from {otherName} yet.
		{/if}
	</p>

	<!-- Distance between the two latest spots (adapts m/km or ft/mi to the distance and region) -->
	{#if distanceLabel}
		<div
			class="card-pop-sm mt-3 flex items-center gap-3 p-3.5"
			aria-label="Distance between you and {otherName}: {distanceLabel}"
		>
			<span
				class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				aria-hidden="true"
			>
				<Icon name="route" size={21} />
			</span>
			<div class="min-w-0">
				<p class="font-display text-[21px] leading-tight">{distanceLabel} apart</p>
				<p class="text-xs leading-snug text-[var(--ink-soft)]">
					Straight-line distance between your last spots.
				</p>
			</div>
		</div>
	{:else if !loading && (selfMarker || otherMarker)}
		<p class="mt-3 rounded-[16px] border-2 border-dashed border-[var(--hairline)] px-3.5 py-2.5 text-xs leading-snug text-[var(--ink-soft)]">
			Distance between you shows here once you both have a shared spot.
		</p>
	{/if}

	{#if loading && !self && !other}
		<div class="mt-5 skeleton h-[48dvh] min-h-[300px] w-full !rounded-[24px]"></div>
	{:else if loadError && !self}
		<div class="card-pop mt-5 p-5">
			<div class="flex items-center gap-3">
				<Pip size={64} pose="sleepy" soft />
				<div>
					<p class="font-display text-[17px] leading-tight">Couldn't load the map</p>
					<p class="text-sm text-[var(--ink-soft)]">{loadError}</p>
				</div>
			</div>
			<button type="button" class="btn btn-sm mt-4" onclick={() => refresh(true)}>
				<Icon name="refresh" size={16} /> Try again
			</button>
		</div>
	{:else}
		<div class="relative isolate mt-4 h-[48dvh] max-h-[520px] min-h-[300px]">
			<MapView
				bind:this={mapRef}
				{layers}
				fitKey="live-map"
				ariaLabel={`Map of your and ${otherName}'s last known positions`}
			/>
			<button
				type="button"
				class="icon-btn card-pop-sm absolute right-3 top-3 z-[900] !h-11 !w-11"
				aria-label="Recenter map"
				onclick={() => mapRef?.recenter()}
			>
				<Icon name="map-pin" size={20} />
			</button>
		</div>

		<!-- Who's on the map and when their spot last changed -->
		<div class="mt-3 flex flex-wrap items-center gap-2 text-xs text-[var(--ink-soft)]">
			<span class="pill pill-ghost">
				<span
					class="inline-block h-2.5 w-2.5 rounded-full border border-[var(--pop-border)]"
					style="background: {myColor};"
				></span>
				You ·
				{#if selfPaused}
					off
				{:else if selfMarker}
					{selfAge}
				{:else}
					no spot yet
				{/if}
			</span>
			<span class="pill pill-ghost">
				<span
					class="inline-block h-2.5 w-2.5 rounded-full border border-[var(--pop-border)]"
					style="background: {otherColor};"
				></span>
				{otherName} ·
				{#if otherPaused}
					off
				{:else if otherMarker}
					{otherAge}
				{:else}
					no spot yet
				{/if}
			</span>
		</div>

		<!-- Ask the other person to share a fresh spot -->
		<div class="mt-3 flex items-center justify-between gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--paper)] px-3.5 py-3">
			<p class="min-w-0 text-xs leading-snug text-[var(--ink-soft)]">
				Sends {otherName} a notification to share a fresh spot.
			</p>
			<button
				type="button"
				class="btn btn-sm btn-sky shrink-0"
				disabled={requesting || requested}
				onclick={requestUpdate}
			>
				<Icon name={requested ? 'check' : 'bell'} size={15} />
				{requesting ? 'Sending…' : requested ? 'Request sent' : 'Request update!'}
			</button>
		</div>

		<!-- Your own sharing controls -->
		{#if self}
			<section class="card-pop-sm mt-4 p-4" aria-label="Your sharing">
				{#if self.sharing.locationEnabled}
					<div class="flex flex-wrap items-center justify-between gap-3">
						<div class="min-w-0">
							<p class="font-display text-[17px] leading-tight">Sharing is on</p>
							<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
								Updates every {me?.config.locationIntervalMinutes ?? 5} min while this app is open. {otherName} can
								see your location.
							</p>
						</div>
						<button type="button" class="btn btn-sm btn-sky shrink-0" onclick={shareNow}>
							<Icon name="map-pin" size={16} /> Share now
						</button>
					</div>
					{#if geoMessage}
						<p
							class="mt-3 rounded-[14px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3 py-2 text-sm font-medium"
							role="status"
						>
							{geoMessage}
						</p>
					{/if}
					<p class="mt-3 text-xs leading-relaxed text-[var(--ink-soft)]">
						Only while this app is open · {spots24h} spot{spots24h === 1 ? '' : 's'} in the last 24 h{#if telemetry.outboxCount > 0}
							· {telemetry.outboxCount} waiting to upload{/if}.
					</p>
				{:else}
					<div class="flex items-center gap-3">
						<span
							class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)]"
						>
							<Icon name="pause" size={20} />
						</span>
						<div class="min-w-0 flex-1">
							<p class="font-display text-[17px] leading-tight">Your location is off</p>
							<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
								{otherName} can't see your location. Turn it on in Settings → Sharing to share again.
							</p>
						</div>
					</div>
				{/if}
				<a class="link-quiet mt-3 inline-block text-sm" href="/settings">Sharing settings</a>
			</section>
		{/if}
	{/if}

	<p class="mt-5 text-center text-[11px] leading-relaxed text-[var(--ink-soft)]">
		Map data © OpenStreetMap contributors · Tiles by OpenFreeMap. Locations refresh only while each person's app is open.
	</p>
</main>

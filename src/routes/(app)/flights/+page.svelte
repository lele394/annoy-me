<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { flightsStore } from '#lib/client/flights.svelte.ts';
	import { formatClock, formatTargetDateTime, timeAgo } from '#lib/client/format.ts';
	import { readLiveEvent } from '#lib/client/live-events.ts';
	import { online } from '#lib/client/online.svelte.ts';
	import { createVisiblePoller } from '#lib/client/poller.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { DEFAULT_ACCENTS, resolveAccentColor } from '#lib/shared/accents.ts';
	import {
		MAX_TRACKED_FLIGHTS,
		flightDisplayName,
		flightStatusLabel,
		formatFlightDuration,
		type Flight,
		type FlightAirport,
		type FlightDetailResponse,
		type FlightLookup,
		type FlightLookupResponse,
		type FlightMapEntry,
		type FlightMapResponse,
		type FlightRefreshResponse
	} from '#lib/shared/flights.ts';
	import { LIVE_EVENT_NAME } from '#lib/shared/live-events.ts';
	import type { Role } from '#lib/shared/types.ts';
	import AirportPicker from '#lib/components/flights/AirportPicker.svelte';
	import FlightMap from '#lib/components/flights/FlightMap.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import Sheet from '#lib/components/Sheet.svelte';

	let me = $derived(session.me);
	let myRole = $derived<Role>(me?.user.role ?? 'owner');
	let otherRole = $derived<Role>(myRole === 'owner' ? 'partner' : 'owner');
	let otherName = $derived(me?.partner?.displayName ?? 'them');
	let myColor = $derived(resolveAccentColor(myRole, me?.user.accentColor));
	let otherColor = $derived(
		me?.partner?.accentColor ?? resolveAccentColor(otherRole, DEFAULT_ACCENTS[otherRole])
	);
	let colors = $derived<Record<Role, string>>({
		owner: myRole === 'owner' ? myColor : otherColor,
		partner: myRole === 'partner' ? myColor : otherColor
	});
	let names = $derived<Record<Role, string>>({
		owner: myRole === 'owner' ? 'You' : otherName,
		partner: myRole === 'partner' ? 'You' : otherName
	});
	let offline = $derived(online.offline || session.readOnly);

	let flights = $derived(flightsStore.flights);
	let tracked = $derived(flightsStore.tracked);
	let history = $derived(flightsStore.history);
	let trackedCount = $derived(tracked.length);
	let atLimit = $derived(trackedCount >= MAX_TRACKED_FLIGHTS);

	let mapFlights = $state<FlightMapEntry[]>([]);
	let mapLoading = $state(false);
	let mapError = $state<string | null>(null);
	let selectedFlightId = $state<string | null>(null);
	let mapSection: HTMLElement | undefined = $state();
	let nowMs = $state(Date.now());
	let busyId = $state<string | null>(null);
	let refreshing = $state(false);

	let flightNumber = $state('');
	let originAirport = $state<FlightAirport | null>(null);
	let destinationAirport = $state<FlightAirport | null>(null);
	let departureLocal = $state(defaultDepartureInput());
	let alreadyLanded = $state(false);
	let lookup = $state<FlightLookup | null>(null);
	let lookupBusy = $state(false);
	let lookupError = $state<string | null>(null);
	let addBusy = $state(false);
	let addError = $state<string | null>(null);
	let manualMode = $derived(!flightNumber.trim());
	let historyOnly = $derived(alreadyLanded || manualMode);

	let editOpen = $state(false);
	let editFlight = $state<Flight | null>(null);
	let editOrigin = $state<FlightAirport | null>(null);
	let editDestination = $state<FlightAirport | null>(null);
	let editDeparture = $state('');
	let editBusy = $state(false);
	let editError = $state<string | null>(null);

	function defaultDepartureInput(): string {
		const now = new Date();
		const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
		return local.toISOString().slice(0, 16);
	}

	function applyDepartureDefault(): void {
		const ms = Date.parse(departureLocal);
		alreadyLanded = Number.isFinite(ms) && ms < Date.now() - 60 * 60 * 1000;
	}

	function onFlightNumberInput(): void {
		const hadLookup = lookup !== null;
		lookup = null;
		lookupError = null;
		addError = null;
		// Airports prefilled from a previous lookup belong to that flight number; clear them when
		// the number changes (manual picks made before typing a number are kept).
		if (hadLookup) {
			originAirport = null;
			destinationAirport = null;
		}
	}

	function isoToLocalInput(iso: string): string {
		const date = new Date(iso);
		if (Number.isNaN(date.getTime())) return defaultDepartureInput();
		const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
		return local.toISOString().slice(0, 16);
	}

	function openEdit(flight: Flight): void {
		editFlight = flight;
		editOrigin = flight.origin;
		editDestination = flight.destination;
		editDeparture = isoToLocalInput(flight.departureAt);
		editError = null;
		editOpen = true;
	}

	function closeEdit(): void {
		if (editBusy) return;
		editOpen = false;
		editFlight = null;
		editError = null;
	}

	async function saveEdit(): Promise<void> {
		const flight = editFlight;
		if (!flight || editBusy) return;
		if (!editOrigin || !editDestination) {
			editError = 'Pick both origin and destination airports.';
			return;
		}
		const ms = Date.parse(editDeparture);
		if (!Number.isFinite(ms)) {
			editError = 'Pick a valid departure date and time.';
			return;
		}
		editBusy = true;
		editError = null;
		try {
			const res = await api.patch<FlightDetailResponse>(`/api/v1/flights/${flight.id}`, {
				origin: editOrigin.iata,
				destination: editDestination.iata,
				departureAt: new Date(ms).toISOString()
			});
			toasts.show(`${flightDisplayName(res.flight)} updated`, 'success');
			editOpen = false;
			editFlight = null;
			await reloadAll();
		} catch (err) {
			editError = errorMessage(err, "Couldn't update that flight.");
		} finally {
			editBusy = false;
		}
	}

	async function loadMap(): Promise<void> {
		if (offline) return;
		mapLoading = true;
		try {
			const res = await api.get<FlightMapResponse>('/api/v1/flights/map');
			mapFlights = res.flights;
			mapError = null;
		} catch (err) {
			if (mapFlights.length === 0) mapError = errorMessage(err, "Couldn't load the flight map.");
		} finally {
			mapLoading = false;
		}
	}

	async function reloadAll(): Promise<void> {
		await Promise.all([flightsStore.refresh(), loadMap()]);
	}

	async function findFlight(): Promise<void> {
		const num = flightNumber.trim();
		if (!num) {
			lookupError = 'Enter a flight number like BA117 or BAW117.';
			return;
		}
		lookupBusy = true;
		lookupError = null;
		lookup = null;
		addError = null;
		try {
			const res = await api.get<FlightLookupResponse>(
				`/api/v1/flights/lookup?number=${encodeURIComponent(num)}`
			);
			lookup = res.lookup;
			// Prefill the manual override pickers with the queried route; they stay editable.
			originAirport = res.lookup.origin;
			destinationAirport = res.lookup.destination;
		} catch (err) {
			lookupError = errorMessage(err, "Couldn't look up that flight.");
		} finally {
			lookupBusy = false;
		}
	}

	async function addFlight(): Promise<void> {
		if (addBusy) return;
		const num = flightNumber.trim();
		if (!num && (!originAirport || !destinationAirport)) {
			addError =
				'Enter a flight number, or pick both origin and destination airports for a manual flight.';
			return;
		}
		if (!historyOnly && atLimit) {
			addError = `You can track up to ${MAX_TRACKED_FLIGHTS} flights at once. Mark one as landed or add this as history.`;
			return;
		}
		const depMs = Date.parse(departureLocal);
		if (!Number.isFinite(depMs)) {
			addError = 'Pick a valid departure date and time.';
			return;
		}
		addBusy = true;
		addError = null;
		try {
			const res = await api.post<FlightDetailResponse>('/api/v1/flights', {
				...(num ? { flightNumber: num } : {}),
				...(originAirport ? { origin: originAirport.iata } : {}),
				...(destinationAirport ? { destination: destinationAirport.iata } : {}),
				departureAt: new Date(depMs).toISOString(),
				alreadyLanded: historyOnly
			});
			const label = flightDisplayName(res.flight);
			toasts.show(
				historyOnly ? `${label} added to flight history` : `Tracking ${label}`,
				'success'
			);
			flightNumber = '';
			originAirport = null;
			destinationAirport = null;
			lookup = null;
			lookupError = null;
			departureLocal = defaultDepartureInput();
			alreadyLanded = false;
			await reloadAll();
		} catch (err) {
			addError = errorMessage(err, "Couldn't add that flight.");
		} finally {
			addBusy = false;
		}
	}

	async function refreshLive(): Promise<void> {
		if (refreshing || offline) return;
		refreshing = true;
		try {
			const res = await api.post<FlightRefreshResponse>('/api/v1/flights/refresh', {});
			flightsStore.apply(res.flights);
			await loadMap();
			toasts.show(
				res.polled
					? res.updated > 0
						? 'Live flight positions updated'
						: 'Checked — no new live signal yet'
					: 'Flights are already up to date'
			);
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't refresh flights."), 'error');
		} finally {
			refreshing = false;
		}
	}

	async function markLanded(flight: Flight): Promise<void> {
		if (busyId || offline) return;
		busyId = flight.id;
		try {
			await api.patch<FlightDetailResponse>(`/api/v1/flights/${flight.id}`, { status: 'landed' });
			toasts.show(`${flightDisplayName(flight)} marked landed`, 'success');
			await reloadAll();
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't update that flight."), 'error');
		} finally {
			busyId = null;
		}
	}

	async function removeFlight(flight: Flight): Promise<void> {
		if (busyId || offline) return;
		if (
			!window.confirm(
				`Delete ${flightDisplayName(flight)} (${flight.origin.iata} → ${flight.destination.iata})?`
			)
		) {
			return;
		}
		busyId = flight.id;
		try {
			await api.del(`/api/v1/flights/${flight.id}`);
			if (selectedFlightId === flight.id) selectedFlightId = null;
			toasts.show(`${flightDisplayName(flight)} deleted`);
			await reloadAll();
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't delete that flight."), 'error');
		} finally {
			busyId = null;
		}
	}

	async function showOnMap(flight: Flight): Promise<void> {
		selectedFlightId = flight.id;
		await tick();
		mapSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	function statusPill(flight: Flight): string {
		if (flight.status === 'active') return 'pill-mint';
		if (flight.status === 'scheduled') return 'pill-soft';
		return 'pill-ghost';
	}

	function addedLabel(flight: Flight): string {
		return flight.addedBy === myRole ? 'added by you' : `added by ${otherName}`;
	}

	function durationOf(flight: Flight): string {
		if (!flight.takeoffAt || !flight.landedAt) return '';
		return formatFlightDuration(Date.parse(flight.landedAt) - Date.parse(flight.takeoffAt));
	}

	function liveSummary(flight: Flight): string {
		if (flight.live?.onGround) return 'On the ground';
		if (flight.status === 'active') return 'Waiting for live signal…';
		if (flight.status === 'scheduled') {
			return Date.parse(flight.departureAt) > nowMs
				? 'Live tracking starts 30 min before departure.'
				: 'Waiting for ADS-B signal…';
		}
		return flight.landedAt ? `Landed ${formatTargetDateTime(flight.landedAt)}` : 'Added as history';
	}

	onMount(() => {
		void reloadAll();
		const onLive = (event: Event) => {
			if (readLiveEvent(event)?.type === 'flight') void reloadAll();
		};
		const onResumed = () => void reloadAll();
		window.addEventListener(LIVE_EVENT_NAME, onLive);
		window.addEventListener('am:resumed', onResumed);
		const poller = createVisiblePoller(() => void reloadAll(), 60_000);
		poller.start();
		const ticker = window.setInterval(() => {
			nowMs = Date.now();
		}, 15_000);
		return () => {
			window.removeEventListener(LIVE_EVENT_NAME, onLive);
			window.removeEventListener('am:resumed', onResumed);
			poller.stop();
			clearInterval(ticker);
		};
	});
</script>

<svelte:head>
	<title>Flights · Annoy Me</title>
</svelte:head>

<main class="screen page-pad">
	<a href="/" class="link-quiet mb-3 inline-flex items-center gap-1.5 text-sm">
		<Icon name="chevron-left" size={16} /> Home
	</a>
	<header class="flex items-end justify-between gap-3 pt-2">
		<div>
			<h1 class="text-[32px] leading-none">Flights</h1>
		</div>
		<span class="pill pill-soft mb-1">
			{trackedCount}/{MAX_TRACKED_FLIGHTS} tracked
		</span>
	</header>
	<p class="mt-2 text-sm leading-relaxed text-[var(--ink-soft)]">
		Add a flight number, follow takeoff and landing live, and keep every route on one map.
	</p>

	{#if offline}
		<div
			class="mt-3 flex items-start gap-2.5 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--butter-soft)] px-3.5 py-3 text-sm leading-relaxed"
			role="status"
		>
			<Icon name="wifi-off" size={18} class="mt-0.5 shrink-0" />
			<span>
				Offline — showing the last flights loaded on this device. Adding, live updates and the map
				need a connection.
			</span>
		</div>
	{/if}

	<!-- Add a flight (free adsbdb route lookup + live adsb.lol state) -->
	<section class="card-pop mt-4 p-4" aria-labelledby="add-flight-heading" data-flight-form>
		<div class="flex items-start gap-3">
			<span
				class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
				aria-hidden="true"
			>
				<Icon name="plane" size={21} />
			</span>
			<div class="min-w-0">
				<h2 id="add-flight-heading" class="font-display text-[19px] leading-tight">Add a flight</h2>
				<p class="mt-0.5 text-xs leading-relaxed text-[var(--ink-soft)]">
					Search a flight number (IATA or ICAO, e.g. BA117 or BAW117), or enter origin, destination
					and date/time manually when a looked-up route is wrong or for an old flight. Up to
					{MAX_TRACKED_FLIGHTS} flights can be tracked live at once.
				</p>
			</div>
		</div>

		<div class="mt-4 grid gap-3">
			<label class="block">
				<span class="field-label">
					Flight number
					<span class="font-medium normal-case text-[var(--ink-soft)]">(optional)</span>
				</span>
				<div class="flex gap-2">
					<input
						class="input min-w-0 flex-1 uppercase"
						type="text"
						inputmode="text"
						autocomplete="off"
						autocapitalize="characters"
						spellcheck="false"
						placeholder="BA117"
						maxlength="12"
						bind:value={flightNumber}
						oninput={onFlightNumberInput}
						data-flight-number
					/>
					<button
						type="button"
						class="btn btn-sm btn-sky shrink-0"
						disabled={lookupBusy || !flightNumber.trim() || offline}
						onclick={() => void findFlight()}
						data-flight-lookup
					>
						<Icon name="search" size={15} /> {lookupBusy ? 'Finding…' : 'Find'}
					</button>
				</div>
			</label>

			<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
				<AirportPicker
					label="Origin airport"
					field="origin"
					value={originAirport}
					disabled={offline || addBusy}
					onchange={(airport) => {
						originAirport = airport;
						addError = null;
					}}
				/>
				<AirportPicker
					label="Destination airport"
					field="destination"
					value={destinationAirport}
					disabled={offline || addBusy}
					onchange={(airport) => {
						destinationAirport = airport;
						addError = null;
					}}
				/>
			</div>
			<p class="text-[11px] leading-relaxed text-[var(--ink-soft)]">
				Leave the flight number empty to add a manual history flight (origin, destination and
				date/time are enough). When a lookup gives a wrong route, edit either airport here — your
				picks override the lookup.
			</p>

			<label class="block">
				<span class="field-label">Departure date &amp; time</span>
				<input
					class="input"
					type="datetime-local"
					bind:value={departureLocal}
					oninput={applyDepartureDefault}
					data-flight-departure
				/>
			</label>

			<label class="flex items-start gap-2.5 text-sm leading-snug">
				<input
					type="checkbox"
					class="mt-0.5 h-4 w-4 shrink-0 accent-[var(--coral)]"
					checked={historyOnly}
					disabled={manualMode}
					onchange={(event) => (alreadyLanded = event.currentTarget.checked)}
					data-flight-already-landed
				/>
				<span>
					{manualMode ? 'Manual entry — saved to history only' : 'Already flown — add to history only'}
					<span class="block text-xs text-[var(--ink-soft)]">
						{manualMode
							? 'No flight number means no live tracking; it will land straight in your flight history.'
							: `Skips live tracking and doesn't use one of the ${MAX_TRACKED_FLIGHTS} tracked slots.`}
					</span>
				</span>
			</label>

			{#if lookupError}
				<p
					class="rounded-[12px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3 py-2 text-xs font-medium"
					role="alert"
					data-flight-lookup-error
				>
					{lookupError}
				</p>
			{/if}

			{#if lookup}
				<div
					class="rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--paper)] p-3"
					data-flight-lookup-result
				>
					<div class="flex items-start justify-between gap-2">
						<div class="min-w-0">
							<p class="font-display text-[17px] leading-tight">
								{lookup.flightNumber}
								{#if lookup.callsignIcao && lookup.callsignIcao !== lookup.flightNumber}
									<span class="text-[var(--ink-soft)]"> · {lookup.callsignIcao}</span>
								{/if}
							</p>
							<p class="mt-0.5 text-xs text-[var(--ink-soft)]">
								{lookup.airline?.name ?? 'Airline unknown'}
							</p>
						</div>
						<span class="pill pill-soft !px-2 !py-0.5 !text-[11px]">Route found</span>
					</div>
					<p class="mt-3 font-display text-[19px] leading-none">
						{lookup.origin.iata} <span class="text-[var(--ink-soft)]">→</span> {lookup.destination.iata}
					</p>
					<p class="mt-1 text-xs leading-snug text-[var(--ink-soft)]">
						{lookup.origin.city || lookup.origin.name} → {lookup.destination.city || lookup.destination.name}
					</p>
					<p class="mt-1 text-[11px] leading-snug text-[var(--ink-soft)]">
						Origin and destination are prefilled above — edit either if this route is wrong.
					</p>
					<p class="mt-2 text-xs leading-snug text-[var(--ink-soft)]">
						{#if lookup.live}
							{#if lookup.live.onGround}
								On the ground right now
							{:else}
								Live now: {#if lookup.live.altitudeFt !== null}{Math.round(lookup.live.altitudeFt).toLocaleString()} ft{/if}{#if lookup.live.altitudeFt !== null && lookup.live.groundSpeedKt !== null} · {/if}{#if lookup.live.groundSpeedKt !== null}{Math.round(lookup.live.groundSpeedKt)} kt{/if}
							{/if}
						{:else}
							Not visible on ADS-B right now — it will be picked up once airborne.
						{/if}
					</p>
				</div>
			{/if}

			{#if addError}
				<p
					class="rounded-[12px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3 py-2 text-xs font-medium"
					role="alert"
					data-flight-add-error
				>
					{addError}
				</p>
			{/if}

			{#if !historyOnly && atLimit}
				<p class="text-xs leading-snug text-[var(--ink-soft)]" data-flight-limit-note>
					{trackedCount} of {MAX_TRACKED_FLIGHTS} tracking slots are in use — mark one landed or add this
					flight as history.
				</p>
			{/if}

			<button
				type="button"
				class="btn btn-primary btn-block"
				disabled={addBusy ||
					offline ||
					(!historyOnly && atLimit) ||
					(!flightNumber.trim() && (!originAirport || !destinationAirport))}
				onclick={() => void addFlight()}
				data-flight-add
			>
				<Icon name={addBusy ? 'hourglass' : 'plus'} size={17} />
				{addBusy ? 'Adding…' : historyOnly ? 'Add to history' : 'Track this flight'}
			</button>
		</div>

		<p class="mt-3 text-[11px] leading-relaxed text-[var(--ink-soft)]">
			Route data from adsbdb.com · live positions from adsb.lol (ODbL) · airport data from OurAirports
			(public domain). Flight numbers are the only data sent to those public APIs; manual entries make
			no external lookup.
		</p>
	</section>

	<!-- Tracked flights -->
	<section class="mt-5" aria-labelledby="tracked-flights-heading">
		<div class="flex items-center justify-between gap-2">
			<h2 id="tracked-flights-heading" class="font-display text-[21px] leading-tight">
				In the air &amp; upcoming
			</h2>
			<button
				type="button"
				class="btn btn-sm btn-quiet"
				disabled={refreshing || offline || tracked.length === 0}
				onclick={() => void refreshLive()}
				data-flight-refresh
			>
				<Icon name={refreshing ? 'hourglass' : 'refresh'} size={15} />
				{refreshing ? 'Refreshing…' : 'Refresh live'}
			</button>
		</div>

		{#if tracked.length === 0}
			<div class="card-pop-sm mt-3 p-4 text-sm leading-relaxed text-[var(--ink-soft)]" data-flight-tracked-empty>
				{#if flightsStore.loading && !flightsStore.loaded}
					Loading flights…
				{:else}
					No flights being tracked right now. Add a flight above to follow takeoff, live position and
					landing.
				{/if}
			</div>
		{:else}
			<div class="mt-3 space-y-3" data-flight-tracked-list>
				{#each tracked as flight (flight.id)}
					{@render flightCard(flight, false)}
				{/each}
			</div>
		{/if}
	</section>

	<!-- All flights map -->
	<section class="mt-6 scroll-mt-4" aria-labelledby="flights-map-heading" bind:this={mapSection} data-flight-map-section>
		<div class="flex flex-wrap items-end justify-between gap-2">
			<div>
				<h2 id="flights-map-heading" class="font-display text-[21px] leading-tight">All flights map</h2>
				<p class="mt-0.5 text-xs text-[var(--ink-soft)]">
					Every route you two took — coloured by who added it.
				</p>
			</div>
			{#if selectedFlightId}
				<button
					type="button"
					class="btn btn-sm btn-quiet"
					onclick={() => (selectedFlightId = null)}
					data-flight-map-show-all
				>
					Show all flights
				</button>
			{/if}
		</div>
		<div class="mt-3 flex flex-wrap items-center gap-2 text-xs text-[var(--ink-soft)]" data-flight-map-legend>
			<span class="pill pill-ghost">
				<span
					class="inline-block h-2.5 w-2.5 rounded-full border border-[var(--pop-border)]"
					style="background: {colors[myRole]};"
				></span>
				You
			</span>
			<span class="pill pill-ghost">
				<span
					class="inline-block h-2.5 w-2.5 rounded-full border border-[var(--pop-border)]"
					style="background: {colors[otherRole]};"
				></span>
				{otherName}
			</span>
			{#if mapFlights.length > 0}
				<span class="ml-auto">{mapFlights.length} flight{mapFlights.length === 1 ? '' : 's'}</span>
			{/if}
		</div>
		<div class="relative mt-3 h-[50dvh] max-h-[560px] min-h-[320px]">
			{#if mapError && mapFlights.length === 0}
				<div class="card-pop-sm flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-[var(--ink-soft)]">
					<Icon name="plane" size={28} />
					<p>{mapError}</p>
					<button type="button" class="btn btn-sm" onclick={() => void loadMap()}>
						<Icon name="refresh" size={15} /> Try again
					</button>
				</div>
			{:else if mapLoading && mapFlights.length === 0}
				<div class="skeleton h-full w-full !rounded-[22px]"></div>
			{:else}
				<FlightMap
					flights={mapFlights}
					{colors}
					{names}
					fitId={selectedFlightId}
					ariaLabel="Map of all flights you added"
				/>
			{/if}
		</div>
		<p class="mt-2 text-center text-[11px] leading-relaxed text-[var(--ink-soft)]">
			Map data © OpenStreetMap contributors · Tiles by OpenFreeMap
		</p>
	</section>

	<!-- History -->
	<section class="mt-6" aria-labelledby="flight-history-heading">
		<div class="flex items-baseline justify-between gap-2">
			<h2 id="flight-history-heading" class="font-display text-[21px] leading-tight">Flight history</h2>
			<span class="text-xs text-[var(--ink-soft)]" data-flight-history-count>{history.length} flight{history.length === 1 ? '' : 's'}</span>
		</div>
		{#if history.length === 0}
			<p class="card-pop-sm mt-3 p-4 text-sm leading-relaxed text-[var(--ink-soft)]" data-flight-history-empty>
				No past flights yet. Landed flights and anything added as “Already flown” show up here.
			</p>
		{:else}
			<div class="mt-3 space-y-3" data-flight-history-list>
				{#each history as flight (flight.id)}
					{@render flightCard(flight, true)}
				{/each}
			</div>
		{/if}
	</section>

	<p class="mt-6 text-center text-[11px] leading-relaxed text-[var(--ink-soft)]">
		Flight route data by adsbdb.com · live ADS-B by adsb.lol (ODbL) · airport data by OurAirports
		(public domain). Free, no account needed.
	</p>
</main>

<Sheet open={editOpen && editFlight !== null} title="Edit flight" onclose={closeEdit}>
	<div class="space-y-3" data-flight-edit-form>
		<p class="text-xs leading-relaxed text-[var(--ink-soft)]">
			Set origin, destination and departure date/time manually — useful when the looked-up route was
			wrong or for old flights. Both people can edit any flight.
		</p>
		<div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
			<AirportPicker
				label="Origin airport"
				field="origin"
				value={editOrigin}
				disabled={editBusy}
				onchange={(airport) => {
					editOrigin = airport;
					editError = null;
				}}
			/>
			<AirportPicker
				label="Destination airport"
				field="destination"
				value={editDestination}
				disabled={editBusy}
				onchange={(airport) => {
					editDestination = airport;
					editError = null;
				}}
			/>
		</div>
		<label class="block">
			<span class="field-label">Departure date &amp; time</span>
			<input
				class="input"
				type="datetime-local"
				bind:value={editDeparture}
				data-flight-edit-departure
			/>
		</label>
		{#if editError}
			<p
				class="rounded-[12px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3 py-2 text-xs font-medium"
				role="alert"
				data-flight-edit-error
			>
				{editError}
			</p>
		{/if}
		<div class="flex flex-wrap justify-end gap-2 pt-1">
			<button type="button" class="btn btn-sm" disabled={editBusy} onclick={closeEdit}>
				Cancel
			</button>
			<button
				type="button"
				class="btn btn-sm btn-primary"
				disabled={editBusy || !editOrigin || !editDestination}
				onclick={() => void saveEdit()}
				data-flight-edit-save
			>
				<Icon name="check" size={14} /> {editBusy ? 'Saving…' : 'Save changes'}
			</button>
		</div>
	</div>
</Sheet>

{#snippet flightCard(flight: Flight, historical: boolean)}
	<article
		class="card-pop-sm p-4"
		data-flight-card
		data-flight-id={flight.id}
		data-flight-status={flight.status}
		data-flight-history={historical ? 'true' : 'false'}
	>
		<div class="flex gap-3">
			<span
				class="w-1.5 shrink-0 self-stretch rounded-full"
				style="background: {colors[flight.addedBy]};"
				aria-hidden="true"
			></span>
			<div class="min-w-0 flex-1">
				<div class="flex items-start justify-between gap-2">
					<div class="min-w-0">
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
							<h3 class="font-display text-[21px] leading-none" data-flight-number-label>
								{flightDisplayName(flight)}
							</h3>
							<span class="pill {statusPill(flight)} !px-2 !py-0.5 !text-[11px]" data-flight-status-pill>
								{flightStatusLabel(flight.status, flight.live)}
							</span>
						</div>
						<p class="mt-1 text-xs text-[var(--ink-soft)]">
							{flight.airline?.name ?? 'Flight'} · {addedLabel(flight)}
						</p>
					</div>
					<button
						type="button"
						class="icon-btn !h-8 !w-8 shrink-0"
						aria-label="Show {flightDisplayName(flight)} on the map"
						title="Show on map"
						data-flight-show-map
						onclick={() => void showOnMap(flight)}
					>
						<Icon name="map-pin" size={16} />
					</button>
				</div>

				<div class="mt-3" data-flight-route>
					<p class="font-display text-[19px] leading-none">
						{flight.origin.iata}
						<span class="text-[var(--ink-soft)]"> → </span>
						{flight.destination.iata}
					</p>
					<p class="mt-1 truncate text-xs text-[var(--ink-soft)]">
						{flight.origin.city || flight.origin.name} → {flight.destination.city || flight.destination.name}
					</p>
				</div>

				<p class="mt-2 text-xs font-medium text-[var(--ink-soft)]" data-flight-departure-label>
					{formatTargetDateTime(flight.departureAt)}
				</p>

				{#if historical}
					{#if flight.takeoffAt || flight.landedAt}
						<p class="mt-2 text-xs text-[var(--ink-soft)]" data-flight-times>
							{#if flight.takeoffAt}Took off {formatClock(flight.takeoffAt)}{/if}
							{#if flight.takeoffAt && flight.landedAt} · {/if}
							{#if flight.landedAt}Landed {formatClock(flight.landedAt)}{/if}
							{#if durationOf(flight)} · {durationOf(flight)}{/if}
						</p>
					{:else}
						<p class="mt-2 text-xs text-[var(--ink-soft)]" data-flight-times>
							Added to history{flight.landedAt ? ` · landed ${formatTargetDateTime(flight.landedAt)}` : ''}
						</p>
					{/if}
				{:else}
					{#if flight.live}
						<div class="mt-2 flex flex-wrap gap-1.5 text-[11px]" data-flight-live>
							{#if flight.live.onGround}
								<span class="pill pill-soft !px-2 !py-0.5 !text-[11px]">On the ground</span>
							{:else}
								{#if flight.live.altitudeFt !== null}
									<span class="pill pill-ghost !px-2 !py-0.5 !text-[11px]">
										{Math.round(flight.live.altitudeFt).toLocaleString()} ft
									</span>
								{/if}
								{#if flight.live.groundSpeedKt !== null}
									<span class="pill pill-ghost !px-2 !py-0.5 !text-[11px]">
										{Math.round(flight.live.groundSpeedKt)} kt
									</span>
								{/if}
								{#if flight.live.headingDeg !== null}
									<span class="pill pill-ghost !px-2 !py-0.5 !text-[11px]">
										{Math.round(flight.live.headingDeg)}°
									</span>
								{/if}
								{#if flight.live.aircraftType}
									<span class="pill pill-ghost !px-2 !py-0.5 !text-[11px]">{flight.live.aircraftType}</span>
								{/if}
							{/if}
							<span class="pill pill-ghost !px-2 !py-0.5 !text-[11px]">
								seen {timeAgo(flight.live.seenAt, nowMs)}
							</span>
						</div>
					{:else}
						<p class="mt-2 text-xs text-[var(--ink-soft)]" data-flight-live>
							{liveSummary(flight)}
						</p>
					{/if}
					{#if flight.takeoffAt || flight.landedAt}
						<p class="mt-2 text-xs text-[var(--ink-soft)]" data-flight-times>
							{#if flight.takeoffAt}Took off {formatClock(flight.takeoffAt)}{/if}
							{#if flight.takeoffAt && flight.landedAt} · {/if}
							{#if flight.landedAt}Landed {formatClock(flight.landedAt)}{/if}
							{#if durationOf(flight)} · {durationOf(flight)}{/if}
						</p>
					{/if}
				{/if}

				<div class="mt-3 flex flex-wrap items-center gap-2">
					{#if !historical}
						<button
							type="button"
							class="btn btn-sm"
							disabled={busyId === flight.id || offline}
							onclick={() => void markLanded(flight)}
							data-flight-mark-landed
						>
							<Icon name="check" size={14} /> Mark landed
						</button>
					{/if}
					<button
						type="button"
						class="btn btn-sm btn-quiet"
						disabled={busyId === flight.id || offline}
						onclick={() => openEdit(flight)}
						data-flight-edit
					>
						<Icon name="pencil" size={14} /> Edit
					</button>
					<button
						type="button"
						class="btn btn-sm btn-quiet"
						disabled={busyId === flight.id || offline}
						onclick={() => void removeFlight(flight)}
						data-flight-delete
					>
						<Icon name="trash" size={14} /> Delete
					</button>
				</div>
			</div>
		</div>
	</article>
{/snippet}

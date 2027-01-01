<script lang="ts">
	// Home "Flights" widget: quick access to the currently tracked flights (up to 4) and a link to
	// the full /flights page (add flight, live tracking, all-flights map, history). The app-wide
	// flightsStore is kept fresh by the layout (boot, SSE flight hints, 60 s poller).
	import { flightsStore } from '#lib/client/flights.svelte.ts';
	import { formatTargetDateTime } from '#lib/client/format.ts';
	import { flightDisplayName, flightStatusLabel, type Flight } from '#lib/shared/flights.ts';
	import type { Role } from '#lib/shared/types.ts';
	import HomeWidget from '../home/HomeWidget.svelte';
	import Icon from '../Icon.svelte';

	interface Props {
		myRole: Role;
		otherName: string;
		myColor: string;
		otherColor: string;
		offline?: boolean;
	}

	let { myRole, otherName, myColor, otherColor, offline = false }: Props = $props();

	let expanded = $state(false);
	let tracked = $derived(flightsStore.tracked);
	let history = $derived(flightsStore.history);
	let primary = $derived(tracked[0] ?? null);
	let colors = $derived<Record<Role, string>>({
		owner: myRole === 'owner' ? myColor : otherColor,
		partner: myRole === 'partner' ? myColor : otherColor
	});
	let summaryText = $derived.by(() => {
		if (flightsStore.loading && !flightsStore.loaded) return '…';
		if (primary) {
			if (tracked.length > 1) return `${tracked.length} flights · ${flightDisplayName(primary)}`;
			return `${flightDisplayName(primary)} · ${flightStatusLabel(primary.status, primary.live)}`;
		}
		if (history.length > 0) return `${history.length} flight${history.length === 1 ? '' : 's'} logged`;
		return 'No flights yet';
	});

	function flightLine(flight: Flight): string {
		if (flight.live) {
			if (flight.live.onGround) return 'On the ground';
			const parts: string[] = [];
			if (flight.live.altitudeFt !== null) {
				parts.push(`${Math.round(flight.live.altitudeFt).toLocaleString()} ft`);
			}
			if (flight.live.groundSpeedKt !== null) {
				parts.push(`${Math.round(flight.live.groundSpeedKt)} kt`);
			}
			return parts.length > 0 ? parts.join(' · ') : 'Live now';
		}
		if (flight.status === 'scheduled') return `Departs ${formatTargetDateTime(flight.departureAt)}`;
		if (flight.status === 'active') return 'Waiting for live signal…';
		return flight.landedAt ? `Landed ${formatTargetDateTime(flight.landedAt)}` : 'Flown';
	}
</script>

<HomeWidget
	id="flights"
	label="Flights"
	icon="plane"
	tone="bg-[var(--sky)] text-[var(--on-accent)]"
	bind:expanded
>
	{#snippet summary()}
		<span class="block overflow-hidden text-ellipsis whitespace-nowrap text-[13px] font-medium text-[var(--ink-soft)]">
			{summaryText}
		</span>
	{/snippet}
	{#snippet actions()}
		<a
			href="/flights"
			class="icon-btn !h-9 !w-9 no-underline"
			aria-label="Open flight tracker"
			title="Open flight tracker"
			data-flights-open
		>
			<Icon name="plane" size={18} />
		</a>
	{/snippet}

	{#if tracked.length > 0}
		<div class="space-y-3" data-flight-widget-list>
			{#each tracked as flight (flight.id)}
				<div class="flex items-start gap-2.5" data-flight-widget-row data-flight-id={flight.id}>
					<span
						class="mt-1.5 inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--pop-border)]"
						style="background: {colors[flight.addedBy]};"
						aria-hidden="true"
					></span>
					<div class="min-w-0 flex-1">
						<div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
							<span class="font-display text-[15px] font-semibold leading-tight">
								{flightDisplayName(flight)}
							</span>
							<span class="text-xs font-semibold text-[var(--ink-soft)]">
								{flight.origin.iata} → {flight.destination.iata}
							</span>
							<span class="pill pill-ghost !px-2 !py-0.5 !text-[10px]">
								{flightStatusLabel(flight.status, flight.live)}
							</span>
						</div>
						<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
							{flightLine(flight)}
						</p>
					</div>
				</div>
			{/each}
		</div>
	{:else}
		<div class="flex items-start gap-3">
			<span
				class="inline-flex h-[34px] w-[34px] flex-none items-center justify-center rounded-[12px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] text-[var(--ink)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
				aria-hidden="true"
			>
				<Icon name="plane" size={20} />
			</span>
			<div class="min-w-0 flex-1">
				<p class="font-display text-[17px] leading-tight">No flights tracked</p>
				<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
					{#if history.length > 0}
						{history.length} flight{history.length === 1 ? '' : 's'} in history — add your next flight to
						follow it live.
					{:else}
						Add a flight number to follow takeoff, landing and the route on the map.
					{/if}
				</p>
			</div>
		</div>
	{/if}
	<a href="/flights" class="btn btn-primary btn-sm mt-3" data-flights-widget-open>
		<Icon name="plane" size={15} /> Open flight tracker
	</a>
	{#if offline}
		<p class="mt-2 text-xs text-[var(--ink-soft)]">Live updates need a connection.</p>
	{/if}
</HomeWidget>

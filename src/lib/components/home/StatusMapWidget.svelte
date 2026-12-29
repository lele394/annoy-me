<script lang="ts">
	// Home widget: the other person's status and the live-map preview together.
	// Collapsed it is one line: their name + presence (+ distance apart when both have a spot).
	// Expanded it shows the full status detail and the "Open the live map" card.
	import type { LocationInfo, PersonStatus } from '#lib/shared/types.ts';
	import { presenceLabel, timeAgo } from '#lib/client/format.ts';
	import { formatDistance, haversineMeters } from '#lib/shared/distance.ts';
	import Icon from '../Icon.svelte';
	import Pip from '../Pip.svelte';
	import StatusCard from '../StatusCard.svelte';
	import HomeWidget from './HomeWidget.svelte';

	interface Props {
		status: PersonStatus | null;
		/** Our own latest shared spot (for the distance apart). */
		selfLocation: LocationInfo | null;
		otherName: string;
		otherColor: string;
		myColor: string;
		nowMs: number;
		loading?: boolean;
		offline?: boolean;
	}

	let {
		status,
		selfLocation,
		otherName,
		otherColor,
		myColor,
		nowMs,
		loading = false,
		offline = false
	}: Props = $props();

	let expanded = $state(false);

	let title = $derived(status?.displayName || otherName);
	let presence = $derived(status ? presenceLabel(status.lastSeenAt, status.appState, nowMs) : null);
	let distanceMeters = $derived(
		selfLocation && status?.location ? haversineMeters(selfLocation, status.location) : null
	);
	let distanceLabel = $derived(
		distanceMeters !== null && Number.isFinite(distanceMeters)
			? formatDistance(distanceMeters)
			: null
	);
	let summaryText = $derived.by(() => {
		if (status && presence) {
			const parts = [presence.text];
			if (distanceLabel && status.location) parts.push(`${distanceLabel} apart`);
			return parts.join(' · ');
		}
		if (loading) return 'Loading…';
		return offline ? 'Offline' : 'Unavailable';
	});
	let mapSubtitle = $derived.by(() => {
		if (offline) return 'Last saved spots — live map needs a connection';
		if (!status) return 'See where you both are';
		if (!status.sharing.locationEnabled) return 'Sharing is paused';
		if (!status.location) return 'No location yet';
		return `Updated ${timeAgo(status.location.recordedAt, nowMs)}`;
	});
</script>

<HomeWidget id="status-map" label={title} icon="user" tone="bg-[var(--card)] text-[var(--ink)]" bind:expanded>
	{#snippet leading()}
		<span
			class="block h-3.5 w-3.5 rounded-full border-2 border-[var(--pop-border)]"
			style="background: {otherColor};"
		></span>
	{/snippet}
	{#snippet summary()}
		{summaryText}
	{/snippet}

	{#if status}
		<StatusCard {status} {nowMs} color={otherColor} embedded />
		{#if offline}
			<p class="mt-2.5 text-xs leading-relaxed text-[var(--ink-soft)]">
				Offline — showing the last status saved on this device. It refreshes when you reconnect.
			</p>
		{/if}
	{:else if loading}
		<div class="space-y-3" aria-hidden="true">
			<div class="skeleton h-5 w-28"></div>
			<div class="skeleton h-8 w-44"></div>
			<div class="skeleton h-14 w-full"></div>
		</div>
	{:else}
		<div class="flex items-center gap-3">
			<Pip size={56} pose="sleepy" soft />
			<div>
				<p class="font-display text-[16px] leading-tight">
					{offline ? "Can't check on them right now" : "Couldn't load their status"}
				</p>
				<p class="text-sm text-[var(--ink-soft)]">
					{offline
						? "You're offline. This will refresh when you reconnect."
						: 'It will show up again in a moment.'}
				</p>
			</div>
		</div>
	{/if}

	<a
		href="/map"
		class="mt-3 flex items-center gap-3 rounded-[18px] border-2 border-[var(--pop-border)] bg-[var(--paper)] p-3 shadow-[2px_2px_0_0_var(--pop-shadow)] transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
	>
		<span
			class="relative flex h-14 w-16 shrink-0 items-center justify-center overflow-hidden rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--sky-soft)]"
			aria-hidden="true"
		>
			<svg width="64" height="56" viewBox="0 0 64 56" fill="none">
				<path
					d="M8 44 C 18 44 16 28 26 28 C 36 28 34 14 50 14"
					stroke={myColor}
					stroke-width="4"
					stroke-linecap="round"
					stroke-dasharray="0.5 8"
				/>
				<circle cx="50" cy="14" r="7" fill={otherColor} stroke="var(--pop-border)" stroke-width="2.5" />
				<circle cx="8" cy="44" r="4" fill="var(--butter)" stroke="var(--pop-border)" stroke-width="2.5" />
			</svg>
		</span>
		<span class="min-w-0 flex-1">
			<span class="font-display text-[16px] leading-tight">{offline ? 'Map (offline)' : 'Open the live map'}</span>
			{#if offline}
				<span class="block truncate text-sm text-[var(--ink-soft)]">{mapSubtitle}</span>
			{:else if distanceLabel && status?.location}
				<span class="block truncate text-sm text-[var(--ink-soft)]">
					<span class="font-display text-[14px] font-semibold text-[var(--ink)]">{distanceLabel} apart</span>
					· Updated {timeAgo(status.location.recordedAt, nowMs)}
				</span>
			{:else}
				<span class="block truncate text-sm text-[var(--ink-soft)]">{mapSubtitle}</span>
			{/if}
		</span>
		<Icon name="chevron-right" size={20} class="shrink-0 text-[var(--ink-soft)]" />
	</a>
</HomeWidget>

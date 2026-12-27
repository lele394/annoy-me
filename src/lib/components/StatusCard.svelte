<script lang="ts">
	import type { PersonStatus } from '#lib/shared/types.ts';
	import { formatCoords, presenceLabel, timeAgo } from '#lib/client/format.ts';
	import Icon from './Icon.svelte';

	interface Props {
		status: PersonStatus;
		nowMs: number;
		/** The other person's chosen accent colour. */
		color?: string;
	}

	let { status, nowMs, color = 'var(--sky)' }: Props = $props();

	let presence = $derived(presenceLabel(status.lastSeenAt, status.appState, nowMs));
	let location = $derived(status.location);
	let locationAge = $derived(location ? timeAgo(location.recordedAt, nowMs) : '');
	let paused = $derived(!status.sharing.locationEnabled);
</script>

<article class="card-pop overflow-hidden">
	<!-- header -->
	<div class="flex items-start justify-between gap-3 px-5 pt-5">
		<div>
			<p class="eyebrow">how they're doing</p>
			<h2 class="mt-1 flex items-center gap-2 text-[26px] leading-none">
				<span
					class="h-3.5 w-3.5 shrink-0 rounded-full border-2 border-[var(--pop-border)]"
					style="background: {color};"
					aria-hidden="true"
				></span>
				{status.displayName}
			</h2>
		</div>
		<span class="pill {presence.active ? 'pill-mint' : 'pill-soft'} mt-1">
			{#if presence.active}
				<span class="relative flex h-2.5 w-2.5">
					<span
						class="absolute inline-flex h-full w-full rounded-full bg-[var(--on-accent)] opacity-60"
						style="animation: pulse-soft 1.4s ease-in-out infinite"
					></span>
					<span class="relative inline-flex h-2.5 w-2.5 rounded-full bg-[var(--on-accent)]"></span>
				</span>
			{:else}
				<Icon name="clock" size={13} />
			{/if}
			{presence.text}
		</span>
	</div>

	<div class="px-5 pb-5 pt-4">
		{#if paused}
			<div
				class="flex items-center gap-3 rounded-[18px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] p-4"
			>
				<span
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)]"
				>
					<Icon name="pause" size={20} />
				</span>
				<div>
					<p class="font-display text-[17px] leading-tight">Sharing is paused</p>
					<p class="text-sm text-[var(--ink-soft)]">They're not sharing their location or status right now.</p>
				</div>
			</div>
		{:else}
			<!-- last known position -->
			<div class="flex items-center gap-3">
				<span
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
					style="background: {color};"
				>
					<Icon name="map-pin" size={21} />
				</span>
				<div class="min-w-0 flex-1">
					<p class="eyebrow">Last known spot</p>
					{#if location}
						<p class="truncate font-display text-[17px] leading-tight">{formatCoords(location.lat, location.lon)}</p>
						<p class="truncate text-xs text-[var(--ink-soft)]">
							Updated {locationAge}{#if location.accuracyM && location.accuracyM > 100}
								· ± {Math.round(location.accuracyM)} m{/if}
						</p>
					{:else}
						<p class="font-display text-[17px] leading-tight">No location yet</p>
						<p class="text-xs text-[var(--ink-soft)]">It appears here once their app shares a position.</p>
					{/if}
				</div>
			</div>

			<hr class="dashed-divider" />

			<div class="grid grid-cols-1 gap-3">
				<!-- battery (heart-rate tile is hidden for now) -->
				<div class="flex items-center gap-2.5 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--paper)] px-3 py-2.5">
					<span
						class="flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)]"
					>
						<Icon name="battery" size={18} />
					</span>
					<div class="min-w-0">
						<p class="eyebrow text-[10px]">Battery</p>
						<p class="truncate font-display text-[17px] leading-tight">
							{#if status.batteryPct !== null}
								{status.batteryPct}%{#if status.charging}<span class="text-[13px] font-medium"> ⚡</span>{/if}
							{:else}
								—
							{/if}
						</p>
					</div>
				</div>
			</div>
		{/if}
	</div>
</article>

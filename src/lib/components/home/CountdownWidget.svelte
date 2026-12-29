<script lang="ts">
	// Home widget: the shared countdown "until we see each other again".
	// Collapsed it is a single line — title (label or "Countdown") + compact timer. Expanded it
	// shows the detailed CountdownCard (unit tiles, target date, Edit / Clear / Set + the sheet).
	import type { Countdown, Role } from '#lib/shared/types.ts';
	import { countdownBetween, formatCountdownCompact } from '#lib/shared/countdown.ts';
	import CountdownCard from '../CountdownCard.svelte';
	import HomeWidget from './HomeWidget.svelte';

	interface Props {
		countdown: Countdown | null;
		/** Server-corrected "now" in ms (ticks every second in the parent). */
		nowMs: number;
		myRole: Role;
		otherName: string;
		offline?: boolean;
		onchanged: (next: Countdown | null, serverTime?: string) => void;
	}

	let { countdown, nowMs, myRole, otherName, offline = false, onchanged }: Props = $props();

	let expanded = $state(false);

	let targetMs = $derived(countdown ? Date.parse(countdown.targetAt) : Number.NaN);
	let parts = $derived(countdown ? countdownBetween(nowMs, targetMs) : null);
	let label = $derived(countdown?.label.trim() || 'Countdown');
	let summaryText = $derived(
		countdown && parts ? (parts.expired ? "It's time! 🎉" : formatCountdownCompact(parts)) : 'Not set'
	);
</script>

<HomeWidget
	id="countdown"
	label={label}
	icon="hourglass"
	tone="bg-[var(--coral)] text-[var(--on-accent)]"
	bind:expanded
>
	{#snippet summary()}
		{summaryText}
	{/snippet}

	<CountdownCard
		{countdown}
		{nowMs}
		{myRole}
		{otherName}
		{offline}
		{onchanged}
		embedded
	/>
</HomeWidget>

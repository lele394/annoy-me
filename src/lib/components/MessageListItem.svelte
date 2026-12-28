<script lang="ts">
	import type { Message, Role } from '#lib/shared/types.ts';
	import { formatClock, formatDurationMs, kindLabel } from '#lib/client/format.ts';
	import { isVideoMime } from '#lib/shared/media.ts';
	import Icon from './Icon.svelte';
	import KindTile from './KindTile.svelte';

	interface Props {
		message: Message;
		viewerRole: Role;
		otherName: string;
		/** The sender's chosen accent colour (dot next to their name). */
		senderColor?: string;
		onopen: (message: Message) => void;
	}

	let { message, viewerRole, otherName, senderColor = 'var(--sky)', onopen }: Props = $props();

	let own = $derived(message.sender === viewerRole);
	let unread = $derived(!own && message.readAt === null);
	let senderName = $derived(own ? 'You' : otherName);
	let video = $derived(message.kind === 'picture' && isVideoMime(message.media?.mime));
	let label = $derived(video ? 'Video' : kindLabel(message.kind));
	let snippet = $derived.by(() => {
		if (message.kind === 'voice') {
			if (message.body?.trim()) return message.body;
			const duration = message.media?.durationMs;
			return duration ? formatDurationMs(duration) : 'Voice message';
		}
		if (message.kind === 'picture' || message.kind === 'drawing') {
			return message.body?.trim()
				? message.body
				: message.kind === 'picture'
					? video
						? 'Sent a video'
						: 'Sent a picture'
					: 'Sent a drawing';
		}
		return message.body ?? '';
	});
</script>

<button
	type="button"
	onclick={() => onopen(message)}
	class="card-pop-sm flex w-full items-center gap-3 px-3.5 py-3 text-left transition-transform active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
	aria-label={`${unread ? 'Unread ' : ''}${senderName}: ${label} at ${formatClock(message.createdAt)}`}
>
	<KindTile kind={message.kind} {video} />
	<span class="min-w-0 flex-1">
		<span class="flex items-center gap-2">
			<span
				class="h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--pop-border)]"
				style="background: {senderColor};"
				aria-hidden="true"
			></span>
			<span class="truncate font-display text-[15px] font-semibold leading-tight">{senderName}</span>
			<span class="shrink-0 text-xs leading-tight text-[var(--ink-soft)]">· {label}</span>
			{#if unread}
				<span
					class="h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--pop-border)] bg-[var(--coral)]"
					aria-hidden="true"
				></span>
			{/if}
			<span class="ml-auto shrink-0 pl-1 text-xs text-[var(--ink-soft)]">{formatClock(message.createdAt)}</span>
		</span>
		<span
			class="mt-1 flex items-center gap-2 text-sm leading-snug {unread
				? 'font-semibold text-[var(--ink)]'
				: 'text-[var(--ink-soft)]'}"
		>
			<span class="truncate">{snippet}</span>
			{#if own}
				<span class="ml-auto flex shrink-0 items-center gap-1 text-[11px] text-[var(--ink-soft)]">
					{#if message.readAt}
						<Icon name="check" size={13} stroke={2.5} /> Read
					{:else}
						Sent
					{/if}
				</span>
			{:else if message.location}
				<span class="ml-auto shrink-0" title="Has a saved location" aria-label="Has a saved location">
					<Icon name="map-pin" size={14} class="text-[var(--ink-soft)]" />
				</span>
			{/if}
		</span>
	</span>
</button>

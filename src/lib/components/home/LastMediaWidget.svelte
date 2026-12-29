<script lang="ts">
	// Home widget (top): the last image or video sent through Send (photo, video or drawing).
	// It starts expanded so the latest photo/video is visible immediately; collapsing it turns it
	// into a compact line with a small thumbnail. Expanded it shows the media inline with its
	// caption and buttons to open the full detail sheet or the History timeline.
	import type { Message, Role } from '#lib/shared/types.ts';
	import { dayLabel, formatClock, timeAgo } from '#lib/client/format.ts';
	import { isVideoMime } from '#lib/shared/media.ts';
	import Icon from '../Icon.svelte';
	import HomeWidget from './HomeWidget.svelte';

	interface Props {
		/** Newest image/video message from either person (null when none was sent yet). */
		message: Message | null;
		viewerRole: Role;
		otherName: string;
		nowMs: number;
		loading?: boolean;
		/** Offline mode: cached images still show; a video falls back to its saved poster. */
		offline?: boolean;
		/** Open the message detail sheet (page handles marking it read). */
		onopen: (message: Message) => void;
	}

	let { message, viewerRole, otherName, nowMs, loading = false, offline = false, onopen }: Props = $props();

	// The Last media widget is the exception to the collapsed-by-default Home widgets: its photo/
	// video preview is the primary content, so it starts open and can still be collapsed on tap.
	let expanded = $state(true);

	let media = $derived(message?.media ?? null);
	let video = $derived(isVideoMime(media?.mime));
	let label = $derived(
		!message
			? 'Last media'
			: video
				? 'Last video'
				: message.kind === 'drawing'
					? 'Last drawing'
					: 'Last photo'
	);
	let senderName = $derived(message ? (message.sender === viewerRole ? 'You' : otherName) : '');
	let summaryText = $derived(
		message
			? `${senderName} · ${timeAgo(message.createdAt, nowMs)}`
			: loading
				? 'Loading…'
				: 'Nothing yet'
	);
</script>

<HomeWidget
	id="last-media"
	label={label}
	icon={video ? 'video' : 'image'}
	tone="bg-[var(--sky)] text-[var(--on-accent)]"
	bind:expanded
>
	{#snippet leading()}
		{#if media}
			<img src={media.thumbUrl} alt="" class="block h-full w-full object-cover" decoding="async" />
		{:else}
			<Icon name="image" size={17} />
		{/if}
	{/snippet}
	{#snippet summary()}
		{summaryText}
	{/snippet}

	{#if message && media}
		<figure
			class="overflow-hidden rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
		>
			{#if video && offline}
				<img
					src={media.thumbUrl}
					alt={message.body?.trim() || 'Saved video poster'}
					class="block max-h-[300px] w-full bg-black object-contain"
					decoding="async"
				/>
				<figcaption class="bg-[var(--card)] px-3 py-2 text-xs leading-relaxed text-[var(--ink-soft)]">
					Saved poster — video playback needs a connection.
				</figcaption>
			{:else if video}
				<!-- svelte-ignore a11y_media_has_caption -->
				<video
					src={media.fullUrl}
					poster={media.thumbUrl}
					controls
					playsinline
					preload="metadata"
					class="block max-h-[300px] w-full bg-black object-contain"
					aria-label={message.body?.trim() || 'Video'}
				></video>
			{:else}
				<img
					src={media.fullUrl}
					alt={message.body?.trim() || label}
					class="block max-h-[300px] w-full object-contain"
					decoding="async"
				/>
			{/if}
		</figure>

		{#if message.body?.trim()}
			<p class="mt-2.5 whitespace-pre-wrap break-words text-sm italic leading-relaxed text-[var(--ink-soft)]">
				{message.body}
			</p>
		{/if}

		<p class="mt-2.5 text-xs leading-relaxed text-[var(--ink-soft)]">
			From <span class="font-semibold text-[var(--ink)]">{senderName}</span>
			· {dayLabel(message.createdAt, nowMs)} · {formatClock(message.createdAt)} ·
			{timeAgo(message.createdAt, nowMs)}
			{#if offline && !video}
				· saved on this device
			{/if}
		</p>

		<div class="mt-3 flex flex-wrap items-center gap-2">
			<button type="button" class="btn btn-sm btn-sky" onclick={() => message && onopen(message)}>
				<Icon name="expand" size={15} /> Open details
			</button>
			<a class="btn btn-sm" href="/history">
				<Icon name="clock" size={15} /> History
			</a>
		</div>
	{:else if loading}
		<div class="space-y-2.5" aria-hidden="true">
			<div class="skeleton h-36 w-full !rounded-[16px]"></div>
			<div class="skeleton h-3.5 w-2/5"></div>
		</div>
	{:else}
		<div
			class="flex items-center gap-3 rounded-[16px] border-2 border-dashed border-[var(--hairline)] bg-[var(--sunken)] px-3.5 py-3"
		>
			<span
				class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--card)] text-[var(--ink)]"
				aria-hidden="true"
			>
				<Icon name="image" size={20} />
			</span>
			<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
				Photos and videos you send each other show up here.
			</p>
		</div>
		{#if offline}
			<p class="mt-3 text-xs leading-relaxed text-[var(--ink-soft)]">
				Sending photos and videos needs a connection.
			</p>
		{:else}
			<a class="btn btn-sm mt-3" href="/send/picture">
				<Icon name="image" size={15} /> Send a photo or video
			</a>
		{/if}
	{/if}
</HomeWidget>

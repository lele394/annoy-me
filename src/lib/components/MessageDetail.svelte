<script lang="ts">
	import type { Message, Role } from '#lib/shared/types.ts';
	import { dayLabel, formatClock, formatCoords, formatDurationMs } from '#lib/client/format.ts';
	import { DEFAULT_ACCENTS } from '#lib/shared/accents.ts';
	import { audioExtension, imageExtension, isAudioMime, isVideoMime, videoExtension } from '#lib/shared/media.ts';
	import AnswerInChat from './AnswerInChat.svelte';
	import Icon from './Icon.svelte';
	import KindTile from './KindTile.svelte';
	import StorageFootprint from './StorageFootprint.svelte';

	interface Props {
		message: Message;
		viewerRole: Role;
		otherName: string;
		canDelete?: boolean;
		busy?: boolean;
		/** The sender's chosen accent colour (dot next to their name). */
		senderColor?: string;
		/** Accent colours for the likes row (viewer's colour + the other person's colour). */
		myColor?: string;
		otherColor?: string;
		ondelete?: (message: Message) => void;
		/** Like / unlike this picture, video, drawing or voice message as the signed-in person (the other person's like is separate). */
		onfavorite?: (message: Message, favorite: boolean) => void | Promise<void>;
	}

	let {
		message,
		viewerRole,
		otherName,
		canDelete = false,
		busy = false,
		senderColor = 'var(--sky)',
		myColor = DEFAULT_ACCENTS[viewerRole],
		otherColor = DEFAULT_ACCENTS[viewerRole === 'owner' ? 'partner' : 'owner'],
		ondelete,
		onfavorite
	}: Props = $props();

	let favoriting = $state(false);
	let video = $derived(message.kind === 'picture' && isVideoMime(message.media?.mime));
	let canFavorite = $derived(
		(message.kind === 'picture' || message.kind === 'drawing' || message.kind === 'voice') &&
			Boolean(message.media)
	);
	let likeEntries = $derived.by(() => {
		const otherRole: Role = viewerRole === 'owner' ? 'partner' : 'owner';
		return [
			{ role: viewerRole, liked: message.likes[viewerRole], color: myColor, label: 'you' },
			{ role: otherRole, liked: message.likes[otherRole], color: otherColor, label: otherName }
		];
	});

	async function toggleFavorite() {
		if (favoriting || !onfavorite) return;
		favoriting = true;
		try {
			await onfavorite(message, !message.favorite);
		} finally {
			favoriting = false;
		}
	}

	let own = $derived(message.sender === viewerRole);
	let senderName = $derived(own ? 'You' : otherName);
	let storage = $derived.by(() => {
		const media = message.media;
		if (!media) return null;
		const audio = isAudioMime(media.mime);
		const thumbBytes = Math.max(0, media.storageBytes - media.sizeBytes);
		return {
			totalBytes: media.storageBytes,
			fullBytes: media.sizeBytes,
			thumbBytes: audio ? 0 : thumbBytes,
			fullLabel: audio
				? 'Voice recording'
				: video
					? 'Video'
					: message.kind === 'drawing'
						? 'Drawing'
						: 'Photo',
			thumbLabel: video ? 'Poster' : 'Thumbnail'
		};
	});
	let location = $derived(message.location);
	let mapUrl = $derived(
		location
			? `https://www.openstreetmap.org/?mlat=${location.lat.toFixed(6)}&mlon=${location.lon.toFixed(6)}#map=16/${location.lat.toFixed(5)}/${location.lon.toFixed(5)}`
			: ''
	);
	let deleteNoun = $derived(
		message.kind === 'voice'
			? 'voice message'
			: message.kind === 'drawing'
				? 'doodle'
				: video
					? 'video'
					: message.kind === 'picture'
						? 'picture'
						: message.kind === 'silent'
							? 'quiet note'
							: 'message'
	);
	let confirmingDelete = $state(false);
	let shownSeq = $state<number | null>(null);

	// A different card in the same mounted sheet must never inherit an armed delete confirmation.
	$effect(() => {
		const seq = message.seq;
		if (shownSeq === seq) return;
		const hadSeq = shownSeq !== null;
		shownSeq = seq;
		if (hadSeq) confirmingDelete = false;
	});
</script>

<div class="space-y-4">
	<div class="flex items-center gap-3">
		<KindTile kind={message.kind} {video} />
		<div class="min-w-0 flex-1">
			{#if message.readAt}
				<p class="flex items-center gap-1 font-display text-lg leading-tight" data-message-status="read">
					<Icon name="check" size={18} stroke={2.5} class="shrink-0 text-[var(--mint)]" />
					<span>{formatClock(message.readAt)}</span>
				</p>
			{:else}
				<p class="font-display text-lg leading-tight text-[var(--ink-soft)]" data-message-status="pending">
					pending
				</p>
			{/if}
			<p class="flex items-center gap-1.5 text-xs text-[var(--ink-soft)]">
				<span
					class="h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--pop-border)]"
					style="background: {senderColor};"
					aria-hidden="true"
				></span>
				from {senderName} · {dayLabel(message.createdAt)} · {formatClock(message.createdAt)}
			</p>
		</div>
		{#if canFavorite}
			<div class="flex shrink-0 items-center gap-1.5" data-message-likes>
				<span class="flex shrink-0 flex-col items-center justify-center" role="group" aria-label="Likes">
					{#each likeEntries as entry (entry.role)}
						<span
							class="flex h-[18px] w-[18px] items-center justify-center"
							style={entry.liked
								? `color: ${entry.color};`
								: 'color: var(--ink-soft); opacity: 0.3;'}
							title={entry.liked ? `Liked by ${entry.label}` : `Not liked by ${entry.label}`}
							role="img"
							aria-label={entry.liked ? `Liked by ${entry.label}` : `Not liked by ${entry.label}`}
							data-message-like={entry.role}
							data-liked={entry.liked ? 'true' : 'false'}
						>
							<Icon name="heart" size={15} stroke={entry.liked ? 2.6 : 2} />
						</span>
					{/each}
				</span>
				{#if onfavorite}
					<button
						type="button"
						class="icon-btn card-pop-sm !h-10 !w-10 shrink-0"
						style={message.favorite ? `background: ${myColor}; color: var(--on-accent);` : ''}
						aria-pressed={message.favorite}
						aria-label={message.favorite ? 'Remove your like' : 'Like this'}
						aria-busy={favoriting}
						title={message.favorite ? 'Remove your like' : 'Like this'}
						disabled={favoriting}
						data-message-favorite
						onclick={toggleFavorite}
					>
						<Icon name="heart" size={19} stroke={message.favorite ? 2.5 : 2} />
					</button>
				{/if}
			</div>
		{/if}
	</div>

	{#if message.media}
		{#if isAudioMime(message.media.mime)}
			<div
				class="rounded-[20px] border-2 border-[var(--pop-border)] bg-[var(--butter-soft)] p-3.5 shadow-[3px_3px_0_0_var(--pop-shadow)]"
			>
				<div class="flex items-center gap-3">
					<span
						class="flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px] border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
						aria-hidden="true"
					>
						<Icon name="mic" size={21} />
					</span>
					<div class="min-w-0 flex-1">
						<p class="font-display text-[17px] leading-tight">Voice message</p>
						{#if message.media.durationMs}
							<p class="text-xs text-[var(--ink-soft)]">{formatDurationMs(message.media.durationMs)}</p>
						{/if}
					</div>
				</div>
				<!-- svelte-ignore a11y_media_has_caption -->
				<audio
					src={message.media.fullUrl}
					controls
					preload="metadata"
					class="mt-3 w-full"
					aria-label="Voice message recording"
				></audio>
			</div>
		{:else if video}
			<figure
				class="overflow-hidden rounded-[20px] border-2 border-[var(--pop-border)] bg-black shadow-[3px_3px_0_0_var(--pop-shadow)]"
			>
				<!-- svelte-ignore a11y_media_has_caption -->
				<video
					src={message.media.fullUrl}
					poster={message.media.thumbUrl}
					controls
					playsinline
					preload="metadata"
					class="block max-h-[58dvh] w-full bg-black object-contain"
					aria-label={message.body ?? 'Video shared with you'}
				></video>
			</figure>
		{:else}
			<figure
				class="overflow-hidden rounded-[20px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[3px_3px_0_0_var(--pop-shadow)]"
			>
				<img
					src={message.media.fullUrl}
					alt={message.body ?? 'Photo shared with you'}
					class="block max-h-[58dvh] w-full object-contain"
				/>
			</figure>
		{/if}
	{/if}

	{#if message.body}
		<p
			class="whitespace-pre-wrap break-words text-[17px] leading-relaxed {message.media
				? 'italic text-[var(--ink-soft)]'
				: 'font-medium'}"
		>
			{message.body}
		</p>
	{/if}

	<AnswerInChat {message} {viewerRole} />

	{#if location}
		<div class="flex items-center gap-3 rounded-[18px] border-2 border-[var(--hairline)] bg-[var(--paper)] px-3.5 py-3">
			<span
				class="flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border-2 border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
			>
				<Icon name="map-pin" size={19} />
			</span>
			<div class="min-w-0 flex-1">
				<p class="eyebrow text-[10px]">Saved location</p>
				<p class="font-display text-[16px] leading-tight">{formatCoords(location.lat, location.lon)}</p>
				<p class="text-xs text-[var(--ink-soft)]">
					{location.source === 'exif'
						? "From the photo's own GPS tags"
						: 'From the sender’s device location'}{#if location.source === 'device' && location.accuracyM}{' '}· ± {Math.round(location.accuracyM)} m{/if}
				</p>
			</div>
			<a
				class="btn btn-sm btn-sky shrink-0"
				href={mapUrl}
				target="_blank"
				rel="noopener noreferrer"
				aria-label="Open this location in OpenStreetMap"
			>
				Map ↗
			</a>
		</div>
	{/if}

	{#if message.media || (canDelete && ondelete)}
		<div class="flex flex-wrap items-center justify-between gap-2" data-message-actions>
			{#if message.media}
				<a
					class="btn btn-sm"
					href={message.media.originalUrl}
					download={`annoy-${message.seq}.${isAudioMime(message.media.mime)
						? audioExtension(message.media.mime)
						: video
							? videoExtension(message.media.mime)
							: imageExtension(message.media.mime)}`}
					rel="noopener"
					data-message-download
				>
					<Icon name="download" size={16} />
					{isAudioMime(message.media.mime) ? 'Save voice message' : video ? 'Save video' : 'Save image'}
				</a>
			{/if}
			{#if canDelete && ondelete}
				<button
					type="button"
					class="btn btn-danger btn-sm"
					disabled={busy}
					aria-expanded={confirmingDelete}
					data-message-delete
					onclick={() => (confirmingDelete = true)}
				>
					<Icon name="trash" size={16} /> {busy ? 'Deleting…' : 'Delete'}
				</button>
			{/if}
		</div>
	{/if}

	{#if confirmingDelete && canDelete && ondelete}
		<div
			class="rounded-[18px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] p-3"
			role="alertdialog"
			aria-label="Confirm delete"
			data-delete-confirm
		>
			<p class="font-display text-[15px] leading-tight">Delete this {deleteNoun} for good?</p>
			<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
				This removes it for both of you. This can't be undone.
			</p>
			<div class="mt-2.5 flex flex-wrap items-center gap-2">
				<button
					type="button"
					class="btn btn-sm"
					disabled={busy}
					data-delete-cancel
					onclick={() => (confirmingDelete = false)}
				>
					Cancel
				</button>
				<button
					type="button"
					class="btn btn-danger btn-sm"
					disabled={busy}
					data-delete-confirm-button
					onclick={() => {
						if (confirmingDelete) void ondelete(message);
					}}
				>
					<Icon name="trash" size={16} /> {busy ? 'Deleting…' : 'Delete for good'}
				</button>
			</div>
		</div>
	{/if}

	{#if storage}
		<StorageFootprint
			totalBytes={storage.totalBytes}
			fullLabel={storage.fullLabel}
			fullBytes={storage.fullBytes}
			thumbLabel={storage.thumbLabel}
			thumbBytes={storage.thumbBytes}
		/>
	{/if}
</div>

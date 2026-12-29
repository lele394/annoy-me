<script lang="ts">
	import { formatDurationMs } from '#lib/client/format.ts';
	import { chatReplyFallback, type ChatReplyRef, type ChatSentItem } from '#lib/shared/chat.ts';
	import { isAudioMime, isVideoMime } from '#lib/shared/media.ts';
	import type { Role } from '#lib/shared/types.ts';
	import Icon from './Icon.svelte';

	interface Props {
		reply: ChatReplyRef;
		viewerRole: Role;
		otherName: string;
		myColor: string;
		otherColor: string;
		/** Open the original item's full card as a sheet inside Chat (never leaves the Chat tab). */
		onopen: (item: ChatSentItem) => void;
		/** Older `sent`-only quotes have no snapshot yet: resolve the message by seq and open its card. */
		onopenlegacy?: (seq: number) => void;
	}

	let { reply, viewerRole, otherName, myColor, otherColor, onopen, onopenlegacy }: Props = $props();

	let item = $derived(reply.sentItem ?? null);
	let legacySeq = $derived(item ? null : (reply.sent?.seq ?? null));
	let message = $derived(item?.source === 'message' ? item.message : null);
	let trip = $derived(item?.source === 'trip' ? item.trip : null);
	let media = $derived(message?.media ?? trip?.image.media ?? null);
	let senderName = $derived(reply.sender === viewerRole ? 'You' : otherName);
	let senderColor = $derived(reply.sender === viewerRole ? myColor : otherColor);

	let isVideo = $derived(
		Boolean(
			media &&
				((message?.kind === 'picture' && isVideoMime(media.mime)) ||
					(trip && isVideoMime(media.mime)))
		)
	);
	let isAudio = $derived(Boolean(message?.kind === 'voice' && media && isAudioMime(media.mime)));
	let isImage = $derived(Boolean(media && !isVideo && !isAudio));
	let isNote = $derived(Boolean(message && (message.kind === 'silent' || message.kind === 'notify')));
	let body = $derived((message?.body ?? '').trim());
	let caption = $derived(isNote ? '' : body);

	let kindLabel = $derived.by(() => {
		if (trip) return isVideo ? 'Trip video' : 'Trip photo';
		if (!message) return 'Item';
		if (message.kind === 'silent') return 'Quiet note';
		if (message.kind === 'notify') return 'Note';
		if (message.kind === 'drawing') return 'Drawing';
		if (message.kind === 'voice') return 'Voice message';
		return isVideo ? 'Video' : 'Photo';
	});
	let legacyLabel = $derived(chatReplyFallback(reply.mediaKind, reply.sent?.kind ?? null));
	let contextLabel = $derived(
		item ? (trip ? `${kindLabel} · ${trip.title || 'Trip'}` : kindLabel) : legacyLabel
	);
	let contextIcon = $derived.by(() => {
		if (trip) return isVideo ? 'video' : 'image';
		if (message) {
			if (message.kind === 'silent') return 'send';
			if (message.kind === 'notify') return 'bell';
			if (message.kind === 'drawing') return 'pencil';
			if (message.kind === 'voice') return 'mic';
			return isVideo ? 'video' : 'image';
		}
		if (reply.sent) {
			if (reply.sent.kind === 'silent') return 'send';
			if (reply.sent.kind === 'notify') return 'bell';
			if (reply.sent.kind === 'picture') return reply.mediaKind === 'video' ? 'video' : 'image';
			if (reply.sent.kind === 'drawing') return 'pencil';
			if (reply.sent.kind === 'voice') return 'mic';
		}
		if (reply.mediaKind === 'image' || reply.mediaKind === 'sticker') return 'image';
		if (reply.mediaKind === 'video') return 'video';
		if (reply.mediaKind === 'voice') return 'mic';
		return 'note';
	});

	let mediaState = $derived(
		!item ? 'legacy' : isNote ? 'note' : isVideo ? 'video' : isAudio ? 'audio' : isImage ? 'image' : 'none'
	);
	let displaySeq = $derived(message?.seq ?? legacySeq);
	function openFromButton(): void {
		if (item) onopen(item);
		else if (legacySeq !== null) onopenlegacy?.(legacySeq);
	}

	let videoEl = $state<HTMLVideoElement | undefined>(undefined);
	let videoPlaying = $state(false);
	let videoError = $state<string | null>(null);

	function playReplyVideo(): void {
		videoError = null;
		const el = videoEl;
		if (!el) return;
		void el.play().catch(() => {
			videoError = "Couldn't play this video.";
		});
	}

	let audioEl = $state<HTMLAudioElement | undefined>(undefined);
	let audioPlaying = $state(false);
	let audioError = $state<string | null>(null);

	function toggleReplyAudio(): void {
		audioError = null;
		const el = audioEl;
		if (!el) return;
		if (audioPlaying) {
			el.pause();
			return;
		}
		void el.play().catch(() => {
			audioError = "Couldn't play this voice message.";
		});
	}
</script>

{#if item || legacySeq !== null}
	<div
		class="mb-1.5 overflow-hidden rounded-[14px] border border-[var(--hairline)] bg-[var(--paper)]"
		data-chat-reply
		data-chat-reply-source={item?.source ?? 'legacy'}
		data-chat-reply-media={mediaState}
		data-chat-reply-seq={displaySeq}
		data-chat-reply-trip={trip?.id}
		data-chat-reply-trip-image={trip?.image.id}
	>
		<div class="flex items-start gap-2 pl-2 pr-1 pt-1.5">
			<span
				class="mt-1 h-3.5 w-[3px] shrink-0 rounded-full"
				style="background: {senderColor};"
				aria-hidden="true"
			></span>
			<div class="min-w-0 flex-1 py-0.5">
				<p
					class="truncate font-display text-[11.5px] font-semibold leading-tight"
					style="color: {senderColor};"
				>
					{senderName}
				</p>
				<p class="mt-0.5 flex items-center gap-1 text-[10.5px] leading-tight text-[var(--ink-soft)]">
					<Icon name={contextIcon} size={11} class="shrink-0" />
					<span class="truncate">{contextLabel}</span>
				</p>
			</div>
			<button
				type="button"
				class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--ink-soft)] transition-colors hover:bg-[var(--sunken)] hover:text-[var(--ink)] active:scale-90"
				aria-label="Open card"
				title="Open card"
				data-chat-reply-open
				onclick={(event) => {
					event.stopPropagation();
					openFromButton();
				}}
			>
				<Icon name="expand" size={15} />
			</button>
		</div>

		<div class="px-2 pb-2 pt-1">
			{#if isNote}
				<div
					class="rounded-[10px] border border-[var(--hairline)] bg-[var(--card)] px-2.5 py-2"
					data-chat-reply-note
				>
					{#if body}
						<p class="whitespace-pre-wrap break-words text-[13px] leading-snug text-[var(--ink)]">
							{body}
						</p>
					{:else}
						<p class="text-[13px] italic leading-snug text-[var(--ink-soft)]">
							{chatReplyFallback(reply.mediaKind, message?.kind ?? null)}
						</p>
					{/if}
				</div>
			{:else if isImage && media}
				<button
					type="button"
					class="block w-[232px] max-w-full overflow-hidden rounded-[10px] border border-[var(--hairline)] bg-[var(--sunken)] text-left transition-transform active:scale-[0.98]"
					aria-label="Open card"
					data-chat-reply-image-open
					onclick={(event) => {
						event.stopPropagation();
						if (item) onopen(item);
					}}
				>
					<img
						src={media.fullUrl}
						alt={caption || (trip ? `Photo from ${trip.title || 'trip'}` : message?.kind === 'drawing' ? 'Drawing' : 'Photo')}
						class="block max-h-[230px] w-full object-cover"
						loading="lazy"
						draggable="false"
						data-chat-reply-image
					/>
				</button>
			{:else if isVideo && media}
				<div
					class="relative w-[232px] max-w-full overflow-hidden rounded-[10px] border border-[var(--hairline)] bg-black"
					data-chat-reply-video
				>
					<!-- svelte-ignore a11y_media_has_caption -->
					<video
						bind:this={videoEl}
						src={media.fullUrl}
						poster={media.thumbUrl}
						playsinline
						preload="metadata"
						controls={videoPlaying}
						class="block max-h-[230px] w-full bg-black object-contain"
						aria-label={caption || (trip ? `Video from ${trip.title || 'trip'}` : 'Video')}
						onplay={() => (videoPlaying = true)}
						onpause={() => (videoPlaying = false)}
						onended={() => (videoPlaying = false)}
						onerror={() => {
							videoError = "Couldn't load this video.";
						}}
					></video>
					{#if !videoPlaying}
						<button
							type="button"
							class="absolute inset-0 flex items-center justify-center bg-black/20 transition-colors hover:bg-black/30"
							aria-label="Play video"
							title="Play video"
							data-chat-reply-play
							onclick={(event) => {
								event.stopPropagation();
								playReplyVideo();
							}}
						>
							<span
								class="flex h-11 w-11 items-center justify-center rounded-full border-2 border-white/75 bg-black/55 pl-0.5 text-white shadow-[1px_1px_0_0_rgba(0,0,0,0.25)]"
								aria-hidden="true"
							>
								<Icon name="play" size={20} />
							</span>
						</button>
					{/if}
				</div>
				{#if videoError}
					<p class="mt-1 text-[11px] font-medium text-[var(--cherry)]" role="alert">{videoError}</p>
				{/if}
			{:else if isAudio && media}
				<audio
					bind:this={audioEl}
					src={media.fullUrl}
					preload="metadata"
					class="hidden"
					aria-label="Voice message"
					onplay={() => (audioPlaying = true)}
					onpause={() => (audioPlaying = false)}
					onended={() => (audioPlaying = false)}
					onerror={() => {
						audioError = "Couldn't load this voice message.";
					}}
				></audio>
				<button
					type="button"
					class="flex w-[232px] max-w-full items-center gap-2 rounded-[10px] border border-[var(--hairline)] bg-[var(--butter-soft)] px-2 py-1.5 text-left transition-transform active:scale-[0.98]"
					aria-label={audioPlaying ? 'Pause voice message' : 'Play voice message'}
					aria-pressed={audioPlaying}
					data-chat-reply-audio-button
					onclick={(event) => {
						event.stopPropagation();
						toggleReplyAudio();
					}}
				>
					<span
						class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--butter)] text-[var(--on-accent)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
						aria-hidden="true"
					>
						<Icon name={audioPlaying ? 'pause' : 'play'} size={16} />
					</span>
					<span class="min-w-0 flex-1">
						<span class="block truncate font-display text-[13px] leading-tight">
							{audioPlaying ? 'Playing…' : 'Play voice message'}
						</span>
						{#if media.durationMs}
							<span class="block text-[10.5px] leading-tight text-[var(--ink-soft)]">
								{formatDurationMs(media.durationMs)}
							</span>
						{/if}
					</span>
				</button>
				{#if audioError}
					<p class="mt-1 text-[11px] font-medium text-[var(--cherry)]" role="alert">{audioError}</p>
				{/if}
			{:else}
				<p class="text-[13px] leading-snug text-[var(--ink-soft)]">
					{reply.preview || chatReplyFallback(reply.mediaKind, message?.kind ?? reply.sent?.kind ?? null)}
				</p>
			{/if}

			{#if caption}
				<p
					class="mt-1.5 whitespace-pre-wrap break-words text-[12.5px] italic leading-snug text-[var(--ink-soft)]"
					data-chat-reply-caption
				>
					{caption}
				</p>
			{/if}
		</div>
	</div>
{/if}

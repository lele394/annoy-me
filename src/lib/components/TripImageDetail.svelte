<script lang="ts">
	import type { Role, TripImage, TripSummary } from '#lib/shared/types.ts';
	import { formatClock, formatCoords } from '#lib/client/format.ts';
	import { DEFAULT_ACCENTS } from '#lib/shared/accents.ts';
	import {
		imageExtension,
		isVideoMime,
		mediaNoun,
		videoExtension
	} from '#lib/shared/media.ts';
	import AnswerInChat from './AnswerInChat.svelte';
	import Icon from './Icon.svelte';
	import StorageFootprint from './StorageFootprint.svelte';

	interface Props {
		image: TripImage;
		trip: Pick<TripSummary, 'id' | 'title' | 'kind'>;
		viewerRole: Role;
		otherName: string;
		/** Accent colours for the stacked likes (viewer's colour + the other person's colour). */
		myColor?: string;
		otherColor?: string;
		/** True when the viewer may remove this item from the trip (duo trip, or creator of a personal trip). */
		canDelete?: boolean;
		busy?: boolean;
		/** Show the "Open trip" shortcut (hidden while already on the trip page). */
		showOpenTrip?: boolean;
		ondelete?: (image: TripImage) => void;
		/** Like / unlike this trip photo or video as the signed-in person (the other person's like is separate). */
		onfavorite?: (image: TripImage, favorite: boolean) => void | Promise<void>;
	}

	let {
		image,
		trip,
		viewerRole,
		otherName,
		myColor = DEFAULT_ACCENTS[viewerRole],
		otherColor = DEFAULT_ACCENTS[viewerRole === 'owner' ? 'partner' : 'owner'],
		canDelete = false,
		busy = false,
		showOpenTrip = true,
		ondelete,
		onfavorite
	}: Props = $props();

	let favoriting = $state(false);
	let confirmingDelete = $state(false);
	let shownImageId = $state<string | null>(null);

	let video = $derived(isVideoMime(image.media.mime));
	let noun = $derived(mediaNoun(image.media.mime));
	let ownAdded = $derived(image.addedBy === viewerRole);
	let otherRole = $derived<Role>(viewerRole === 'owner' ? 'partner' : 'owner');
	let likeEntries = $derived([
		{ role: viewerRole, liked: image.likes[viewerRole], color: myColor, label: 'you' },
		{ role: otherRole, liked: image.likes[otherRole], color: otherColor, label: otherName }
	]);
	let location = $derived(image.location);
	let mapUrl = $derived(
		location
			? `https://www.openstreetmap.org/?mlat=${location.lat.toFixed(6)}&mlon=${location.lon.toFixed(6)}#map=16/${location.lat.toFixed(5)}/${location.lon.toFixed(5)}`
			: ''
	);
	let takenFull = $derived.by(() => {
		if (!image.takenAt) return null;
		const date = new Date(image.takenAt);
		if (Number.isNaN(date.getTime())) return null;
		const day = date.toLocaleDateString([], {
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			year: 'numeric'
		});
		return `${day} · ${formatClock(image.takenAt)}`;
	});

	// A different item shown in the same mounted sheet must never inherit an armed delete confirmation.
	$effect(() => {
		const id = image.id;
		if (shownImageId === id) return;
		const had = shownImageId !== null;
		shownImageId = id;
		if (had) confirmingDelete = false;
	});

	async function toggleFavorite() {
		if (favoriting || !onfavorite) return;
		favoriting = true;
		try {
			await onfavorite(image, !image.favorite);
		} finally {
			favoriting = false;
		}
	}
</script>

<div class="space-y-4" data-trip-item-card data-trip-item-id={image.id}>
	<div class="flex items-center gap-3">
		<span
			class="flex h-12 w-12 shrink-0 items-center justify-center rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--sky)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
			aria-hidden="true"
		>
			<Icon name={video ? 'video' : 'image'} size={22} />
		</span>
		<div class="min-w-0 flex-1">
			<p class="truncate font-display text-lg leading-tight">{trip.title}</p>
			<p class="flex items-center gap-1.5 text-xs text-[var(--ink-soft)]">
				<span
					class="h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--pop-border)]"
					style="background: {ownAdded ? myColor : otherColor};"
					aria-hidden="true"
				></span>
				{trip.kind === 'duo' ? 'Duo trip' : 'Personal trip'} · added by {ownAdded ? 'you' : otherName}
			</p>
			<p class="text-xs text-[var(--ink-soft)]">
				{takenFull ? `Taken ${takenFull}` : 'Date unknown'}
			</p>
		</div>
		{#if onfavorite}
			<div class="flex shrink-0 items-center gap-1.5" data-trip-likes>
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
							data-trip-like={entry.role}
							data-liked={entry.liked ? 'true' : 'false'}
						>
							<Icon name="heart" size={15} stroke={entry.liked ? 2.6 : 2} />
						</span>
					{/each}
				</span>
				<button
					type="button"
					class="icon-btn card-pop-sm !h-10 !w-10 shrink-0"
					style={image.favorite ? `background: ${myColor}; color: var(--on-accent);` : ''}
					aria-pressed={image.favorite}
					aria-label={image.favorite ? 'Remove your like' : 'Like this'}
					aria-busy={favoriting}
					title={image.favorite ? 'Remove your like' : 'Like this'}
					disabled={favoriting}
					data-trip-favorite
					onclick={toggleFavorite}
				>
					<Icon name="heart" size={19} stroke={image.favorite ? 2.5 : 2} />
				</button>
			</div>
		{/if}
	</div>

	{#if video}
		<figure
			class="overflow-hidden rounded-[20px] border-2 border-[var(--pop-border)] bg-black shadow-[3px_3px_0_0_var(--pop-shadow)]"
			data-trip-media="video"
		>
			<!-- svelte-ignore a11y_media_has_caption -->
			<video
				src={image.media.fullUrl}
				poster={image.media.thumbUrl}
				controls
				playsinline
				preload="metadata"
				class="block max-h-[58dvh] w-full bg-black object-contain"
				aria-label={`Video from ${trip.title}`}
			></video>
		</figure>
	{:else}
		<figure
			class="overflow-hidden rounded-[20px] border-2 border-[var(--pop-border)] bg-[var(--sunken)] shadow-[3px_3px_0_0_var(--pop-shadow)]"
			data-trip-media="image"
		>
			<img
				src={image.media.fullUrl}
				alt={`Photo from ${trip.title}`}
				class="block max-h-[58dvh] w-full object-contain"
			/>
		</figure>
	{/if}

	<AnswerInChat {viewerRole} {trip} {image} />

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
				<p class="text-xs text-[var(--ink-soft)]">From the photo's own GPS tags</p>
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

	<div class="flex flex-wrap items-center justify-between gap-2" data-trip-actions>
		<div class="flex flex-wrap items-center gap-2">
			<a
				class="btn btn-sm"
				href={image.media.originalUrl}
				download={`trip-${trip.id}-${image.id}.${video
					? videoExtension(image.media.mime)
					: imageExtension(image.media.mime)}`}
				rel="noopener"
				data-trip-download
			>
				<Icon name="download" size={16} /> Save {noun}
			</a>
			{#if showOpenTrip}
				<a class="btn btn-sm" href={`/trips/${trip.id}`} data-trip-open>
					<Icon name="suitcase" size={16} /> Open trip
				</a>
			{/if}
		</div>
		{#if canDelete && ondelete}
			<button
				type="button"
				class="btn btn-danger btn-sm"
				disabled={busy}
				aria-expanded={confirmingDelete}
				data-trip-delete
				onclick={() => (confirmingDelete = true)}
			>
				<Icon name="trash" size={16} /> {busy ? 'Deleting…' : 'Delete'}
			</button>
		{/if}
	</div>

	{#if confirmingDelete && canDelete && ondelete}
		<div
			class="rounded-[18px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] p-3"
			role="alertdialog"
			aria-label="Confirm delete"
			data-trip-delete-confirm
		>
			<p class="font-display text-[15px] leading-tight">Delete this {noun} from the trip for good?</p>
			<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
				This removes it from the trip. This can't be undone.
			</p>
			<div class="mt-2.5 flex flex-wrap items-center gap-2">
				<button
					type="button"
					class="btn btn-sm"
					disabled={busy}
					data-trip-delete-cancel
					onclick={() => (confirmingDelete = false)}
				>
					Cancel
				</button>
				<button
					type="button"
					class="btn btn-danger btn-sm"
					disabled={busy}
					data-trip-delete-confirm-button
					onclick={() => {
						if (confirmingDelete) void ondelete(image);
					}}
				>
					<Icon name="trash" size={16} /> {busy ? 'Deleting…' : 'Delete for good'}
				</button>
			</div>
		</div>
	{/if}

	<StorageFootprint
		totalBytes={image.media.storageBytes}
		fullLabel={video ? 'Video' : 'Photo'}
		fullBytes={image.media.sizeBytes}
		thumbLabel={video ? 'Poster' : 'Thumbnail'}
		thumbBytes={Math.max(0, image.media.storageBytes - image.media.sizeBytes)}
	/>
</div>

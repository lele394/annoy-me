<script lang="ts">
	// Detail-card likes row: always shows both people's state — "Liked by you" / "Liked by <name>"
	// (filled with that person's accent colour) when they like the item, or a quiet chip with their
	// name when they don't. Heart on the regular timeline; Spicy passes `icon="flame"`.
	import type { Likes, Role } from '#lib/shared/types.ts';
	import { likedByOther, likedByViewer } from '#lib/shared/likes.ts';
	import Icon from './Icon.svelte';

	interface Props {
		likes: Likes | null | undefined;
		viewerRole: Role;
		otherName: string;
		myColor: string;
		otherColor: string;
		/** Icon shown in the like chips: `heart` (default, timeline) or `flame` (Spicy). */
		icon?: string;
	}

	let { likes, viewerRole, otherName, myColor, otherColor, icon = 'heart' }: Props = $props();

	let youLiked = $derived(likedByViewer(likes, viewerRole));
	let otherLiked = $derived(likedByOther(likes, viewerRole));
</script>

<div class="flex flex-wrap items-center gap-2" role="group" aria-label="Likes">
	<span
		class="pill {youLiked ? '' : 'pill-ghost'}"
		style={youLiked ? `background: ${myColor}; color: var(--on-accent);` : ''}
		aria-label={youLiked ? 'Liked by you' : 'Not liked by you'}
	>
		<Icon name={icon} size={13} />
		{youLiked ? 'Liked by you' : 'You'}
	</span>
	<span
		class="pill {otherLiked ? '' : 'pill-ghost'}"
		style={otherLiked ? `background: ${otherColor}; color: var(--on-accent);` : ''}
		aria-label={otherLiked ? `Liked by ${otherName}` : `Not liked by ${otherName}`}
	>
		<Icon name={icon} size={13} />
		{otherLiked ? `Liked by ${otherName}` : otherName}
	</span>
</div>

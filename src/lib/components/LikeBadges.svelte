<script lang="ts">
	// Small like badges for thumbnails: one per person who likes the item, in that person's
	// accent colour (owner colour + other person's colour). Both badges appear when both like it.
	// Heart on the regular timeline; Spicy passes `icon="flame"` (both use the same per-person
	// likes). Decorative here — the tile's aria-label (likesAriaSuffix) already names who liked it.
	import type { Likes, Role } from '#lib/shared/types.ts';
	import { likerName } from '#lib/shared/likes.ts';
	import Icon from './Icon.svelte';

	interface Props {
		likes: Likes | null | undefined;
		viewerRole: Role;
		otherName: string;
		myColor: string;
		otherColor: string;
		iconSize?: number;
		/** Icon shown in each badge: `heart` (default, timeline) or `flame` (Spicy). */
		icon?: string;
	}

	let {
		likes,
		viewerRole,
		otherName,
		myColor,
		otherColor,
		iconSize = 13,
		icon = 'heart'
	}: Props = $props();

	interface Entry {
		role: Role;
		label: string;
		color: string;
	}

	let entries = $derived.by<Entry[]>(() => {
		const list: Entry[] = [];
		if (!likes) return list;
		const roles: Role[] = ['owner', 'partner'];
		for (const role of roles) {
			if (!likes[role]) continue;
			list.push({
				role,
				label: `Liked by ${likerName(role, viewerRole, otherName)}`,
				color: role === viewerRole ? myColor : otherColor
			});
		}
		return list;
	});
</script>

{#if entries.length > 0}
	<span class="flex items-center gap-1" aria-hidden="true">
		{#each entries as entry (entry.role)}
			<span
				class="flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--pop-border)] text-[var(--on-accent)] shadow-[1px_1px_0_0_var(--pop-shadow)]"
				style="background: {entry.color};"
				title={entry.label}
			>
				<Icon name={icon} size={iconSize} />
			</span>
		{/each}
	</span>
{/if}

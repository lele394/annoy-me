// Per-person likes ("hearts") helpers — shared by server filters, client filters and tests.
//
// Each picture, video, drawing, voice message, trip photo/video and Spicy item carries
// `likes: { owner, partner }` (whether that person likes it). `favorite` in API payloads is the
// signed-in caller's own like. In the
// History timeline the two filter buttons ("Liked by you", "Liked by <name>") can be combined:
// none = everything, one = liked by that person, both = liked by both people.

import type { Likes, Role } from '#lib/shared/types.ts';

/** Server filter value for the timeline like filters (relative to the signed-in caller). */
export type LikeFilter = 'me' | 'other' | 'both';

export interface LikeFilterState {
	/** The "Liked by you" filter button. */
	you: boolean;
	/** The "Liked by <otherName>" filter button. */
	other: boolean;
}

export function emptyLikes(): Likes {
	return { owner: false, partner: false };
}

/** True when the person with `role` likes the item. */
export function roleLikes(likes: Likes | null | undefined, role: Role): boolean {
	return Boolean(likes && likes[role]);
}

/** True when this item is liked by both people. */
export function likedByBoth(likes: Likes | null | undefined): boolean {
	return Boolean(likes && likes.owner && likes.partner);
}

/** True when the signed-in viewer likes the item. */
export function likedByViewer(likes: Likes | null | undefined, viewerRole: Role): boolean {
	return roleLikes(likes, viewerRole);
}

/** True when the other person (not the viewer) likes the item. */
export function likedByOther(likes: Likes | null | undefined, viewerRole: Role): boolean {
	return roleLikes(likes, viewerRole === 'owner' ? 'partner' : 'owner');
}

/** The `likedBy` query value for the active filter state (null = no filter). */
export function likeFilterValue(state: LikeFilterState): LikeFilter | null {
	if (state.you && state.other) return 'both';
	if (state.you) return 'me';
	if (state.other) return 'other';
	return null;
}

/** True when `likes` passes the active filter (`{ you: false, other: false }` matches everything). */
export function matchesLikeFilter(
	likes: Likes | null | undefined,
	viewerRole: Role,
	state: LikeFilterState
): boolean {
	const filter = likeFilterValue(state);
	if (filter === null) return true;
	if (filter === 'me') return likedByViewer(likes, viewerRole);
	if (filter === 'other') return likedByOther(likes, viewerRole);
	return likedByBoth(likes);
}

/** Roles that like the item, in owner → partner order. */
export function likerRoles(likes: Likes | null | undefined): Role[] {
	const roles: Role[] = [];
	if (likes?.owner) roles.push('owner');
	if (likes?.partner) roles.push('partner');
	return roles;
}

/** Human name for a liker relative to the viewer ("you" or the other person's name). */
export function likerName(role: Role, viewerRole: Role, otherName: string): string {
	return role === viewerRole ? 'you' : otherName;
}

/**
 * Short suffix for tile aria labels: "", " · liked by you", " · liked by Léo" or
 * " · liked by both of you".
 */
export function likesAriaSuffix(
	likes: Likes | null | undefined,
	viewerRole: Role,
	otherName: string
): string {
	const you = likedByViewer(likes, viewerRole);
	const other = likedByOther(likes, viewerRole);
	if (you && other) return ' · liked by both of you';
	if (you) return ' · liked by you';
	if (other) return ` · liked by ${otherName}`;
	return '';
}

/** Filters a list to items matching the active like filter. */
export function filterByLikes<T extends { likes: Likes }>(
	items: readonly T[],
	viewerRole: Role,
	state: LikeFilterState
): T[] {
	return items.filter((item) => matchesLikeFilter(item.likes, viewerRole, state));
}

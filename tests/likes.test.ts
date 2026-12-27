import { describe, expect, it } from 'vitest';
import {
	emptyLikes,
	filterByLikes,
	likeFilterValue,
	likedByBoth,
	likedByOther,
	likedByViewer,
	likerName,
	likerRoles,
	likesAriaSuffix,
	matchesLikeFilter,
	roleLikes,
	type LikeFilterState
} from '../src/lib/shared/likes.ts';
import type { Likes, Role } from '../src/lib/shared/types.ts';

const NONE: Likes = { owner: false, partner: false };
const OWNER: Likes = { owner: true, partner: false };
const PARTNER: Likes = { owner: false, partner: true };
const BOTH: Likes = { owner: true, partner: true };
const ALL_OFF: LikeFilterState = { you: false, other: false };
const YOU_ONLY: LikeFilterState = { you: true, other: false };
const OTHER_ONLY: LikeFilterState = { you: false, other: true };
const BOTH_ON: LikeFilterState = { you: true, other: true };

describe('per-person like helpers', () => {
	it('reads each person’s like and builds empty likes', () => {
		expect(emptyLikes()).toEqual(NONE);
		expect(emptyLikes()).not.toBe(emptyLikes());
		expect(roleLikes(OWNER, 'owner')).toBe(true);
		expect(roleLikes(OWNER, 'partner')).toBe(false);
		expect(roleLikes(PARTNER, 'partner')).toBe(true);
		expect(roleLikes(null, 'owner')).toBe(false);
		expect(roleLikes(undefined, 'partner')).toBe(false);
		expect(likedByBoth(BOTH)).toBe(true);
		expect(likedByBoth(OWNER)).toBe(false);
		expect(likedByBoth(PARTNER)).toBe(false);
		expect(likedByBoth(NONE)).toBe(false);
		expect(likedByBoth(null)).toBe(false);
	});

	it('maps owner/partner likes relative to the viewer', () => {
		expect(likedByViewer(OWNER, 'owner')).toBe(true);
		expect(likedByViewer(OWNER, 'partner')).toBe(false);
		expect(likedByOther(OWNER, 'owner')).toBe(false);
		expect(likedByOther(OWNER, 'partner')).toBe(true);
		expect(likedByViewer(PARTNER, 'owner')).toBe(false);
		expect(likedByOther(PARTNER, 'owner')).toBe(true);
		expect(likedByOther(null, 'owner')).toBe(false);
	});

	it('turns the two filter buttons into a server filter value', () => {
		expect(likeFilterValue(ALL_OFF)).toBeNull();
		expect(likeFilterValue(YOU_ONLY)).toBe('me');
		expect(likeFilterValue(OTHER_ONLY)).toBe('other');
		expect(likeFilterValue(BOTH_ON)).toBe('both');
	});

	it('matches the active filter for both viewers (none = everything, both = intersection)', () => {
		// No filter → everything passes, regardless of likes.
		for (const likes of [NONE, OWNER, PARTNER, BOTH]) {
			expect(matchesLikeFilter(likes, 'owner', ALL_OFF)).toBe(true);
			expect(matchesLikeFilter(likes, 'partner', ALL_OFF)).toBe(true);
		}
		// Owner viewing: "Liked by you" = owner column; "Liked by partner" = partner column.
		expect(matchesLikeFilter(OWNER, 'owner', YOU_ONLY)).toBe(true);
		expect(matchesLikeFilter(PARTNER, 'owner', YOU_ONLY)).toBe(false);
		expect(matchesLikeFilter(BOTH, 'owner', YOU_ONLY)).toBe(true);
		expect(matchesLikeFilter(NONE, 'owner', YOU_ONLY)).toBe(false);
		expect(matchesLikeFilter(PARTNER, 'owner', OTHER_ONLY)).toBe(true);
		expect(matchesLikeFilter(OWNER, 'owner', OTHER_ONLY)).toBe(false);
		expect(matchesLikeFilter(BOTH, 'owner', OTHER_ONLY)).toBe(true);
		// Both pressed → only items liked by both people pass.
		expect(matchesLikeFilter(BOTH, 'owner', BOTH_ON)).toBe(true);
		expect(matchesLikeFilter(BOTH, 'partner', BOTH_ON)).toBe(true);
		expect(matchesLikeFilter(OWNER, 'owner', BOTH_ON)).toBe(false);
		expect(matchesLikeFilter(PARTNER, 'owner', BOTH_ON)).toBe(false);
		expect(matchesLikeFilter(NONE, 'owner', BOTH_ON)).toBe(false);
		// Partner viewing: "you"/other swap columns, "both" stays the intersection.
		expect(matchesLikeFilter(PARTNER, 'partner', YOU_ONLY)).toBe(true);
		expect(matchesLikeFilter(OWNER, 'partner', YOU_ONLY)).toBe(false);
		expect(matchesLikeFilter(OWNER, 'partner', OTHER_ONLY)).toBe(true);
		expect(matchesLikeFilter(PARTNER, 'partner', OTHER_ONLY)).toBe(false);
		expect(matchesLikeFilter(BOTH, 'partner', BOTH_ON)).toBe(true);
		expect(matchesLikeFilter(PARTNER, 'partner', BOTH_ON)).toBe(false);
	});

	it('lists likers in owner → partner order and names them relative to the viewer', () => {
		expect(likerRoles(NONE)).toEqual([]);
		expect(likerRoles(OWNER)).toEqual(['owner']);
		expect(likerRoles(PARTNER)).toEqual(['partner']);
		expect(likerRoles(BOTH)).toEqual(['owner', 'partner']);
		expect(likerRoles(null)).toEqual([]);
		expect(likerName('owner', 'owner', 'Léo')).toBe('you');
		expect(likerName('partner', 'owner', 'Léo')).toBe('Léo');
		expect(likerName('owner', 'partner', 'Léo')).toBe('Léo');
		expect(likerName('partner', 'partner', 'Léo')).toBe('you');
	});

	it('builds tile aria suffixes for every like combination', () => {
		expect(likesAriaSuffix(NONE, 'owner', 'Léo')).toBe('');
		expect(likesAriaSuffix(OWNER, 'owner', 'Léo')).toBe(' · liked by you');
		expect(likesAriaSuffix(PARTNER, 'owner', 'Léo')).toBe(' · liked by Léo');
		expect(likesAriaSuffix(OWNER, 'partner', 'Léo')).toBe(' · liked by Léo');
		expect(likesAriaSuffix(PARTNER, 'partner', 'Léo')).toBe(' · liked by you');
		expect(likesAriaSuffix(BOTH, 'owner', 'Léo')).toBe(' · liked by both of you');
		expect(likesAriaSuffix(BOTH, 'partner', 'Léo')).toBe(' · liked by both of you');
	});

	it('filters lists offline with the same rules as the server filter', () => {
		const items: Array<{ id: string; likes: Likes }> = [
			{ id: 'a', likes: NONE },
			{ id: 'b', likes: OWNER },
			{ id: 'c', likes: PARTNER },
			{ id: 'd', likes: BOTH }
		];
		expect(filterByLikes(items, 'owner', ALL_OFF).map((i) => i.id)).toEqual(['a', 'b', 'c', 'd']);
		expect(filterByLikes(items, 'owner', YOU_ONLY).map((i) => i.id)).toEqual(['b', 'd']);
		expect(filterByLikes(items, 'owner', OTHER_ONLY).map((i) => i.id)).toEqual(['c', 'd']);
		expect(filterByLikes(items, 'owner', BOTH_ON).map((i) => i.id)).toEqual(['d']);
		expect(filterByLikes(items, 'partner', YOU_ONLY).map((i) => i.id)).toEqual(['c', 'd']);
		expect(filterByLikes(items, 'partner', OTHER_ONLY).map((i) => i.id)).toEqual(['b', 'd']);
		expect(filterByLikes(items, 'partner', BOTH_ON).map((i) => i.id)).toEqual(['d']);
		// Accepts the role type too.
		const role: Role = 'partner';
		expect(filterByLikes(items, role, BOTH_ON)).toHaveLength(1);
	});
});

// Registry of cacheable feature snapshots. Add a resource here (or import `defineCache` in the
// feature) and use `cache.get/set/readThrough` from client/cache-manager.ts. Bump `version` when a
// snapshot shape changes; old entries are then ignored and pruned automatically.

import { defineCache } from '#lib/shared/cache.ts';
import { LIMITS } from '#lib/shared/constants.ts';
import type { Countdown, LocationInfo, Message, PersonStatus } from '#lib/shared/types.ts';

/** Last known Home/Map status + live-map preview data (both people). */
export interface HomeStatusSnapshot {
	self: PersonStatus;
	other: PersonStatus;
	/** Our own latest shared spot, kept separately for the "distance apart" line. */
	selfLocation: LocationInfo | null;
	serverTime: string;
	savedAt: number;
}

/** Snapshot of the newest History message stream shown offline (at most the configured window). */
export interface HistoryPhotosSnapshot {
	photos: Message[];
	hasMore: boolean;
	limit: number;
	savedAt: number;
}

export const cacheResources = {
	homeStatus: defineCache<HomeStatusSnapshot>('home.status', { version: 1, ttlMs: LIMITS.visiblePollMs }),
	homeCountdown: defineCache<Countdown | null>('home.countdown', { version: 1 }),
	homeLatestMedia: defineCache<Message | null>('home.latestMedia', { version: 1 }),
	homePendingRead: defineCache<number>('home.pendingReadUpTo', { version: 1 }),
	historyPhotos: defineCache<HistoryPhotosSnapshot>('history.photos', {
		version: 1,
		ttlMs: LIMITS.visiblePollMs
	})
} as const;

// Shared Sticker helpers (pure; safe on client and server).
//
// Sticker order in the picker:
//   1. pinned (favorite) stickers first, most recently pinned on top;
//   2. then unpinned stickers by latest use (newest use first);
//   3. ties fall back to creation time (newest first) and id, so every device agrees.
// A freshly added sticker starts with `lastUsedAt = createdAt`, so it lands at the top of the
// unpinned group (directly under any pinned ones). The "+" add tile is rendered before all of them.

import type { Sticker } from './types.ts';

export const STICKER_ID_RE = /^stk_[A-Za-z0-9_-]{8,64}$/;
/** Stored + transmitted sticker MIME (static WebP; transparency preserved, no animation). */
export const STICKER_MIME = 'image/webp';

type SortableSticker = Pick<Sticker, 'id' | 'pinnedAt' | 'lastUsedAt' | 'createdAt'>;

function stamp(value: string | null | undefined): number {
	if (!value) return 0;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : 0;
}

/** Return a new array ordered pinned-first, then latest use, then newest, then id. */
export function sortStickers<T extends SortableSticker>(stickers: readonly T[]): T[] {
	return [...stickers].sort((a, b) => {
		const aPinned = a.pinnedAt ? stamp(a.pinnedAt) : null;
		const bPinned = b.pinnedAt ? stamp(b.pinnedAt) : null;
		if (aPinned !== null || bPinned !== null) {
			if (aPinned === null) return 1;
			if (bPinned === null) return -1;
			if (aPinned !== bPinned) return bPinned - aPinned;
		}
		const used = stamp(b.lastUsedAt) - stamp(a.lastUsedAt);
		if (used !== 0) return used;
		const created = stamp(b.createdAt) - stamp(a.createdAt);
		if (created !== 0) return created;
		return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
	});
}

// Pure sliding-window + scroll-edge rules for the Chat message list. Extracted from ChatPanel so
// the paging boundaries (which messages stay rendered, when to load older/newer slices) are
// unit-testable without a DOM.

/** Distance from the top (px) that counts as "at the top" and triggers loading older messages. */
export const CHAT_SCROLL_TOP_PX = 100;
/** Distance from the bottom (px) that counts as "at the bottom" and triggers loading newer ones. */
export const CHAT_SCROLL_BOTTOM_PX = 150;
/** Minimum scroll delta (px) that re-arms a direction; smaller deltas are jitter/content growth. */
export const CHAT_SCROLL_DIRECTION_SLOP_PX = 2;

export interface WindowSlide<T> {
	kept: T[];
	/** How many messages were unloaded from the opposite end of the window. */
	dropped: number;
}

/**
 * After prepending an older slice: keep the oldest `windowSize` messages (newly loaded older slice
 * + the top of the current window) and unload the newest ones from the bottom.
 */
export function mergeOlderWindow<T>(
	current: readonly T[],
	older: readonly T[],
	windowSize: number
): WindowSlide<T> {
	const combined = [...older, ...current];
	const kept = combined.slice(0, Math.max(0, windowSize));
	return { kept, dropped: combined.length - kept.length };
}

/**
 * After appending a newer slice: keep the newest `windowSize` messages and unload the oldest ones
 * from the top.
 */
export function mergeNewerWindow<T>(
	current: readonly T[],
	newer: readonly T[],
	windowSize: number
): WindowSlide<T> {
	const combined = [...current, ...newer];
	const dropped = Math.max(0, combined.length - Math.max(0, windowSize));
	return { kept: combined.slice(dropped), dropped };
}

export interface ScrollEdges {
	atTop: boolean;
	atBottom: boolean;
}

/** Classify a scroll position against the list's top/bottom thresholds. */
export function scrollEdges(scrollTop: number, clientHeight: number, scrollHeight: number): ScrollEdges {
	return {
		atTop: scrollTop <= CHAT_SCROLL_TOP_PX,
		atBottom: scrollTop + clientHeight >= scrollHeight - CHAT_SCROLL_BOTTOM_PX
	};
}

export interface ArmedDirections {
	up: boolean;
	down: boolean;
}

/**
 * A real upward/downward scroll (beyond the slop) arms that direction; a reversal re-arms the
 * other side. When armed is kept, the caller must stop acting on that direction until it re-arms.
 */
export function nextArmedDirections(dy: number, armed: ArmedDirections): ArmedDirections {
	if (dy > CHAT_SCROLL_DIRECTION_SLOP_PX) return { up: false, down: true };
	if (dy < -CHAT_SCROLL_DIRECTION_SLOP_PX) return { up: true, down: false };
	return armed;
}

export interface ScrollSlideInput {
	atTop: boolean;
	atBottom: boolean;
	armedUp: boolean;
	armedDown: boolean;
	hasOlder: boolean;
	hasNewer: boolean;
}

/** Which edge slide (if any) a scroll event should trigger. */
export function chooseScrollSlide(input: ScrollSlideInput): 'older' | 'newer' | null {
	if (input.atTop && input.armedUp && input.hasOlder) return 'older';
	if (input.atBottom && input.armedDown && input.hasNewer) return 'newer';
	return null;
}

/** True while a scroll event is still our own programmatic pin-to-bottom (not a user scroll-up). */
export function isPinnedScroll(scrollTop: number, pinnedTarget: number | null): boolean {
	return pinnedTarget !== null && Math.abs(scrollTop - pinnedTarget) <= 2;
}

// Sliding-window helpers for the History timeline and trip photo walls.
//
// The wall is an ordered list (index 0 = top of the page in the chosen order). Only a window of
// at most `maxSize` tiles is rendered at once (default 50). Scrolling to the bottom slides the
// window forward by `step` tiles (default 25): the next `step` tiles enter at the bottom and the
// top `step` leave the DOM. Scrolling back to the top slides it back the other way.

export interface SlideWindow {
	/** First rendered index (inclusive). */
	start: number;
	/** One past the last rendered index (exclusive). */
	end: number;
}

/**
 * Clamp a desired window start so the window is as large as possible (up to `maxSize`) and never
 * runs past the end of a list of `total` items. An empty list yields `{ start: 0, end: 0 }`.
 */
export function clampSlideWindow(start: number, total: number, maxSize: number): SlideWindow {
	const count = Math.max(0, Math.floor(total));
	const size = Math.max(1, Math.floor(maxSize));
	if (count === 0) return { start: 0, end: 0 };
	const width = Math.min(size, count);
	const maxStart = count - width;
	const safeStart = Number.isFinite(start) ? Math.floor(start) : 0;
	const clampedStart = Math.min(maxStart, Math.max(0, safeStart));
	return { start: clampedStart, end: clampedStart + width };
}

/** Effective slide distance: never more than the window itself. */
export function slideStep(step: number, maxSize: number): number {
	return Math.max(1, Math.min(Math.floor(step) || 1, Math.max(1, Math.floor(maxSize))));
}

/**
 * Slide one page towards the end of the list (scroll down): the next `step` items enter at the
 * bottom and the top `step` leave. No-op when the window already reaches the end.
 */
export function slideWindowDown(win: SlideWindow, total: number, step: number, maxSize: number): SlideWindow {
	if (win.end >= total) return clampSlideWindow(win.start, total, maxSize);
	const nextStart = win.start + slideStep(step, maxSize);
	return clampSlideWindow(nextStart, total, maxSize);
}

/**
 * Slide one page towards the start of the list (scroll up): the previous `step` items enter at
 * the top and the bottom `step` leave. No-op when the window already starts at 0.
 */
export function slideWindowUp(win: SlideWindow, total: number, step: number, maxSize: number): SlideWindow {
	if (win.start <= 0) return clampSlideWindow(win.start, total, maxSize);
	const nextStart = win.start - slideStep(step, maxSize);
	return clampSlideWindow(nextStart, total, maxSize);
}

/** True when more items exist after the window (in the loaded list). */
export function hasAfter(win: SlideWindow, total: number): boolean {
	return win.end < total;
}

/** True when items exist before the window. */
export function hasBefore(win: SlideWindow): boolean {
	return win.start > 0;
}

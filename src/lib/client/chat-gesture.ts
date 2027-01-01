// Pure decision rules for Chat bubble gestures (swipe-right-to-reply, own-message long-press,
// double-tap heart, click suppression). Extracted from ChatPanel so the thresholds and pointer
// classification are unit-testable without DOM events.

/** Swipe-right distance (px) that engages "reply" on release, and the maximum bubble offset. */
export const SWIPE_REPLY_THRESHOLD = 56;
export const SWIPE_REPLY_MAX = 84;
/** Own-message long-press: opens the edit/delete sheet after this hold. */
export const LONG_PRESS_MS = 520;
/** Pointer travel (px) before the hold completes that cancels the long-press timer. */
export const LONG_PRESS_MOVE_PX = 10;
/** How long a long-press/right-click swallows the click it would otherwise trigger. */
export const BUBBLE_CLICK_SUPPRESS_MS = 700;
/** Touch double-tap window (ms) and max distance (px) for the ❤️ shortcut. */
export const DOUBLE_TAP_MS = 350;
export const DOUBLE_TAP_SLOP_PX = 32;
/** A touch double-tap can emit a synthetic dblclick; keep only one heart per gesture. */
export const HEART_DEDUP_MS = 600;

const SWIPE_START_PX = 8;
const SWIPE_DOMINANCE = 1.15;
const VERTICAL_CANCEL_PX = 10;
const LEFTWARD_CANCEL_PX = -8;

export interface GestureMoveState {
	/** The swipe-to-reply is active after this move. */
	swiping: boolean;
	/** Abort the whole press gesture (scrolling / leftward drag / movement on a button). */
	cancelGesture: boolean;
	/** Stop the pending own-message long-press timer. */
	cancelLongPress: boolean;
}

export interface GestureMoveInput {
	/** The gesture has already been promoted to a swipe on an earlier move. */
	swiping: boolean;
	/** Press started on a button/control inside an own bubble: long-press only, never swipe. */
	noSwipe: boolean;
}

/**
 * Classify a pointer move (dx, dy from the press origin) for an active bubble press:
 *  - `noSwipe` presses: movement beyond the slop cancels the press, never starts a swipe;
 *  - before the swipe starts: vertical or leftward drags cancel the press (normal scrolling wins),
 *    a clear rightward drag starts the swipe and stops the long-press timer;
 *  - an active swipe stays active.
 */
export function gestureMove(dx: number, dy: number, state: GestureMoveInput): GestureMoveState {
	const distance = Math.hypot(dx, dy);
	if (state.noSwipe) {
		return distance > LONG_PRESS_MOVE_PX
			? { swiping: false, cancelGesture: true, cancelLongPress: true }
			: { swiping: false, cancelGesture: false, cancelLongPress: false };
	}
	if (state.swiping) return { swiping: true, cancelGesture: false, cancelLongPress: false };
	const far = distance > LONG_PRESS_MOVE_PX;
	if (Math.abs(dy) > VERTICAL_CANCEL_PX && Math.abs(dy) >= Math.abs(dx)) {
		return { swiping: false, cancelGesture: true, cancelLongPress: true };
	}
	if (dx < LEFTWARD_CANCEL_PX && Math.abs(dx) > Math.abs(dy)) {
		return { swiping: false, cancelGesture: true, cancelLongPress: true };
	}
	if (dx < SWIPE_START_PX || dx < Math.abs(dy) * SWIPE_DOMINANCE) {
		return { swiping: false, cancelGesture: false, cancelLongPress: far };
	}
	return { swiping: true, cancelGesture: false, cancelLongPress: true };
}

/** Visible bubble offset for a swipe drag distance (0 … SWIPE_REPLY_MAX). */
export function swipeReplyOffset(dx: number): number {
	return Math.max(0, Math.min(SWIPE_REPLY_MAX, dx));
}

/** 0…1 progress of the reply affordance for a visible bubble offset. */
export function swipeReplyProgress(offset: number): number {
	return Math.min(1, Math.max(0, offset) / SWIPE_REPLY_THRESHOLD);
}

/** Whether releasing at this offset should engage "reply". */
export function swipeReplyReady(offset: number): boolean {
	return offset >= SWIPE_REPLY_THRESHOLD;
}

/** Whether a click arriving at `now` must be swallowed (a long-press/right-click just fired). */
export function shouldSuppressBubbleClick(suppressUntil: number, now: number): boolean {
	return suppressUntil !== 0 && now <= suppressUntil;
}

export interface LastTap {
	id: string;
	at: number;
	x: number;
	y: number;
}

/** Two quick primary touch taps on the same bubble, close together → ❤️ reaction. */
export function isBubbleDoubleTap(
	last: LastTap,
	id: string,
	now: number,
	x: number,
	y: number
): boolean {
	return (
		last.id === id &&
		now - last.at <= DOUBLE_TAP_MS &&
		Math.hypot(x - last.x, y - last.y) <= DOUBLE_TAP_SLOP_PX
	);
}

/** Suppress the synthetic dblclick that can follow a touch double-tap on the same bubble. */
export function isDuplicateHeart(last: { id: string; at: number }, id: string, now: number): boolean {
	return last.id === id && now - last.at < HEART_DEDUP_MS;
}

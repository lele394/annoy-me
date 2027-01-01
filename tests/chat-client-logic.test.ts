import { describe, expect, it } from 'vitest';
import {
	CHAT_SCROLL_BOTTOM_PX,
	CHAT_SCROLL_DIRECTION_SLOP_PX,
	CHAT_SCROLL_TOP_PX,
	chooseScrollSlide,
	isPinnedScroll,
	mergeNewerWindow,
	mergeOlderWindow,
	nextArmedDirections,
	scrollEdges
} from '../src/lib/client/chat-window.ts';
import {
	chatCompressionBudget,
	chatMediaLabel,
	chatStillTooLargeMessage,
	chatUploadEstimate
} from '../src/lib/client/chat-upload.ts';
import {
	BUBBLE_CLICK_SUPPRESS_MS,
	DOUBLE_TAP_MS,
	DOUBLE_TAP_SLOP_PX,
	gestureMove,
	HEART_DEDUP_MS,
	isBubbleDoubleTap,
	isDuplicateHeart,
	LONG_PRESS_MOVE_PX,
	shouldSuppressBubbleClick,
	SWIPE_REPLY_MAX,
	SWIPE_REPLY_THRESHOLD,
	swipeReplyOffset,
	swipeReplyProgress,
	swipeReplyReady
} from '../src/lib/client/chat-gesture.ts';
import {
	budgetForEncryptedBlob,
	budgetForEncryptedLarge,
	encryptedBlobBytes,
	encryptedLargeBytes,
	formatLimitBytes,
	multipartRequestBytes
} from '../src/lib/shared/upload-limits.ts';

const range = (from: number, to: number): number[] =>
	Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('chat sliding window (chat-window.ts)', () => {
	it('mergeOlderWindow keeps the oldest messages of older+current and reports what was unloaded', () => {
		const current = range(31, 60); // 30 rendered
		const older = range(1, 30); // 30 newly loaded
		const { kept, dropped } = mergeOlderWindow(current, older, 60);
		expect(kept).toEqual(range(1, 60));
		expect(dropped).toBe(0);

		const slide = mergeOlderWindow(current, range(21, 30), 40); // 10 older + 30 current = 40
		expect(slide.kept).toEqual(range(21, 60));
		expect(slide.dropped).toBe(0);

		const overflow = mergeOlderWindow(range(31, 90), range(1, 30), 60);
		expect(overflow.kept).toEqual(range(1, 60));
		expect(overflow.dropped).toBe(30);
	});

	it('mergeNewerWindow keeps the newest messages of current+newer and reports what was unloaded', () => {
		const current = range(1, 30);
		const newer = range(31, 60);
		expect(mergeNewerWindow(current, newer, 60)).toEqual({ kept: range(1, 60), dropped: 0 });

		const overflow = mergeNewerWindow(range(1, 30), range(31, 45), 30);
		expect(overflow.kept).toEqual(range(16, 45));
		expect(overflow.dropped).toBe(15);
	});

	it('never returns a negative drop count or throws on empty inputs / tiny windows', () => {
		expect(mergeOlderWindow([], [], 60)).toEqual({ kept: [], dropped: 0 });
		expect(mergeNewerWindow([], [1, 2], 60)).toEqual({ kept: [1, 2], dropped: 0 });
		expect(mergeOlderWindow([1, 2, 3], [0], 0)).toEqual({ kept: [], dropped: 4 });
		expect(mergeNewerWindow([1, 2, 3], [4], 0)).toEqual({ kept: [], dropped: 4 });
	});

	it('classifies scroll edges with the configured thresholds', () => {
		expect(scrollEdges(0, 600, 1200)).toEqual({ atTop: true, atBottom: false });
		expect(scrollEdges(CHAT_SCROLL_TOP_PX, 600, 1200).atTop).toBe(true);
		expect(scrollEdges(CHAT_SCROLL_TOP_PX + 1, 600, 1200).atTop).toBe(false);
		// bottom: scrollTop + clientHeight >= scrollHeight - 150
		expect(scrollEdges(1200 - 600 - CHAT_SCROLL_BOTTOM_PX, 600, 1200).atBottom).toBe(true);
		expect(scrollEdges(1200 - 600 - CHAT_SCROLL_BOTTOM_PX - 1, 600, 1200).atBottom).toBe(false);
		// a short, non-scrollable list is both at the top and at the bottom
		expect(scrollEdges(0, 800, 400)).toEqual({ atTop: true, atBottom: true });
	});

	it('arms a direction only on real scroll movement and keeps the state on tiny jitter', () => {
		const start = { up: false, down: false };
		expect(nextArmedDirections(CHAT_SCROLL_DIRECTION_SLOP_PX + 0.1, start)).toEqual({ up: false, down: true });
		expect(nextArmedDirections(-(CHAT_SCROLL_DIRECTION_SLOP_PX + 0.1), start)).toEqual({ up: true, down: false });
		expect(nextArmedDirections(CHAT_SCROLL_DIRECTION_SLOP_PX, { up: true, down: false })).toEqual({ up: true, down: false });
		expect(nextArmedDirections(0, { up: false, down: true })).toEqual({ up: false, down: true });
		// reversing direction re-arms the other side and disarms the previous one
		expect(nextArmedDirections(-5, { up: false, down: true })).toEqual({ up: true, down: false });
	});

	it('chooses a slide only for the armed edge with more messages in that direction', () => {
		const base = { atTop: true, atBottom: false, armedUp: true, armedDown: false, hasOlder: true, hasNewer: false };
		expect(chooseScrollSlide(base)).toBe('older');
		expect(chooseScrollSlide({ ...base, armedUp: false })).toBeNull();
		expect(chooseScrollSlide({ ...base, hasOlder: false })).toBeNull();
		expect(chooseScrollSlide({ ...base, atTop: false })).toBeNull();

		const bottom = { atTop: false, atBottom: true, armedUp: false, armedDown: true, hasOlder: true, hasNewer: true };
		expect(chooseScrollSlide(bottom)).toBe('newer');
		expect(chooseScrollSlide({ ...bottom, armedDown: false })).toBeNull();
		expect(chooseScrollSlide({ ...bottom, hasNewer: false })).toBeNull();
		// Older wins when both edges somehow match (top takes priority, as in the original scroll handler).
		expect(chooseScrollSlide({ ...bottom, atTop: true, armedUp: true })).toBe('older');
		expect(chooseScrollSlide({ atTop: false, atBottom: false, armedUp: true, armedDown: true, hasOlder: true, hasNewer: true })).toBeNull();
	});

	it('detects the programmatic pin-to-bottom scroll target within 2px', () => {
		expect(isPinnedScroll(100, null)).toBe(false);
		expect(isPinnedScroll(102, 100)).toBe(true);
		expect(isPinnedScroll(98, 100)).toBe(true);
		expect(isPinnedScroll(102.5, 100)).toBe(false);
	});
});

describe('chat upload estimate + compression budget (chat-upload.ts)', () => {
	it('labels every attachment kind and reports compressibility', () => {
		expect(chatMediaLabel('image')).toBe('photo');
		expect(chatMediaLabel('video')).toBe('video');
		expect(chatMediaLabel('voice')).toBe('voice message');
		expect(chatMediaLabel('sticker')).toBe('sticker');

		expect(chatUploadEstimate({ kind: 'image' }, { fullBytes: 1000, hasPoster: false }).canCompress).toBe(true);
		expect(chatUploadEstimate({ kind: 'video' }, { fullBytes: 1000, hasPoster: true }).canCompress).toBe(true);
		expect(chatUploadEstimate({ kind: 'voice' }, { fullBytes: 1000, hasPoster: false }).canCompress).toBe(false);
		expect(chatUploadEstimate({ kind: 'sticker' }, { fullBytes: 1000, hasPoster: false }).canCompress).toBe(false);
	});

	it('estimates the encrypted + multipart request size (videos with a poster use the large-blob budget)', () => {
		const bytes = 5_000_000;
		const image = chatUploadEstimate({ kind: 'image' }, { fullBytes: bytes, hasPoster: false });
		expect(image.label).toBe('photo');
		expect(image.sizeBytes).toBe(multipartRequestBytes(encryptedBlobBytes(bytes)));

		const voice = chatUploadEstimate({ kind: 'voice' }, { fullBytes: bytes, hasPoster: false });
		expect(voice.sizeBytes).toBe(multipartRequestBytes(encryptedBlobBytes(bytes)));

		const video = chatUploadEstimate({ kind: 'video' }, { fullBytes: bytes, hasPoster: true });
		expect(video.sizeBytes).toBe(multipartRequestBytes(encryptedLargeBytes(bytes)));

		// A video without a poster is uploaded as one small encrypted blob instead.
		const videNoPoster = chatUploadEstimate({ kind: 'video' }, { fullBytes: bytes, hasPoster: false });
		expect(videNoPoster.sizeBytes).toBe(multipartRequestBytes(encryptedBlobBytes(bytes)));
		expect(video.sizeBytes).toBeGreaterThanOrEqual(videNoPoster.sizeBytes);
	});

	it('scales the estimate monotonically with the plaintext size', () => {
		const small = chatUploadEstimate({ kind: 'image' }, { fullBytes: 1_000_000, hasPoster: false }).sizeBytes;
		const large = chatUploadEstimate({ kind: 'image' }, { fullBytes: 2_000_000, hasPoster: false }).sizeBytes;
		expect(large).toBeGreaterThan(small);
	});

	it('derives the compression budget from the encrypted budget with a 5% safety margin and a floor', () => {
		const limit = 13 * 1024 * 1024;
		expect(chatCompressionBudget({ kind: 'video' }, limit)).toBe(
			Math.max(64 * 1024, Math.floor(budgetForEncryptedLarge(limit) * 0.95))
		);
		expect(chatCompressionBudget({ kind: 'image' }, limit)).toBe(
			Math.max(32 * 1024, Math.floor(budgetForEncryptedBlob(limit) * 0.95))
		);
		expect(chatCompressionBudget({ kind: 'voice' }, limit)).toBe(
			Math.max(32 * 1024, Math.floor(budgetForEncryptedBlob(limit) * 0.95))
		);
		// Tiny limits hit the floors instead of returning 0 / negative budgets.
		expect(chatCompressionBudget({ kind: 'video' }, 1024)).toBe(64 * 1024);
		expect(chatCompressionBudget({ kind: 'image' }, 1024)).toBe(32 * 1024);
		// A larger server limit always allows a larger budget for the same kind.
		expect(chatCompressionBudget({ kind: 'image' }, 20 * 1024 * 1024)).toBeGreaterThan(
			chatCompressionBudget({ kind: 'image' }, 5 * 1024 * 1024)
		);
	});

	it('formats the still-too-large message with both the size and the server limit', () => {
		const limit = 13 * 1024 * 1024;
		const message = chatStillTooLargeMessage(14 * 1024 * 1024, limit);
		expect(message).toContain('after compression');
		expect(message).toContain(formatLimitBytes(limit));
		expect(message).toMatch(/^Still about .+ after compression/);
	});
});

describe('chat bubble gesture rules (chat-gesture.ts)', () => {
	it('keeps small movement neutral and cancels a no-swipe press beyond the slop without swiping', () => {
		expect(gestureMove(3, 2, { swiping: false, noSwipe: true })).toEqual({
			swiping: false,
			cancelGesture: false,
			cancelLongPress: false
		});
		const far = gestureMove(LONG_PRESS_MOVE_PX + 1, 0, { swiping: false, noSwipe: true });
		expect(far).toEqual({ swiping: false, cancelGesture: true, cancelLongPress: true });
		// A big rightward drag on a noSwipe press still never becomes a swipe.
		expect(gestureMove(120, 0, { swiping: false, noSwipe: true }).swiping).toBe(false);
	});

	it('cancels the press on vertical or leftward drags (normal scrolling wins)', () => {
		expect(gestureMove(2, 30, { swiping: false, noSwipe: false })).toEqual({
			swiping: false,
			cancelGesture: true,
			cancelLongPress: true
		});
		expect(gestureMove(10, -12, { swiping: false, noSwipe: false }).cancelGesture).toBe(true);
		expect(gestureMove(-20, 2, { swiping: false, noSwipe: false })).toEqual({
			swiping: false,
			cancelGesture: true,
			cancelLongPress: true
		});
	});

	it('does not start a swipe for jitter or diagonals that are not clearly rightward', () => {
		// Tiny horizontal jitter: not a swipe, press continues.
		expect(gestureMove(5, 1, { swiping: false, noSwipe: false })).toEqual({
			swiping: false,
			cancelGesture: false,
			cancelLongPress: false
		});
		// Moved enough to cancel the long-press, but too diagonal for a swipe (12 < 11 * 1.15).
		expect(gestureMove(12, 11, { swiping: false, noSwipe: false })).toEqual({
			swiping: false,
			cancelGesture: false,
			cancelLongPress: true
		});
	});

	it('starts the swipe on a clear rightward drag and keeps it active once started', () => {
		const started = gestureMove(30, 5, { swiping: false, noSwipe: false });
		expect(started).toEqual({ swiping: true, cancelGesture: false, cancelLongPress: true });
		// Once swiping, later vertical/leftward movement must not cancel the gesture.
		expect(gestureMove(-40, 50, { swiping: true, noSwipe: false })).toEqual({
			swiping: true,
			cancelGesture: false,
			cancelLongPress: false
		});
	});

	it('maps drag distance to a clamped bubble offset and a 0..1 reply progress', () => {
		expect(swipeReplyOffset(-10)).toBe(0);
		expect(swipeReplyOffset(20)).toBe(20);
		expect(swipeReplyOffset(500)).toBe(SWIPE_REPLY_MAX);
		expect(swipeReplyProgress(0)).toBe(0);
		expect(swipeReplyProgress(SWIPE_REPLY_THRESHOLD / 2)).toBeCloseTo(0.5);
		expect(swipeReplyProgress(SWIPE_REPLY_MAX)).toBe(1);
		expect(swipeReplyProgress(-5)).toBe(0);
		expect(swipeReplyProgress(999)).toBe(1);
	});

	it('engages reply exactly at the threshold', () => {
		expect(swipeReplyReady(SWIPE_REPLY_THRESHOLD - 1)).toBe(false);
		expect(swipeReplyReady(SWIPE_REPLY_THRESHOLD)).toBe(true);
		expect(swipeReplyReady(SWIPE_REPLY_MAX)).toBe(true);
	});

	it('suppresses the click after a long-press/right-click only until the deadline', () => {
		expect(shouldSuppressBubbleClick(0, 100)).toBe(false);
		expect(shouldSuppressBubbleClick(100 + BUBBLE_CLICK_SUPPRESS_MS, 100)).toBe(true);
		expect(shouldSuppressBubbleClick(100 + BUBBLE_CLICK_SUPPRESS_MS, 100 + BUBBLE_CLICK_SUPPRESS_MS)).toBe(true);
		expect(shouldSuppressBubbleClick(100 + BUBBLE_CLICK_SUPPRESS_MS, 101 + BUBBLE_CLICK_SUPPRESS_MS)).toBe(false);
	});

	it('detects a touch double-tap on the same bubble within the time window and slop', () => {
		const last = { id: 'm1', at: 1000, x: 100, y: 100 };
		expect(isBubbleDoubleTap(last, 'm1', 1000 + DOUBLE_TAP_MS, 100 + DOUBLE_TAP_SLOP_PX, 100)).toBe(true);
		expect(isBubbleDoubleTap(last, 'm1', 1000 + DOUBLE_TAP_MS + 1, 100, 100)).toBe(false);
		expect(isBubbleDoubleTap(last, 'm2', 1100, 100, 100)).toBe(false);
		expect(isBubbleDoubleTap(last, 'm1', 1100, 100 + DOUBLE_TAP_SLOP_PX + 1, 100)).toBe(false);
		expect(isBubbleDoubleTap(last, 'm1', 1100, 100 + 20, 100 + 20)).toBe(true); // hypot ~28.3 <= 32
		expect(isBubbleDoubleTap(last, 'm1', 1100, 100 + 30, 100 + 30)).toBe(false); // hypot ~42.4 > 32
	});

	it('dedupes the synthetic dblclick that follows a touch double-tap', () => {
		const last = { id: 'm1', at: 1000 };
		expect(isDuplicateHeart(last, 'm1', 1000 + HEART_DEDUP_MS - 1)).toBe(true);
		expect(isDuplicateHeart(last, 'm1', 1000 + HEART_DEDUP_MS)).toBe(false);
		expect(isDuplicateHeart(last, 'm2', 1100)).toBe(false);
	});
});

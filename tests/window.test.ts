import { describe, expect, it } from 'vitest';
import { groupByDay, dayGroupKey, dayGroupLabel, validDateMs } from '../src/lib/shared/day-group.ts';
import {
	clampSlideWindow,
	hasAfter,
	hasBefore,
	slideStep,
	slideWindowDown,
	slideWindowUp
} from '../src/lib/shared/window.ts';

describe('sliding window (timeline / trip walls)', () => {
	it('clamps the window to the list, the max size and a valid start', () => {
		expect(clampSlideWindow(0, 0, 50)).toEqual({ start: 0, end: 0 });
		expect(clampSlideWindow(10, 0, 50)).toEqual({ start: 0, end: 0 });
		expect(clampSlideWindow(0, 12, 50)).toEqual({ start: 0, end: 12 });
		expect(clampSlideWindow(-5, 12, 50)).toEqual({ start: 0, end: 12 });
		expect(clampSlideWindow(0, 200, 50)).toEqual({ start: 0, end: 50 });
		expect(clampSlideWindow(25, 200, 50)).toEqual({ start: 25, end: 75 });
		expect(clampSlideWindow(180, 200, 50)).toEqual({ start: 150, end: 200 });
		expect(clampSlideWindow(999, 200, 50)).toEqual({ start: 150, end: 200 });
		expect(clampSlideWindow(10, 80, 50)).toEqual({ start: 10, end: 60 });
		expect(clampSlideWindow(60, 80, 50)).toEqual({ start: 30, end: 80 });
	});

	it('slides down by the step: next 25 in at the bottom, top 25 out (default 50/25)', () => {
		const win = clampSlideWindow(0, 120, 50);
		expect(win).toEqual({ start: 0, end: 50 });
		const down1 = slideWindowDown(win, 120, 25, 50);
		expect(down1).toEqual({ start: 25, end: 75 });
		const down2 = slideWindowDown(down1, 120, 25, 50);
		expect(down2).toEqual({ start: 50, end: 100 });
		const down3 = slideWindowDown(down2, 120, 25, 50);
		expect(down3).toEqual({ start: 70, end: 120 });
		// Already at the end → no-op.
		expect(slideWindowDown(down3, 120, 25, 50)).toEqual(down3);
		expect(hasAfter(down3, 120)).toBe(false);
		expect(hasBefore(down3)).toBe(true);
	});

	it('slides up by the step: previous 25 in at the top, bottom 25 out', () => {
		const win = { start: 75, end: 125 };
		expect(slideWindowUp(win, 200, 25, 50)).toEqual({ start: 50, end: 100 });
		expect(slideWindowUp({ start: 50, end: 100 }, 200, 25, 50)).toEqual({ start: 25, end: 75 });
		expect(slideWindowUp({ start: 25, end: 75 }, 200, 25, 50)).toEqual({ start: 0, end: 50 });
		expect(slideWindowUp({ start: 0, end: 50 }, 200, 25, 50)).toEqual({ start: 0, end: 50 });
	});

	it('keeps at least a full window when the end of the list is reached mid-step', () => {
		// 60 items, window 50: sliding down from [0,50) fills to the last 50 [10,60).
		expect(slideWindowDown({ start: 0, end: 50 }, 60, 25, 50)).toEqual({ start: 10, end: 60 });
		// Going back up one step restores [0,50).
		expect(slideWindowUp({ start: 10, end: 60 }, 60, 25, 50)).toEqual({ start: 0, end: 50 });
		// Window larger than the list: no movement possible.
		expect(slideWindowDown({ start: 0, end: 12 }, 12, 25, 50)).toEqual({ start: 0, end: 12 });
		expect(slideWindowUp({ start: 0, end: 12 }, 12, 25, 50)).toEqual({ start: 0, end: 12 });
	});

	it('clamps the step to the window size and sane bounds', () => {
		expect(slideStep(25, 50)).toBe(25);
		expect(slideStep(80, 50)).toBe(50);
		expect(slideStep(0, 50)).toBe(1);
		expect(slideStep(-4, 50)).toBe(1);
		expect(slideStep(25, 10)).toBe(10);
		const win = { start: 0, end: 50 };
		expect(slideWindowDown(win, 200, 80, 50)).toEqual({ start: 50, end: 100 });
		expect(slideWindowUp({ start: 50, end: 100 }, 200, 80, 50)).toEqual({ start: 0, end: 50 });
	});

	it('handles custom window and step values', () => {
		// window 80, step 12
		let win = clampSlideWindow(0, 500, 80);
		expect(win).toEqual({ start: 0, end: 80 });
		win = slideWindowDown(win, 500, 12, 80);
		expect(win).toEqual({ start: 12, end: 92 });
		win = slideWindowDown(win, 500, 12, 80);
		expect(win).toEqual({ start: 24, end: 104 });
		win = slideWindowUp(win, 500, 12, 80);
		expect(win).toEqual({ start: 12, end: 92 });
		// Re-clamping after the list shrinks (items deleted).
		expect(clampSlideWindow(24, 30, 80)).toEqual({ start: 0, end: 30 });
	});
});

describe('day grouping for the timeline (grouped by day, not month)', () => {
	const now = new Date(2026, 11, 27, 15, 0, 0).getTime(); // local Dec 27 2026, 3 PM

	it('keys and labels days by the local calendar date', () => {
		expect(validDateMs('not a date')).toBeNull();
		expect(validDateMs(null)).toBeNull();
		expect(dayGroupKey(null)).toBe('unknown');
		expect(dayGroupKey(new Date(2026, 11, 27, 8).toISOString())).toBe('2026-12-27');
		expect(dayGroupLabel('2026-12-27', now)).toBe('Today');
		expect(dayGroupLabel('2026-12-26', now)).toBe('Yesterday');
		expect(dayGroupLabel('2026-11-05', now)).toMatch(/Nov 5/);
		expect(dayGroupLabel('unknown', now)).toBe('Unknown date');
	});

	it('groups consecutive items by day in list order and keeps the input intact', () => {
		const items = [
			{ id: 'a', date: new Date(2026, 11, 27, 14, 0).toISOString() },
			{ id: 'b', date: new Date(2026, 11, 27, 9, 0).toISOString() },
			{ id: 'c', date: new Date(2026, 11, 26, 22, 0).toISOString() },
			{ id: 'd', date: new Date(2026, 10, 5, 12, 0).toISOString() },
			{ id: 'e', date: null },
			{ id: 'f', date: 'garbage' }
		];
		const copy = items.map((item) => ({ ...item }));
		const groups = groupByDay(items, (item) => item.date, now);
		expect(groups.map((group) => group.key)).toEqual([
			'2026-12-27',
			'2026-12-26',
			'2026-11-05',
			'unknown'
		]);
		expect(groups.map((group) => group.label)).toEqual([
			'Today',
			'Yesterday',
			'Thu, Nov 5',
			'Unknown date'
		]);
		expect(groups.map((group) => group.items.map((item) => item.id))).toEqual([
			['a', 'b'],
			['c'],
			['d'],
			['e', 'f']
		]);
		expect(items).toEqual(copy);
		expect(groupByDay([], (item: { date: string }) => item.date, now)).toEqual([]);
	});

	it('splits same-day items only when they are not consecutive (caller sorts first)', () => {
		const items = [
			{ id: 'a', date: new Date(2026, 11, 27, 14).toISOString() },
			{ id: 'b', date: new Date(2026, 11, 26, 14).toISOString() },
			{ id: 'c', date: new Date(2026, 11, 27, 10).toISOString() }
		];
		const groups = groupByDay(items, (item) => item.date, now);
		expect(groups.map((group) => group.key)).toEqual(['2026-12-27', '2026-12-26', '2026-12-27']);
	});
});

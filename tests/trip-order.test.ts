import { describe, expect, it } from 'vitest';
import {
	groupTripImagesByDay,
	localDayKey,
	tripDayLabel,
	tripMonthLabel,
	tripTimeWindow
} from '../src/lib/shared/trip-order.ts';
import type { TripImage } from '../src/lib/shared/types.ts';

let counter = 0;

function photo(takenAt: number | null, createdAt: number, id?: string): TripImage {
	counter += 1;
	return {
		id: id ?? `timg_${counter}`,
		tripId: 'trip_test',
		addedBy: 'owner',
		location: null,
		takenAt: takenAt === null ? null : new Date(takenAt).toISOString(),
		createdAt: new Date(createdAt).toISOString(),
		media: {
			id: `med_${counter}`,
			width: 64,
			height: 48,
			mime: 'image/webp',
			sizeBytes: 100,
			thumbUrl: '/thumb',
			fullUrl: '/full'
		}
	};
}

const local = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();

describe('trip photo wall grouping', () => {
	// "Now" = 27 Dec 2026, local noon.
	const now = local(2026, 12, 27, 12, 0);

	it('groups photos by the local day they were taken — not the upload time', () => {
		const uploadedLater = local(2026, 12, 27, 20, 0);
		const day1a = photo(local(2026, 12, 24, 9, 0), uploadedLater);
		const day1b = photo(local(2026, 12, 24, 17, 30), uploadedLater);
		const day2 = photo(local(2026, 12, 25, 8, 0), uploadedLater);
		const groups = groupTripImagesByDay([day1a, day2, day1b], 'oldest', now);
		expect(groups.map((g) => g.key)).toEqual([localDayKey(local(2026, 12, 24)), localDayKey(local(2026, 12, 25))]);
		expect(groups.map((g) => g.label)).toEqual(['Thu, Dec 24', 'Fri, Dec 25']);
		expect(groups[0].items.map((i) => i.id)).toEqual([day1a.id, day1b.id]);
		expect(groups[1].items.map((i) => i.id)).toEqual([day2.id]);
	});

	it('orders days and photos inside each day from oldest or newest', () => {
		const a = photo(local(2026, 5, 1, 8, 0), now);
		const b = photo(local(2026, 5, 1, 18, 0), now);
		const c = photo(local(2026, 5, 3, 10, 0), now);
		const oldest = groupTripImagesByDay([c, b, a], 'oldest', now);
		expect(oldest.map((g) => g.key)).toEqual([localDayKey(local(2026, 5, 1)), localDayKey(local(2026, 5, 3))]);
		expect(oldest[0].items.map((i) => i.id)).toEqual([a.id, b.id]);
		const newest = groupTripImagesByDay([a, b, c], 'newest', now);
		expect(newest.map((g) => g.key)).toEqual([localDayKey(local(2026, 5, 3)), localDayKey(local(2026, 5, 1))]);
		expect(newest[1].items.map((i) => i.id)).toEqual([b.id, a.id]);
	});

	it('puts photos with an unknown date in one "Unknown date" group at the end', () => {
		const dated = photo(local(2026, 5, 1, 8, 0), now);
		const undatedEarly = photo(null, local(2026, 6, 1, 9, 0));
		const undatedLate = photo(null, local(2026, 6, 2, 9, 0));
		for (const order of ['oldest', 'newest'] as const) {
			const groups = groupTripImagesByDay([undatedEarly, dated, undatedLate], order, now);
			expect(groups.map((g) => g.key)).toEqual([localDayKey(local(2026, 5, 1)), 'unknown']);
			expect(groups[1].label).toBe('Unknown date');
			expect(groups[1].items.map((i) => i.id)).toEqual(
				order === 'oldest'
					? [undatedEarly.id, undatedLate.id]
					: [undatedLate.id, undatedEarly.id]
			);
		}
	});

	it('treats an unparseable takenAt like an unknown date and never mutates the input', () => {
		const broken = { ...photo(null, now), takenAt: 'not-a-date' };
		const dated = photo(local(2026, 5, 1, 8, 0), now);
		const input = [broken, dated];
		const snapshot = input.map((i) => i.id);
		const groups = groupTripImagesByDay(input, 'newest', now);
		expect(groups.map((g) => g.key)).toEqual([localDayKey(local(2026, 5, 1)), 'unknown']);
		expect(groups[1].items.map((i) => i.id)).toEqual([broken.id]);
		expect(input.map((i) => i.id)).toEqual(snapshot);
	});

	it('formats month labels and the trip time window as MM/YY or MM/YY - MM/YY', () => {
		expect(tripMonthLabel(local(2026, 7, 10))).toBe('07/26');
		expect(tripMonthLabel(local(2026, 12, 31))).toBe('12/26');
		expect(tripMonthLabel(local(2005, 1, 1))).toBe('01/05');
		expect(tripMonthLabel(null)).toBe('');
		expect(tripMonthLabel('not-a-date')).toBe('');

		// Same month → one MM/YY, even across different days or the year boundary inside a month.
		expect(tripTimeWindow(new Date(local(2026, 7, 2)).toISOString(), new Date(local(2026, 7, 28)).toISOString())).toBe('07/26');
		// One item / one known date → MM/YY.
		const only = new Date(local(2026, 9, 15)).toISOString();
		expect(tripTimeWindow(only, only)).toBe('09/26');
		expect(tripTimeWindow(only, null)).toBe('09/26');
		expect(tripTimeWindow(null, only)).toBe('09/26');
		// Spanning more than one month → MM/YY - MM/YY.
		expect(tripTimeWindow(new Date(local(2026, 7, 1)).toISOString(), new Date(local(2026, 9, 15)).toISOString())).toBe('07/26 - 09/26');
		// Across a year boundary.
		expect(tripTimeWindow(new Date(local(2025, 12, 20)).toISOString(), new Date(local(2026, 2, 3)).toISOString())).toBe('12/25 - 02/26');
		// Reversed inputs are ordered before formatting.
		expect(tripTimeWindow(new Date(local(2026, 9, 15)).toISOString(), new Date(local(2026, 7, 1)).toISOString())).toBe('07/26 - 09/26');
		// No usable date → nothing to show.
		expect(tripTimeWindow(null, null)).toBe('');
		expect(tripTimeWindow(undefined, 'nope')).toBe('');
	});

	it('labels days as Today, Yesterday, a date, and adds the year when it differs', () => {
		expect(tripDayLabel(local(2026, 12, 27, 0, 5), now)).toBe('Today');
		expect(tripDayLabel(local(2026, 12, 26, 23, 55), now)).toBe('Yesterday');
		const sameYear = tripDayLabel(local(2026, 12, 24, 10, 0), now);
		expect(sameYear).toContain('Dec 24');
		expect(sameYear).not.toContain('2026');
		const otherYear = tripDayLabel(local(2025, 12, 24, 10, 0), now);
		expect(otherYear).toContain('2025');
		expect(otherYear).toContain('Dec 24');
		expect(tripDayLabel(Number.NaN, now)).toBe('Unknown date');
	});
});

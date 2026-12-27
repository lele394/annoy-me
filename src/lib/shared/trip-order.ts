// Pure helpers for the trip photo wall: group photos by the local calendar day they were taken
// (from each image's own date — never the upload time) and order days + photos oldest-first or
// newest-first. Photos whose date is unknown land in one "Unknown date" group at the end.

import type { TripImage, TripPhotoOrder } from '#lib/shared/types.ts';

export const TRIP_UNKNOWN_DAY_KEY = 'unknown';
export const TRIP_UNKNOWN_DAY_LABEL = 'Unknown date';

export interface TripDayGroup {
	/** Stable key: "YYYY-MM-DD" (local day) or "unknown". */
	key: string;
	/** Text heading: "Today", "Yesterday", "Sat, Dec 27" (plus the year when it differs) or "Unknown date". */
	label: string;
	items: TripImage[];
}

function pad2(value: number): string {
	return String(value).padStart(2, '0');
}

/** "MM/YY" for a timestamp or ISO string (local calendar month), e.g. "07/26"; "" when unusable. */
export function tripMonthLabel(value: string | number | null | undefined): string {
	if (value === null || value === undefined) return '';
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return '';
	return `${pad2(date.getMonth() + 1)}/${pad2(date.getFullYear() % 100)}`;
}

/**
 * Trip time window from the first and last dated item:
 *   - same month (or only one date) → "MM/YY" (e.g. "07/26");
 *   - spanning more than one month → "MM/YY - MM/YY" (e.g. "07/26 - 09/26").
 * Empty string when neither date is usable. Items without a date never widen the window.
 */
export function tripTimeWindow(
	first: string | null | undefined,
	last: string | null | undefined
): string {
	const firstMs = first ? Date.parse(first) : Number.NaN;
	const lastMs = last ? Date.parse(last) : Number.NaN;
	const validFirst = Number.isFinite(firstMs) ? firstMs : null;
	const validLast = Number.isFinite(lastMs) ? lastMs : null;
	const start = validFirst ?? validLast;
	const end = validLast ?? validFirst;
	if (start === null || end === null) return '';
	const lo = Math.min(start, end);
	const hi = Math.max(start, end);
	const loMonth = localDayKey(lo).slice(0, 7);
	const hiMonth = localDayKey(hi).slice(0, 7);
	if (loMonth === hiMonth) return tripMonthLabel(lo);
	return `${tripMonthLabel(lo)} - ${tripMonthLabel(hi)}`;
}

/** Local calendar-day key "YYYY-MM-DD" for a timestamp (ms). */
export function localDayKey(ms: number): string {
	const date = new Date(ms);
	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Day heading for a trip photo wall: reads as a date in text. */
export function tripDayLabel(ms: number, nowMs = Date.now()): string {
	const date = new Date(ms);
	if (Number.isNaN(date.getTime())) return TRIP_UNKNOWN_DAY_LABEL;
	const now = new Date(nowMs);
	const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
	const diffDays = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
	if (diffDays === 0) return 'Today';
	if (diffDays === 1) return 'Yesterday';
	return date.toLocaleDateString([], {
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' })
	});
}

function takenMs(image: TripImage): number | null {
	if (!image.takenAt) return null;
	const ms = Date.parse(image.takenAt);
	return Number.isFinite(ms) ? ms : null;
}

function createdMs(image: TripImage): number {
	const ms = Date.parse(image.createdAt);
	return Number.isFinite(ms) ? ms : 0;
}

/**
 * Group trip photos by the local day they were taken and order everything:
 *  - `order: 'oldest'` → earliest day first, earliest photo first inside a day (default);
 *  - `order: 'newest'` → latest day first, latest photo first inside a day.
 *  - Photos with no usable `takenAt` always go to one "Unknown date" group at the very end
 *    (ordered by when they were added).
 * Returns new arrays; the input list is never mutated.
 */
export function groupTripImagesByDay(
	images: TripImage[],
	order: TripPhotoOrder = 'oldest',
	nowMs = Date.now()
): TripDayGroup[] {
	const dir = order === 'newest' ? -1 : 1;
	const buckets = new Map<string, { ms: number | null; items: TripImage[] }>();
	for (const image of images) {
		const ms = takenMs(image);
		const key = ms === null ? TRIP_UNKNOWN_DAY_KEY : localDayKey(ms);
		const bucket = buckets.get(key);
		if (bucket) bucket.items.push(image);
		else buckets.set(key, { ms, items: [image] });
	}

	const compareItems = (a: TripImage, b: TripImage): number => {
		const ak = takenMs(a);
		const bk = takenMs(b);
		if (ak !== null && bk !== null && ak !== bk) return (ak - bk) * dir;
		const c = createdMs(a) - createdMs(b);
		if (c !== 0) return c * dir;
		return a.id.localeCompare(b.id) * dir;
	};

	const known: Array<{ key: string; ms: number; items: TripImage[] }> = [];
	let unknown: TripImage[] | null = null;
	for (const [key, bucket] of buckets) {
		if (key === TRIP_UNKNOWN_DAY_KEY) unknown = bucket.items;
		else known.push({ key, ms: bucket.ms as number, items: bucket.items });
	}
	known.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) * dir);

	const groups: TripDayGroup[] = known.map((group) => ({
		key: group.key,
		label: tripDayLabel(group.ms, nowMs),
		items: group.items.slice().sort(compareItems)
	}));
	if (unknown && unknown.length > 0) {
		groups.push({
			key: TRIP_UNKNOWN_DAY_KEY,
			label: TRIP_UNKNOWN_DAY_LABEL,
			items: unknown.slice().sort(compareItems)
		});
	}
	return groups;
}

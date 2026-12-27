// Group an already-ordered list of date-bearing items into local calendar-day sections.
// Used by the History timeline (pictures, doodles and — when enabled — trip media, newest first).

import { localDayKey, tripDayLabel, TRIP_UNKNOWN_DAY_LABEL } from '#lib/shared/trip-order.ts';

export interface DayGroup<T> {
	/** "YYYY-MM-DD" (local day) or "unknown". */
	key: string;
	/** Heading: "Today", "Yesterday", "Sat, Dec 27" (+ year when different) or "Unknown date". */
	label: string;
	items: T[];
}

/** True when the ISO date string parses to a real timestamp. */
export function validDateMs(iso: string | null | undefined): number | null {
	if (!iso) return null;
	const ms = Date.parse(iso);
	return Number.isFinite(ms) ? ms : null;
}

/** Stable key for a date string; unusable/missing dates share the "unknown" group. */
export function dayGroupKey(iso: string | null | undefined): string {
	const ms = validDateMs(iso);
	return ms === null ? 'unknown' : localDayKey(ms);
}

/** Heading for a day key (or any date string). */
export function dayGroupLabel(keyOrIso: string, nowMs = Date.now()): string {
	if (keyOrIso === 'unknown') return TRIP_UNKNOWN_DAY_LABEL;
	const ms = /^\d{4}-\d{2}-\d{2}$/.test(keyOrIso)
		? new Date(Number(keyOrIso.slice(0, 4)), Number(keyOrIso.slice(5, 7)) - 1, Number(keyOrIso.slice(8, 10))).getTime()
		: Date.parse(keyOrIso);
	return tripDayLabel(ms, nowMs);
}

/**
 * Group items into consecutive local-day sections in list order (the caller sorts the list).
 * Unknown/invalid dates land together in an "Unknown date" group (at their position in the list).
 * Returns new arrays; the input is never mutated.
 */
export function groupByDay<T>(
	items: readonly T[],
	dateOf: (item: T) => string | null | undefined,
	nowMs = Date.now()
): DayGroup<T>[] {
	const groups: DayGroup<T>[] = [];
	for (const item of items) {
		const key = dayGroupKey(dateOf(item));
		const last = groups[groups.length - 1];
		if (last && last.key === key) last.items.push(item);
		else groups.push({ key, label: dayGroupLabel(key, nowMs), items: [item] });
	}
	return groups;
}

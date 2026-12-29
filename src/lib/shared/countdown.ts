// Shared countdown helpers: "until we see each other again".
//
// Setting: a target instant (stored as UTC ms on the server) chosen either with a date-time picker
// or as a duration in adaptable units (minutes, hours, days, weeks, months). Months/weeks/days are
// calendar-aware in the device's local time (31 Jan + 1 month = 28/29 Feb; a day keeps the same
// wall-clock time across DST).
//
// Showing: the remaining time is broken down with the same calendar arithmetic (whole months from
// now, then whole days, then hours/minutes/seconds) and the displayed units adapt to the distance:
//   years/months → yrs · mo · days · hrs      days → days · hrs · min · sec
//   hours → hrs · min · sec                   minutes/seconds → min · sec / sec
// The UI ticks every second against a server-corrected clock so both phones agree.

export type CountdownDurationUnit = 'minutes' | 'hours' | 'days' | 'weeks' | 'months';

export interface CountdownDurationUnitOption {
	id: CountdownDurationUnit;
	/** Select option label, e.g. "Days". */
	label: string;
	/** Short singular label for hints, e.g. "day". */
	singular: string;
}

export const COUNTDOWN_DURATION_UNITS: readonly CountdownDurationUnitOption[] = [
	{ id: 'minutes', label: 'Minutes', singular: 'minute' },
	{ id: 'hours', label: 'Hours', singular: 'hour' },
	{ id: 'days', label: 'Days', singular: 'day' },
	{ id: 'weeks', label: 'Weeks', singular: 'week' },
	{ id: 'months', label: 'Months', singular: 'month' }
];

export interface CountdownParts {
	/** True once the target time has been reached (all values are 0). */
	expired: boolean;
	/** Remaining milliseconds (0 when expired). */
	totalMs: number;
	years: number;
	/** Whole calendar months left after the years (0–11). */
	months: number;
	days: number;
	hours: number;
	minutes: number;
	seconds: number;
}

export type CountdownUnitKey = 'years' | 'months' | 'days' | 'hours' | 'minutes' | 'seconds';

export interface CountdownUnitValue {
	unit: CountdownUnitKey;
	value: number;
	/** Tile label, e.g. "hrs" (singular "hr" when the value is 1 and the label differs). */
	short: string;
	/** Spoken label, e.g. "hours" / "hour". */
	long: string;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** Add whole calendar months in local time, clamping the day (31 Jan + 1 month → 28/29 Feb). */
export function addLocalMonths(baseMs: number, months: number): number {
	const date = new Date(baseMs);
	const day = date.getDate();
	const target = new Date(
		date.getFullYear(),
		date.getMonth() + months,
		1,
		date.getHours(),
		date.getMinutes(),
		date.getSeconds(),
		date.getMilliseconds()
	);
	const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
	target.setDate(Math.min(day, lastDay));
	return target.getTime();
}

/** Add whole calendar days in local time (keeps the wall-clock time across DST changes). */
export function addLocalDays(baseMs: number, days: number): number {
	const date = new Date(baseMs);
	date.setDate(date.getDate() + days);
	return date.getTime();
}

/**
 * Target instant for "in N <unit>" starting at `baseMs`. Minutes and hours are fixed durations;
 * days, weeks and months follow the local calendar. NaN when the amount is not a positive number.
 */
export function addCountdownDuration(
	baseMs: number,
	amount: number,
	unit: CountdownDurationUnit
): number {
	if (!Number.isFinite(baseMs) || !Number.isFinite(amount) || amount <= 0) return Number.NaN;
	const n = Math.max(1, Math.round(amount));
	switch (unit) {
		case 'minutes':
			return baseMs + n * MINUTE_MS;
		case 'hours':
			return baseMs + n * HOUR_MS;
		case 'days':
			return addLocalDays(baseMs, n);
		case 'weeks':
			return addLocalDays(baseMs, n * 7);
		case 'months':
			return addLocalMonths(baseMs, n);
		default:
			return Number.NaN;
	}
}

function zeroParts(expired: boolean, totalMs: number): CountdownParts {
	return { expired, totalMs, years: 0, months: 0, days: 0, hours: 0, minutes: 0, seconds: 0 };
}

/**
 * Break the time from `nowMs` until `targetMs` into calendar years/months, days and
 * hours/minutes/seconds. The largest unit that fully fits is used first:
 * whole calendar months (clamped like `addLocalMonths`), then whole local days, then the rest.
 */
export function countdownBetween(nowMs: number, targetMs: number): CountdownParts {
	if (!Number.isFinite(nowMs) || !Number.isFinite(targetMs)) return zeroParts(true, 0);
	if (targetMs <= nowMs) return zeroParts(true, 0);
	const totalMs = targetMs - nowMs;
	const now = new Date(nowMs);
	const target = new Date(targetMs);

	// Whole calendar months that fit before the target.
	let totalMonths =
		(target.getFullYear() - now.getFullYear()) * 12 + (target.getMonth() - now.getMonth());
	if (totalMonths < 0) totalMonths = 0;
	let anchor = addLocalMonths(nowMs, totalMonths);
	while (totalMonths > 0 && anchor > targetMs) {
		totalMonths -= 1;
		anchor = addLocalMonths(nowMs, totalMonths);
	}

	// Whole local days after those months.
	let days = Math.max(0, Math.floor((targetMs - anchor) / 86_400_000));
	while (days > 0 && addLocalDays(anchor, days) > targetMs) days -= 1;
	while (addLocalDays(anchor, days + 1) <= targetMs) days += 1;
	const dayAnchor = addLocalDays(anchor, days);

	let rest = targetMs - dayAnchor;
	const hours = Math.floor(rest / HOUR_MS);
	rest -= hours * HOUR_MS;
	const minutes = Math.floor(rest / MINUTE_MS);
	rest -= minutes * MINUTE_MS;
	const seconds = Math.floor(rest / 1000);

	return {
		expired: false,
		totalMs,
		years: Math.floor(totalMonths / 12),
		months: totalMonths % 12,
		days,
		hours,
		minutes,
		seconds
	};
}

function unitValue(unit: CountdownUnitKey, value: number): CountdownUnitValue {
	const one = value === 1;
	switch (unit) {
		case 'years':
			return { unit, value, short: one ? 'yr' : 'yrs', long: one ? 'year' : 'years' };
		case 'months':
			return { unit, value, short: 'mo', long: one ? 'month' : 'months' };
		case 'days':
			return { unit, value, short: one ? 'day' : 'days', long: one ? 'day' : 'days' };
		case 'hours':
			return { unit, value, short: one ? 'hr' : 'hrs', long: one ? 'hour' : 'hours' };
		case 'minutes':
			return { unit, value, short: 'min', long: one ? 'minute' : 'minutes' };
		case 'seconds':
			return { unit, value, short: 'sec', long: one ? 'second' : 'seconds' };
	}
}

/**
 * The tiles to show for a countdown, adapting the units to how far away the target is.
 * Expired → no tiles (the UI shows the "it's time" state instead).
 */
export function countdownDisplayUnits(parts: CountdownParts): CountdownUnitValue[] {
	if (parts.expired) return [];
	if (parts.years > 0 || parts.months > 0) {
		const units: CountdownUnitValue[] = [];
		if (parts.years > 0) units.push(unitValue('years', parts.years));
		units.push(
			unitValue('months', parts.months),
			unitValue('days', parts.days),
			unitValue('hours', parts.hours)
		);
		return units;
	}
	if (parts.days > 0) {
		return [
			unitValue('days', parts.days),
			unitValue('hours', parts.hours),
			unitValue('minutes', parts.minutes),
			unitValue('seconds', parts.seconds)
		];
	}
	if (parts.hours > 0) {
		return [
			unitValue('hours', parts.hours),
			unitValue('minutes', parts.minutes),
			unitValue('seconds', parts.seconds)
		];
	}
	if (parts.minutes > 0) {
		return [unitValue('minutes', parts.minutes), unitValue('seconds', parts.seconds)];
	}
	return [unitValue('seconds', parts.seconds)];
}

/** Spoken / compact sentence for the visible units: "1 month, 5 days, 3 hours". */
export function formatCountdownText(parts: CountdownParts): string {
	if (parts.expired) return "It's time to see each other";
	const units = countdownDisplayUnits(parts).map((item) => `${item.value} ${item.long}`);
	return units.join(', ');
}

const COMPACT_UNIT_SUFFIX: Record<CountdownUnitKey, string> = {
	years: 'y',
	months: 'mo',
	days: 'd',
	hours: 'h',
	minutes: 'm',
	seconds: 's'
};

/**
 * One-line countdown for the collapsed Home widget: "3d 4h 12m 5s" (uses the same adaptive
 * visible units as the tile row). Expired → "It's time! 🎉".
 */
export function formatCountdownCompact(parts: CountdownParts): string {
	if (parts.expired) return "It's time! 🎉";
	return countdownDisplayUnits(parts)
		.map((item) => `${item.value}${COMPACT_UNIT_SUFFIX[item.unit]}`)
		.join(' ');
}

// -------------------------------------------------------- date-time input helpers

/** Local "YYYY-MM-DDTHH:mm" for an <input type="datetime-local"> (seconds are dropped). */
export function toLocalDateTimeInput(ms: number): string {
	const date = new Date(ms);
	if (Number.isNaN(date.getTime())) return '';
	const pad = (value: number) => String(value).padStart(2, '0');
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Parse an <input type="datetime-local"> value as local time; null for empty/invalid dates. */
export function fromLocalDateTimeInput(value: string): number | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
	if (!match) return null;
	const [year, month, day, hour, minute] = match.slice(1, 6).map(Number);
	const second = match[6] ? Number(match[6]) : 0;
	if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
		return null;
	}
	const date = new Date(year, month - 1, day, hour, minute, second, 0);
	// Reject dates that rolled over (e.g. 31 Feb → 3 Mar).
	if (
		date.getFullYear() !== year ||
		date.getMonth() !== month - 1 ||
		date.getDate() !== day ||
		date.getHours() !== hour ||
		date.getMinutes() !== minute
	) {
		return null;
	}
	return date.getTime();
}

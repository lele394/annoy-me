import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	COUNTDOWN_DURATION_UNITS,
	addCountdownDuration,
	addLocalMonths,
	countdownBetween,
	countdownDisplayUnits,
	formatCountdownText,
	fromLocalDateTimeInput,
	toLocalDateTimeInput
} from '../src/lib/shared/countdown.ts';
import { CountdownSetSchema } from '../src/lib/shared/schemas.ts';
import { authFor } from './helpers.ts';

/** Local-time timestamp so calendar arithmetic is tested identically in every timezone. */
function local(
	year: number,
	month: number,
	day: number,
	hour = 0,
	minute = 0,
	second = 0
): number {
	return new Date(year, month - 1, day, hour, minute, second, 0).getTime();
}

function names(parts: ReturnType<typeof countdownBetween>): string[] {
	// with `expired` kept out: use a tiny future base for expired parts
	const normalized = parts.expired ? { ...parts, expired: false } : parts;
	return countdownDisplayUnits(normalized).map((item) => item.unit);
}

describe('countdown calendar arithmetic (setting)', () => {
	it('adds exact minutes and hours', () => {
		const base = local(2027, 1, 15, 10, 0);
		expect(addCountdownDuration(base, 90, 'minutes')).toBe(base + 90 * 60_000);
		expect(addCountdownDuration(base, 5, 'hours')).toBe(base + 5 * 3_600_000);
	});

	it('adds days and weeks on the local calendar, keeping the clock time across DST', () => {
		const base = local(2027, 3, 13, 9, 30);
		const nextDay = new Date(addCountdownDuration(base, 1, 'days'));
		expect([nextDay.getFullYear(), nextDay.getMonth(), nextDay.getDate()]).toEqual([2027, 2, 14]);
		expect([nextDay.getHours(), nextDay.getMinutes()]).toEqual([9, 30]);

		const twoWeeks = new Date(addCountdownDuration(local(2027, 12, 20, 18, 0), 2, 'weeks'));
		expect([twoWeeks.getFullYear(), twoWeeks.getMonth(), twoWeeks.getDate()]).toEqual([2028, 0, 3]);
		expect(twoWeeks.getHours()).toBe(18);
	});

	it('adds months by the calendar and clamps the day to the end of the target month', () => {
		// 31 Jan + 1 month → 28 Feb 2027 (not 3 Mar).
		const feb = new Date(addLocalMonths(local(2027, 1, 31, 10, 30), 1));
		expect([feb.getFullYear(), feb.getMonth(), feb.getDate(), feb.getHours(), feb.getMinutes()]).toEqual([
			2027, 1, 28, 10, 30
		]);
		// Leap year → 29 Feb.
		const leap = new Date(addLocalMonths(local(2028, 1, 31, 10, 30), 1));
		expect([leap.getFullYear(), leap.getMonth(), leap.getDate()]).toEqual([2028, 1, 29]);
		// 31 Jan + 13 months → 29 Feb 2028 (leap year), and 31 Dec + 1 month → 31 Jan.
		const thirteen = new Date(addLocalMonths(local(2027, 1, 31, 8, 0), 13));
		expect([thirteen.getFullYear(), thirteen.getMonth(), thirteen.getDate()]).toEqual([2028, 1, 29]);
		expect(new Date(addCountdownDuration(local(2027, 12, 31, 8, 0), 1, 'months')).getMonth()).toBe(0);
		// 15 Jan + 1 month → 15 Feb.
		const mid = new Date(addLocalMonths(local(2027, 1, 15, 12, 0), 1));
		expect([mid.getMonth(), mid.getDate(), mid.getHours()]).toEqual([1, 15, 12]);
	});

	it('rejects non-positive or non-finite amounts', () => {
		const base = local(2027, 1, 15, 10, 0);
		expect(Number.isNaN(addCountdownDuration(base, 0, 'days'))).toBe(true);
		expect(Number.isNaN(addCountdownDuration(base, -3, 'hours'))).toBe(true);
		expect(Number.isNaN(addCountdownDuration(base, Number.NaN, 'months'))).toBe(true);
		expect(Number.isNaN(addCountdownDuration(Number.NaN, 2, 'days'))).toBe(true);
	});

	it('offers minute → month units for the picker', () => {
		expect(COUNTDOWN_DURATION_UNITS.map((unit) => unit.id)).toEqual([
			'minutes',
			'hours',
			'days',
			'weeks',
			'months'
		]);
	});
});

describe('countdown breakdown (showing)', () => {
	it('breaks the remaining time into calendar months, days, hours, minutes and seconds', () => {
		const now = local(2027, 1, 15, 10, 0, 0);
		const target = local(2027, 3, 20, 12, 30, 45);
		expect(countdownBetween(now, target)).toEqual({
			expired: false,
			totalMs: target - now,
			years: 0,
			months: 2,
			days: 5,
			hours: 2,
			minutes: 30,
			seconds: 45
		});
	});

	it('splits 12+ calendar months into years and months', () => {
		const now = local(2027, 1, 15, 10, 0);
		const target = addLocalMonths(now, 14);
		const parts = countdownBetween(now, target);
		expect(parts).toMatchObject({ expired: false, years: 1, months: 2, days: 0, hours: 0, minutes: 0, seconds: 0 });

		const twoYears = countdownBetween(now, addLocalMonths(now, 25));
		expect(twoYears).toMatchObject({ years: 2, months: 1, days: 0 });
	});

	it('matches the month-clamped arithmetic exactly (31 Jan → 28 Feb is 1 month)', () => {
		const jan31 = local(2027, 1, 31, 10, 0);
		expect(countdownBetween(jan31, local(2027, 2, 28, 10, 0))).toMatchObject({
			expired: false,
			years: 0,
			months: 1,
			days: 0,
			hours: 0
		});
		// One day earlier, a whole month does not fit yet → 27 days.
		expect(countdownBetween(jan31, local(2027, 2, 27, 10, 0))).toMatchObject({
			months: 0,
			days: 27,
			hours: 0
		});
		// Leap year: 31 Jan 2028 + 1 month = 29 Feb 2028.
		expect(countdownBetween(local(2028, 1, 31, 10, 0), local(2028, 2, 29, 10, 0))).toMatchObject({
			months: 1,
			days: 0
		});
	});

	it('counts calendar days across a DST change and keeps hours/minutes/seconds as durations', () => {
		// 13 Mar 2027 09:00 → 14 Mar 2027 09:00 is one calendar day even if the night is 23/25 h long.
		expect(countdownBetween(local(2027, 3, 13, 9, 0), local(2027, 3, 14, 9, 0))).toMatchObject({
			days: 1,
			hours: 0,
			minutes: 0,
			seconds: 0
		});
		const base = local(2027, 6, 1, 10, 0, 0);
		expect(countdownBetween(base, base + 3_661_000)).toMatchObject({
			days: 0,
			hours: 1,
			minutes: 1,
			seconds: 1
		});
		expect(countdownBetween(base, base + 59_000)).toMatchObject({
			minutes: 0,
			seconds: 59
		});
	});

	it('is expired at or after the target and for invalid input', () => {
		const now = local(2027, 1, 15, 10, 0);
		const atTarget = countdownBetween(now, now);
		expect(atTarget).toEqual({ expired: true, totalMs: 0, years: 0, months: 0, days: 0, hours: 0, minutes: 0, seconds: 0 });
		expect(countdownBetween(now, now - 5000).expired).toBe(true);
		expect(countdownBetween(Number.NaN, now).expired).toBe(true);
		expect(countdownBetween(now, Number.NaN).expired).toBe(true);
	});

	it('adapts the visible units to how far away the target is', () => {
		const now = local(2027, 1, 15, 10, 0, 0);
		// Years/months away → years (if any), months, days, hours.
		expect(names(countdownBetween(now, addLocalMonths(now, 14)))).toEqual(['years', 'months', 'days', 'hours']);
		expect(names(countdownBetween(now, local(2027, 3, 20, 12, 30, 45)))).toEqual(['months', 'days', 'hours']);
		// Days away → days, hours, minutes, seconds.
		expect(names(countdownBetween(now, local(2027, 1, 17, 12, 34, 56)))).toEqual([
			'days',
			'hours',
			'minutes',
			'seconds'
		]);
		// Hours → hours, minutes, seconds.
		expect(names(countdownBetween(now, local(2027, 1, 15, 13, 2, 3)))).toEqual(['hours', 'minutes', 'seconds']);
		// Same minute → minutes, seconds.
		expect(names(countdownBetween(now, local(2027, 1, 15, 10, 2, 3)))).toEqual(['minutes', 'seconds']);
		// Under a minute → seconds only.
		expect(names(countdownBetween(now, now + 9_000))).toEqual(['seconds']);
		// Expired → no tiles.
		expect(countdownDisplayUnits(countdownBetween(now, now))).toEqual([]);
	});

	it('labels tiles in singular/plural and formats the spoken text', () => {
		const now = local(2027, 1, 15, 10, 0, 0);
		const one = countdownBetween(now, local(2027, 1, 15, 11, 1, 1));
		expect(countdownDisplayUnits(one).map((item) => [item.short, item.long, item.value])).toEqual([
			['hr', 'hour', 1],
			['min', 'minute', 1],
			['sec', 'second', 1]
		]);
		const many = countdownBetween(now, local(2027, 1, 17, 13, 2, 3));
		expect(countdownDisplayUnits(many).map((item) => [item.short, item.long, item.value])).toEqual([
			['days', 'days', 2],
			['hrs', 'hours', 3],
			['min', 'minutes', 2],
			['sec', 'seconds', 3]
		]);
		const months = countdownBetween(now, addLocalMonths(now, 25));
		expect(countdownDisplayUnits(months).map((item) => [item.unit, item.short, item.long, item.value])).toEqual([
			['years', 'yrs', 'years', 2],
			['months', 'mo', 'month', 1],
			['days', 'days', 'days', 0],
			['hours', 'hrs', 'hours', 0]
		]);
		expect(formatCountdownText(many)).toBe('2 days, 3 hours, 2 minutes, 3 seconds');
		expect(formatCountdownText(countdownBetween(now, addLocalMonths(now, 14)))).toBe(
			'1 year, 2 months, 0 days, 0 hours'
		);
		expect(formatCountdownText(countdownBetween(now, now))).toBe("It's time to see each other");
	});
});

describe('date-time input helpers', () => {
	it('round-trips local date-time input values', () => {
		const ms = local(2027, 1, 3, 14, 5);
		expect(toLocalDateTimeInput(ms)).toBe('2027-01-03T14:05');
		expect(fromLocalDateTimeInput('2027-01-03T14:05')).toBe(ms);
		expect(fromLocalDateTimeInput('2027-01-03T14:05:30')).toBe(local(2027, 1, 3, 14, 5, 30));
		expect(toLocalDateTimeInput(local(2027, 12, 31, 0, 0))).toBe('2027-12-31T00:00');
	});

	it('rejects empty, malformed and rolled-over dates', () => {
		expect(fromLocalDateTimeInput('')).toBeNull();
		expect(fromLocalDateTimeInput('tomorrow')).toBeNull();
		expect(fromLocalDateTimeInput('2027-01-03')).toBeNull();
		expect(fromLocalDateTimeInput('2027-02-31T10:00')).toBeNull();
		expect(fromLocalDateTimeInput('2027-13-01T10:00')).toBeNull();
		expect(fromLocalDateTimeInput('2027-01-03T24:00')).toBeNull();
		expect(fromLocalDateTimeInput('2027-01-03T10:60')).toBeNull();
		expect(toLocalDateTimeInput(Number.NaN)).toBe('');
	});
});

describe('countdown schema + service', () => {
	let countdown: typeof import('../src/lib/server/services/countdown.ts');
	let _auth: typeof import('../src/lib/server/services/auth.ts');

	beforeAll(async () => {
		countdown = await import('../src/lib/server/services/countdown.ts');
		_auth = await import('../src/lib/server/services/auth.ts');
	});

	beforeEach(() => {
		countdown.clearCountdown();
	});

	it('validates the PUT body', () => {
		expect(CountdownSetSchema.safeParse({ targetAt: '2027-01-03T14:05:00.000Z' }).success).toBe(true);
		expect(
			CountdownSetSchema.safeParse({ targetAt: '2027-01-03T14:05:00.000Z', label: '  Next visit  ' })
		).toMatchObject({ success: true, data: { label: 'Next visit' } });
		expect(CountdownSetSchema.safeParse({ targetAt: 'not-a-date' }).success).toBe(false);
		expect(CountdownSetSchema.safeParse({ targetAt: '2027-01-03T14:05:00.000Z', label: 'x'.repeat(61) }).success).toBe(
			false
		);
	});

	it('sets, edits, and clears the shared countdown for either person', () => {
		const owner = authFor('owner');
		const partner = authFor('partner');
		expect(countdown.getCountdown()).toBeNull();

		const now = Date.now();
		const target = now + 3 * 24 * 60 * 60 * 1000;
		const created = countdown.setCountdown(owner, {
			targetAt: new Date(target).toISOString(),
			label: '  Next visit  '
		});
		expect(created.label).toBe('Next visit');
		expect(created.targetAt).toBe(new Date(target).toISOString());
		expect(created.setBy).toBe('owner');
		expect(Date.parse(created.createdAt)).toBeGreaterThan(0);
		expect(created.updatedAt).toBe(created.createdAt);
		expect(countdown.getCountdown()).toEqual(created);

		// The other person sees the same countdown and can edit it: created_at is kept, setBy updated.
		expect(countdown.getCountdown()).toEqual(created);
		const later = now + 10 * 24 * 60 * 60 * 1000;
		const edited = countdown.setCountdown(partner, {
			targetAt: new Date(later).toISOString(),
			label: ''
		});
		expect(edited.label).toBe('');
		expect(edited.targetAt).toBe(new Date(later).toISOString());
		expect(edited.setBy).toBe('partner');
		expect(edited.createdAt).toBe(created.createdAt);
		expect(Date.parse(edited.updatedAt)).toBeGreaterThanOrEqual(Date.parse(created.updatedAt));

		// Either person can clear it; clearing twice is harmless.
		countdown.clearCountdown();
		expect(countdown.getCountdown()).toBeNull();
		countdown.clearCountdown();
		expect(countdown.getCountdown()).toBeNull();
	});

	it('refuses past times, times too far away and invalid dates', () => {
		const owner = authFor('owner');
		const expectValidation = (targetAt: string, fragment: string) => {
			try {
				countdown.setCountdown(owner, { targetAt });
				throw new Error('expected setCountdown to throw');
			} catch (err) {
				expect((err as { status?: number }).status).toBe(400);
				expect((err as { code?: string }).code).toBe('validation_error');
				expect((err as Error).message).toContain(fragment);
			}
		};
		expectValidation(new Date(Date.now() - 60_000).toISOString(), 'future');
		expectValidation(new Date(Date.now() + 11 * 365 * 24 * 60 * 60 * 1000).toISOString(), 'next 10 years');
		expectValidation('nonsense', 'valid date-time');
		expect(countdown.getCountdown()).toBeNull();
	});

	it('keeps the label within the limit and trims it', () => {
		const owner = authFor('owner');
		const saved = countdown.setCountdown(owner, {
			targetAt: new Date(Date.now() + 60_000).toISOString(),
			label: `  ${'a'.repeat(80)}  `
		});
		expect(saved.label).toHaveLength(60);
	});
});

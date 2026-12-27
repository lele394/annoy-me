import { describe, expect, it } from 'vitest';
import {
	ACCENT_COLOR_RE,
	ACCENT_PRESETS,
	DEFAULT_ACCENTS,
	normalizeAccentColor,
	resolveAccentColor
} from '../src/lib/shared/accents.ts';
import {
	duplicateHeadline,
	duplicateUploaderNames,
	duplicateUploaderSentence,
	parseDuplicateDetails
} from '../src/lib/shared/duplicates.ts';
import {
	decideMediaCacheHit,
	derivativeCacheKey,
	isCacheExpired,
	MS_PER_DAY,
	utcDayKey,
	type MediaCachePolicy,
	type MediaCacheState
} from '../src/lib/shared/media-cache.ts';

const POLICY: MediaCachePolicy = { hitsPerDay: 2, ttlDays: 5 };
const DAY1 = Date.UTC(2026, 11, 27, 9, 0, 0);
const HOUR = 60 * 60 * 1000;

describe('media derivative cache policy (parameterised)', () => {
	it('formats UTC day keys and cache keys', () => {
		expect(utcDayKey(Date.UTC(2026, 0, 5, 23, 59, 59))).toBe('2026-01-05');
		expect(utcDayKey(Date.UTC(2026, 11, 27, 9))).toBe('2026-12-27');
		expect(derivativeCacheKey(1200)).toBe('w1200');
		expect(derivativeCacheKey(1200.4)).toBe('w1200');
	});

	it('builds the WebP on the fly twice a day and caches it on the 3rd hit for the TTL', () => {
		const key = 'w1200';
		// Hits 1 & 2 (same UTC day): no cache, no TTL.
		const d1 = decideMediaCacheHit(null, DAY1, key, POLICY, false);
		expect(d1).toEqual({
			state: { day: '2026-12-27', hitsToday: 1, cachedUntil: 0, cacheKey: null },
			hitCached: false,
			shouldCacheNow: false
		});
		const d2 = decideMediaCacheHit(d1.state, DAY1 + 1000, key, POLICY, false);
		expect(d2.state.hitsToday).toBe(2);
		expect(d2.shouldCacheNow).toBe(false);
		expect(d2.state.cachedUntil).toBe(0);
		// Hit 3: more than twice → cache now for 5 days.
		const t3 = DAY1 + 2000;
		const d3 = decideMediaCacheHit(d2.state, t3, key, POLICY, false);
		expect(d3.shouldCacheNow).toBe(true);
		expect(d3.hitCached).toBe(false);
		expect(d3.state.hitsToday).toBe(3);
		expect(d3.state.cachedUntil).toBe(t3 + 5 * MS_PER_DAY);
		expect(d3.state.cacheKey).toBe(key);
	});

	it('serves from cache while valid and resets the TTL timer on every cache hit', () => {
		const key = 'w1200';
		const cached: MediaCacheState = {
			day: '2026-12-27',
			hitsToday: 3,
			cachedUntil: DAY1 + 5 * MS_PER_DAY,
			cacheKey: key
		};
		const t4 = DAY1 + HOUR;
		const hit = decideMediaCacheHit(cached, t4, key, POLICY, true);
		expect(hit.hitCached).toBe(true);
		expect(hit.shouldCacheNow).toBe(false);
		expect(hit.state.hitsToday).toBe(4);
		expect(hit.state.cachedUntil).toBe(t4 + 5 * MS_PER_DAY);
		expect(hit.state.cacheKey).toBe(key);

		// Four days later, still cached → served from cache and pushed out another 5 days.
		const t5 = t4 + 4 * MS_PER_DAY;
		const hit2 = decideMediaCacheHit(hit.state, t5, key, POLICY, true);
		expect(hit2.hitCached).toBe(true);
		expect(hit2.state.cachedUntil).toBe(t5 + 5 * MS_PER_DAY);
	});

	it('resets the daily hit counter on a new UTC day without dropping a live cache entry', () => {
		const key = 'w1200';
		const cached: MediaCacheState = {
			day: '2026-12-27',
			hitsToday: 7,
			cachedUntil: DAY1 + 5 * MS_PER_DAY,
			cacheKey: key
		};
		const nextDay = Date.UTC(2026, 11, 28, 0, 1, 0);
		const hit = decideMediaCacheHit(cached, nextDay, key, POLICY, true);
		expect(hit.hitCached).toBe(true);
		expect(hit.state.day).toBe('2026-12-28');
		expect(hit.state.hitsToday).toBe(1);
		expect(hit.state.cachedUntil).toBe(nextDay + 5 * MS_PER_DAY);
	});

	it('after the cache expires, the hit count starts over and the 3rd hit of that day re-caches', () => {
		const key = 'w1200';
		const expired: MediaCacheState = {
			day: '2026-12-27',
			hitsToday: 4,
			cachedUntil: DAY1,
			cacheKey: key
		};
		const later = DAY1 + 10 * MS_PER_DAY;
		const h1 = decideMediaCacheHit(expired, later, key, POLICY, true);
		expect(h1.hitCached).toBe(false);
		expect(h1.shouldCacheNow).toBe(false);
		expect(h1.state.hitsToday).toBe(1);
		expect(h1.state.cachedUntil).toBe(0);
		expect(h1.state.cacheKey).toBeNull();
		const h2 = decideMediaCacheHit(h1.state, later + 1000, key, POLICY, true);
		expect(h2.shouldCacheNow).toBe(false);
		const h3 = decideMediaCacheHit(h2.state, later + 2000, key, POLICY, true);
		expect(h3.shouldCacheNow).toBe(true);
		expect(h3.state.cachedUntil).toBe(later + 2000 + 5 * MS_PER_DAY);
	});

	it('re-caches when the cache file is missing or the cache key changed', () => {
		const key = 'w1200';
		const state: MediaCacheState = {
			day: '2026-12-27',
			hitsToday: 3,
			cachedUntil: DAY1 + 5 * MS_PER_DAY,
			cacheKey: key
		};
		// File missing: treated as a miss; today's count is already > 2 → rebuild + cache now.
		const missing = decideMediaCacheHit(state, DAY1 + HOUR, key, POLICY, false);
		expect(missing.hitCached).toBe(false);
		expect(missing.shouldCacheNow).toBe(true);
		expect(missing.state.cachedUntil).toBe(DAY1 + HOUR + 5 * MS_PER_DAY);
		// Different derivative size: old cache entry does not apply; hit counter decides.
		const otherKey = decideMediaCacheHit(state, DAY1 + HOUR, 'w800', POLICY, true);
		expect(otherKey.hitCached).toBe(false);
		expect(otherKey.shouldCacheNow).toBe(true);
		expect(otherKey.state.cacheKey).toBe('w800');
	});

	it('honours custom thresholds and TTLs (including disabling the cache with ttlDays = 0)', () => {
		const key = 'w1200';
		// hitsPerDay = 0 → the very first hit caches.
		const immediate = decideMediaCacheHit(null, DAY1, key, { hitsPerDay: 0, ttlDays: 1 }, false);
		expect(immediate.shouldCacheNow).toBe(true);
		expect(immediate.state.cachedUntil).toBe(DAY1 + MS_PER_DAY);
		// hitsPerDay = 4 → 4 hits don't cache, the 5th does; ttlDays = 2.
		let st: MediaCacheState | null = null;
		const policy: MediaCachePolicy = { hitsPerDay: 4, ttlDays: 2 };
		for (let i = 1; i <= 4; i += 1) {
			const d = decideMediaCacheHit(st, DAY1 + i * 1000, key, policy, false);
			expect(d.shouldCacheNow).toBe(false);
			st = d.state;
		}
		const fifth = decideMediaCacheHit(st, DAY1 + 5000, key, policy, false);
		expect(fifth.shouldCacheNow).toBe(true);
		expect(fifth.state.cachedUntil).toBe(DAY1 + 5000 + 2 * MS_PER_DAY);
		// ttlDays = 0 → never cached, cachedUntil stays 0, usable cache ignored.
		const disabled = decideMediaCacheHit(
			{ day: '2026-12-27', hitsToday: 9, cachedUntil: DAY1 + 5 * MS_PER_DAY, cacheKey: key },
			DAY1 + 1000,
			key,
			{ hitsPerDay: 2, ttlDays: 0 },
			true
		);
		expect(disabled.hitCached).toBe(false);
		expect(disabled.shouldCacheNow).toBe(false);
		expect(disabled.state.cachedUntil).toBe(0);
		expect(disabled.state.cacheKey).toBeNull();
	});

	it('detects expired entries', () => {
		expect(isCacheExpired({ cachedUntil: 0 }, DAY1)).toBe(false);
		expect(isCacheExpired({ cachedUntil: DAY1 + 10 }, DAY1)).toBe(false);
		expect(isCacheExpired({ cachedUntil: DAY1 + 10 }, DAY1 + 10)).toBe(true);
		expect(isCacheExpired({ cachedUntil: DAY1 + 10 }, DAY1 + 20)).toBe(true);
	});
});

describe('accent colours', () => {
	it('defaults to sky for the owner and coral for the partner', () => {
		expect(DEFAULT_ACCENTS).toEqual({ owner: '#6b9bff', partner: '#ff6b5c' });
		expect(resolveAccentColor('owner', null)).toBe('#6b9bff');
		expect(resolveAccentColor('partner', undefined)).toBe('#ff6b5c');
		expect(resolveAccentColor('partner', 'not-a-color')).toBe('#ff6b5c');
		expect(resolveAccentColor('owner', '#B18CFF')).toBe('#b18cff');
	});

	it('normalises and validates hex colours', () => {
		expect(normalizeAccentColor('  #ABCDEF ')).toBe('#abcdef');
		expect(normalizeAccentColor('#000000')).toBe('#000000');
		expect(normalizeAccentColor('#fff')).toBeNull();
		expect(normalizeAccentColor('blue')).toBeNull();
		expect(normalizeAccentColor('#gggggg')).toBeNull();
		expect(normalizeAccentColor(null)).toBeNull();
	});

	it('ships valid preset swatches', () => {
		expect(ACCENT_PRESETS.length).toBeGreaterThanOrEqual(6);
		for (const preset of ACCENT_PRESETS) {
			expect(preset.name.length).toBeGreaterThan(0);
			expect(ACCENT_COLOR_RE.test(preset.value)).toBe(true);
			expect(normalizeAccentColor(preset.value)).toBe(preset.value);
		}
		// The original role colours are among the presets.
		expect(ACCENT_PRESETS.some((preset) => preset.value === DEFAULT_ACCENTS.owner)).toBe(true);
		expect(ACCENT_PRESETS.some((preset) => preset.value === DEFAULT_ACCENTS.partner)).toBe(true);
	});
});

describe('duplicate picture helpers', () => {
	it('formats the popup headline for one or many duplicates', () => {
		expect(duplicateHeadline(1)).toBe('1 duplicate image found and skipped');
		expect(duplicateHeadline(3)).toBe('3 duplicate images found and skipped');
		expect(duplicateHeadline(0)).toBe('0 duplicate images found and skipped');
	});

	it('parses and validates duplicate_media details', () => {
		expect(
			parseDuplicateDetails({
				mediaId: 'med_abc',
				uploadedBy: [
					{ role: 'owner', displayName: 'Léo' },
					{ role: 'owner', displayName: 'Léo again' },
					{ role: 'nope', displayName: 'X' },
					{ role: 'partner', displayName: '  ' },
					{ role: 'partner', displayName: 'Gem' }
				]
			})
		).toEqual({
			mediaId: 'med_abc',
			uploadedBy: [
				{ role: 'owner', displayName: 'Léo' },
				{ role: 'partner', displayName: 'Gem' }
			]
		});
		expect(parseDuplicateDetails(null)).toBeNull();
		expect(parseDuplicateDetails('nope')).toBeNull();
		expect(parseDuplicateDetails({ uploadedBy: 'nope' })).toBeNull();
		expect(parseDuplicateDetails({ uploadedBy: [] })).toEqual({ uploadedBy: [] });
	});

	it('names who uploaded it relative to the viewer (you vs their name)', () => {
		const details = {
			uploadedBy: [
				{ role: 'owner' as const, displayName: 'Léo' },
				{ role: 'partner' as const, displayName: 'Gem' }
			]
		};
		expect(duplicateUploaderNames(details, 'partner')).toEqual(['Léo', 'you']);
		expect(duplicateUploaderNames(details, 'owner')).toEqual(['Gem', 'you']);
		expect(
			duplicateUploaderNames({ uploadedBy: [{ role: 'owner', displayName: 'Léo' }] }, 'partner')
		).toEqual(['Léo']);
		expect(
			duplicateUploaderNames({ uploadedBy: [{ role: 'owner', displayName: 'Léo' }] }, 'owner')
		).toEqual(['you']);
		expect(duplicateUploaderNames({ uploadedBy: [] }, 'owner')).toEqual([]);
	});

	it('builds the "already uploaded by …" sentence', () => {
		expect(duplicateUploaderSentence([])).toBe('Already uploaded before.');
		expect(duplicateUploaderSentence(['you'])).toBe('Already uploaded by you.');
		expect(duplicateUploaderSentence(['Léo'])).toBe('Already uploaded by Léo.');
		expect(duplicateUploaderSentence(['Léo', 'you'])).toBe('Already uploaded by Léo and you.');
	});
});

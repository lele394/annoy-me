import { describe, expect, it } from 'vitest';
import {
	DEFAULT_BODY_SIZE_LIMIT,
	MULTIPART_OVERHEAD_BYTES,
	budgetForEncryptedBlob,
	budgetForEncryptedLarge,
	encryptedBlobBytes,
	encryptedLargeBytes,
	formatLimitBytes,
	mediaBudgetBytes,
	multipartRequestBytes,
	parseByteSizeLimit,
	resolveServerBodyLimit
} from '../src/lib/shared/upload-limits.ts';

const MB = 1024 * 1024;

describe('BODY_SIZE_LIMIT parsing (adapter-node compatible)', () => {
	it('parses whole bytes and K/M/G suffixes (1024-based, case-insensitive)', () => {
		expect(parseByteSizeLimit('512K')).toBe(512 * 1024);
		expect(parseByteSizeLimit('13M')).toBe(13 * MB);
		expect(parseByteSizeLimit('13m')).toBe(13 * MB);
		expect(parseByteSizeLimit('100M')).toBe(100 * MB);
		expect(parseByteSizeLimit('1G')).toBe(1024 * MB);
		expect(parseByteSizeLimit(' 2M ')).toBe(2 * MB);
		expect(parseByteSizeLimit('4096')).toBe(4096);
		expect(parseByteSizeLimit(2 * MB)).toBe(2 * MB);
	});

	it('falls back to the adapter-node default (512 KB) for unset/invalid values', () => {
		expect(DEFAULT_BODY_SIZE_LIMIT).toBe(512 * 1024);
		expect(parseByteSizeLimit(undefined)).toBe(512 * 1024);
		expect(parseByteSizeLimit('')).toBe(512 * 1024);
		expect(parseByteSizeLimit('abc')).toBe(512 * 1024);
		expect(parseByteSizeLimit('0M')).toBe(512 * 1024);
		expect(parseByteSizeLimit('-5M')).toBe(512 * 1024);
		expect(parseByteSizeLimit('12M', 1234)).toBe(12 * MB);
		expect(parseByteSizeLimit('abc', 1234)).toBe(1234);
	});

	it('formats limits for the too-big dialog', () => {
		expect(formatLimitBytes(13 * MB)).toBe('13 MB');
		expect(formatLimitBytes(512 * 1024)).toBe('512 KB');
		expect(formatLimitBytes(1.5 * MB)).toBe('1.5 MB');
		expect(formatLimitBytes(1024 * MB)).toBe('1.0 GB');
	});

	it('reads the exposed /me config value (null when unknown)', () => {
		expect(resolveServerBodyLimit({ bodySizeLimitBytes: 13 * MB })).toBe(13 * MB);
		expect(resolveServerBodyLimit({ bodySizeLimitBytes: null })).toBeNull();
		expect(resolveServerBodyLimit({})).toBeNull();
		expect(resolveServerBodyLimit(null)).toBeNull();
		expect(resolveServerBodyLimit({ bodySizeLimitBytes: -1 })).toBeNull();
	});
});

describe('multipart + encrypted upload size estimates', () => {
	it('adds a conservative multipart overhead to the request body', () => {
		expect(MULTIPART_OVERHEAD_BYTES).toBe(16 * 1024);
		expect(multipartRequestBytes(1000)).toBe(1000 + 16 * 1024);
		expect(multipartRequestBytes(1000, 500)).toBe(1500 + 16 * 1024);
		expect(multipartRequestBytes(1000, -50)).toBe(1000 + 16 * 1024);
		expect(multipartRequestBytes(Number.NaN)).toBe(16 * 1024);
		expect(mediaBudgetBytes(2 * MB)).toBe(2 * MB - 16 * 1024);
		expect(mediaBudgetBytes(2 * MB, 100 * 1024)).toBe(2 * MB - 116 * 1024);
		expect(mediaBudgetBytes(1000)).toBe(0);
	});

	it('matches the AES-GCM formats: one-shot IV+tag, chunked header + IV+tag per 4 MiB chunk', () => {
		expect(encryptedBlobBytes(0)).toBe(28);
		expect(encryptedBlobBytes(1000)).toBe(1028);
		expect(encryptedLargeBytes(0)).toBe(12 + 28);
		expect(encryptedLargeBytes(1000)).toBe(12 + 1000 + 28);
		expect(encryptedLargeBytes(4 * MB)).toBe(12 + 4 * MB + 28);
		expect(encryptedLargeBytes(4 * MB + 1)).toBe(12 + 4 * MB + 1 + 56);
	});

	it('computes plaintext budgets whose encrypted multipart request fits the limit', () => {
		for (const limit of [512 * 1024, 2 * MB, 13 * MB, 61 * MB]) {
			const blobBudget = budgetForEncryptedBlob(limit);
			expect(blobBudget).toBeGreaterThan(0);
			expect(multipartRequestBytes(encryptedBlobBytes(blobBudget))).toBeLessThanOrEqual(limit);

			const largeBudget = budgetForEncryptedLarge(limit);
			expect(largeBudget).toBeGreaterThan(0);
			expect(multipartRequestBytes(encryptedLargeBytes(largeBudget))).toBeLessThanOrEqual(limit);
		}
		expect(budgetForEncryptedBlob(100)).toBe(0);
		expect(budgetForEncryptedLarge(100)).toBe(0);
	});
});

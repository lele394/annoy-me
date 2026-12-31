// Shared helpers for the server's per-request body limit (adapter-node `BODY_SIZE_LIMIT`) and the
// client's preflight "This media is too big" dialog. Pure so the server config, the client and the
// tests agree on how the limit is parsed and how multipart/encrypted sizes are estimated.
import {
	SPICY_CHUNK_HEADER_BYTES,
	SPICY_IV_BYTES,
	SPICY_LARGE_CHUNK_BYTES,
	SPICY_TAG_BYTES
} from './spicy-crypto.ts';

/** adapter-node's default when `BODY_SIZE_LIMIT` is unset (512 KB). */
export const DEFAULT_BODY_SIZE_LIMIT = 512 * 1024;

/** Conservative multipart/form-data overhead: boundaries, part headers and small text fields. */
export const MULTIPART_OVERHEAD_BYTES = 16 * 1024;

/**
 * Parse a `BODY_SIZE_LIMIT` value the same way adapter-node does: plain bytes or a K/M/G suffix
 * (1024-based, case-insensitive). Invalid / non-positive values fall back to `fallback`.
 */
export function parseByteSizeLimit(
	raw: string | number | null | undefined,
	fallback: number = DEFAULT_BODY_SIZE_LIMIT
): number {
	if (raw === null || raw === undefined) return fallback;
	const text = String(raw).trim();
	if (!text) return fallback;
	const last = text[text.length - 1]?.toUpperCase() ?? '';
	const multiplier = last === 'K' ? 1024 : last === 'M' ? 1024 * 1024 : last === 'G' ? 1024 ** 3 : 1;
	const numberPart = multiplier !== 1 ? text.slice(0, -1) : text;
	const value = Number(numberPart);
	if (!Number.isFinite(value) || value <= 0) return fallback;
	return Math.floor(value * multiplier);
}

/** Human label for a byte limit ("13 MB", "512 KB", "1.5 GB"). */
export function formatLimitBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
	if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
	if (bytes >= 1024 * 1024) {
		const mb = bytes / (1024 * 1024);
		return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
	}
	if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${Math.round(bytes)} B`;
}

/** Estimated multipart request body size for one file + optional extra parts (poster, meta…). */
export function multipartRequestBytes(fileBytes: number, extraBytes = 0): number {
	const safe = (n: number) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
	return safe(fileBytes) + safe(extraBytes) + MULTIPART_OVERHEAD_BYTES;
}

/** Largest plain media payload that still fits a request body limit after extra parts + overhead. */
export function mediaBudgetBytes(limitBytes: number, extraBytes = 0): number {
	const safe = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);
	return Math.max(0, Math.floor(safe(limitBytes) - safe(extraBytes) - MULTIPART_OVERHEAD_BYTES));
}

/** Exact ciphertext size of `encryptBlob` (one-shot AES-GCM: IV + tag overhead). */
export function encryptedBlobBytes(plainBytes: number): number {
	const plain = Number.isFinite(plainBytes) && plainBytes > 0 ? Math.round(plainBytes) : 0;
	return plain + SPICY_IV_BYTES + SPICY_TAG_BYTES;
}

/** Exact ciphertext size of `encryptLargeBlob` (12-byte header + IV+tag per 4 MiB chunk). */
export function encryptedLargeBytes(plainBytes: number): number {
	const plain = Number.isFinite(plainBytes) && plainBytes > 0 ? Math.round(plainBytes) : 0;
	const chunkCount = Math.max(1, Math.ceil(plain / SPICY_LARGE_CHUNK_BYTES));
	const perChunk = SPICY_IV_BYTES + SPICY_TAG_BYTES;
	return SPICY_CHUNK_HEADER_BYTES + plain + chunkCount * perChunk;
}

/** Plaintext budget so one `encryptBlob` upload stays inside a server body limit. */
export function budgetForEncryptedBlob(limitBytes: number): number {
	const safeLimit = Number.isFinite(limitBytes) && limitBytes > 0 ? limitBytes : 0;
	return Math.max(
		0,
		Math.floor(
			safeLimit - MULTIPART_OVERHEAD_BYTES - (SPICY_IV_BYTES + SPICY_TAG_BYTES) - 1024
		)
	);
}

/** Plaintext budget so one `encryptLargeBlob` upload stays inside a server body limit. */
export function budgetForEncryptedLarge(limitBytes: number): number {
	let plain = Math.max(0, Math.floor((Number.isFinite(limitBytes) && limitBytes > 0 ? limitBytes : 0) - MULTIPART_OVERHEAD_BYTES - 2048));
	for (let attempt = 0; attempt < 6; attempt += 1) {
		const total = multipartRequestBytes(encryptedLargeBytes(plain));
		if (total <= limitBytes) return Math.max(0, plain - 4096);
		plain -= total - limitBytes + 4096;
		if (plain <= 0) return 0;
	}
	return Math.max(0, Math.floor(plain));
}

/** Server `/me` config carries the limit as a number or null (unknown / dev). */
export function resolveServerBodyLimit(
	config: { bodySizeLimitBytes?: unknown } | null | undefined
): number | null {
	const value = config?.bodySizeLimitBytes;
	return typeof value === 'number' && Number.isFinite(value) && value > 0
		? Math.floor(value)
		: null;
}

/** Largest upload endpoint cap the app uses for a single media request (helpful for hints). */
export function describeBodyLimit(limitBytes: number): string {
	return formatLimitBytes(limitBytes);
}

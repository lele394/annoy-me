// End-to-end encryption primitives for the Spicy section. Pure Web Crypto, usable from the PWA and
// from Node tests — the server never calls these with real secrets (it only stores wrapped keys and
// ciphertext).
//
// Key hierarchy:
//   master password ──PBKDF2-SHA-256(salt, iterations)──▶ KEK (AES-GCM 256, never leaves the device)
//   KEK ──AES-GCM-wraps──▶ CEK (random 256-bit content key)
//   CEK ──AES-GCM (fresh 12-byte IV per message)──▶ files, thumbnails, metadata, notes
//
// The server stores the salt, KDF parameters and the wrapped CEK (and ciphertext blobs). It never
// sees the master password, the KEK or the CEK. Each device additionally wraps the CEK under a key
// derived from its own 6-digit unlock code and keeps that wrapped copy in IndexedDB, so unlocking
// the section only needs the code.
//
// Binary format of every ciphertext (wrapped CEK, files, metadata, notes):
//   [12-byte random IV][AES-GCM ciphertext + 16-byte tag]

export const SPICY_KDF = 'PBKDF2-SHA-256' as const;
/** OWASP-style PBKDF2-HMAC-SHA-256 work factor for the long-lived master password. */
export const SPICY_MASTER_ITERATIONS = 600_000;
/** Work factor for the device-local 6-digit code wrapping (unlock stays fast on phones). */
export const SPICY_CODE_ITERATIONS = 250_000;
export const SPICY_SALT_BYTES = 16;
export const SPICY_IV_BYTES = 12;
export const SPICY_CEK_BYTES = 32;
export const SPICY_TAG_BYTES = 16;
/** Shortest possible ciphertext: IV + GCM tag (empty plaintext). */
export const SPICY_MIN_CIPHER_BYTES = SPICY_IV_BYTES + SPICY_TAG_BYTES;

export type SpicyCryptoErrorCode =
	| 'crypto_unavailable'
	| 'invalid_data'
	| 'decrypt_failed';

export class SpicyCryptoError extends Error {
	constructor(
		public code: SpicyCryptoErrorCode,
		message: string
	) {
		super(message);
		this.name = 'SpicyCryptoError';
	}
}

/** Standard base64 (with padding) — used for salts, wrapped keys and ciphertext notes in JSON. */
export const SPICY_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Copy into a plain ArrayBuffer-backed view (satisfies strict BufferSource typings). */
function bytesSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
	const copy = new Uint8Array(bytes.length);
	copy.set(bytes);
	return copy;
}

function getSubtle(): SubtleCrypto {
	const subtle =
		typeof globalThis.crypto !== 'undefined' && globalThis.crypto
			? globalThis.crypto.subtle
			: undefined;
	if (!subtle) {
		throw new SpicyCryptoError(
			'crypto_unavailable',
			'Encryption needs HTTPS (or localhost) in this browser.'
		);
	}
	return subtle;
}

/** True when Web Crypto is available (HTTPS or localhost in browsers). */
export function isSpicyCryptoAvailable(): boolean {
	try {
		getSubtle();
		return true;
	} catch {
		return false;
	}
}

/** Cryptographically random bytes (chunked: getRandomValues accepts at most 65 536 bytes per call). */
export function randomBytes(length: number): Uint8Array {
	const out = new Uint8Array(length);
	const maxPerCall = 65_536;
	for (let offset = 0; offset < length; offset += maxPerCall) {
		globalThis.crypto.getRandomValues(out.subarray(offset, Math.min(length, offset + maxPerCall)));
	}
	return out;
}

/** Bytes → standard base64 (chunked so multi-MB blobs don't blow the call stack). */
export function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
	}
	return btoa(binary);
}

/** Standard base64 → bytes; throws SpicyCryptoError('invalid_data') for malformed input. */
export function base64ToBytes(value: string): Uint8Array {
	if (typeof value !== 'string' || value.length % 4 !== 0 || !SPICY_BASE64_RE.test(value)) {
		throw new SpicyCryptoError('invalid_data', 'That encrypted value is not valid base64.');
	}
	let binary: string;
	try {
		binary = atob(value);
	} catch {
		throw new SpicyCryptoError('invalid_data', 'That encrypted value is not valid base64.');
	}
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
	return out;
}

/** True when a string is canonical base64 that decodes to at most `maxBytes` bytes. */
export function isValidBase64Within(value: string, maxBytes: number): boolean {
	if (typeof value !== 'string' || value.length % 4 !== 0 || !SPICY_BASE64_RE.test(value)) return false;
	return (value.length / 4) * 3 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0) <= maxBytes;
}

/**
 * Derive the AES-GCM key-encryption key (KEK) from a master password (or a device code) with
 * PBKDF2-HMAC-SHA-256. The secret is NFKC-normalised so the same sentence typed on different
 * keyboards/devices derives the same key. There is no length limit on the password.
 */
export async function deriveWrappingKey(
	secret: string,
	salt: Uint8Array,
	iterations: number
): Promise<CryptoKey> {
	const subtle = getSubtle();
	if (!Number.isInteger(iterations) || iterations < 1) {
		throw new SpicyCryptoError('invalid_data', 'Invalid key-derivation parameters.');
	}
	const baseKey = await subtle.importKey(
		'raw',
		bytesSource(encoder.encode(secret.normalize('NFKC'))),
		'PBKDF2',
		false,
		['deriveKey']
	);
	return subtle.deriveKey(
		{ name: 'PBKDF2', salt: bytesSource(salt), iterations, hash: 'SHA-256' },
		baseKey,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt']
	);
}

/** Fresh random 256-bit content-encryption key (raw bytes; held in memory only while unlocked). */
export function generateCek(): Uint8Array {
	return randomBytes(SPICY_CEK_BYTES);
}

/** Import raw CEK bytes as a non-extractable AES-GCM key for encrypting/decrypting content. */
export async function importCek(raw: Uint8Array): Promise<CryptoKey> {
	const subtle = getSubtle();
	if (!(raw instanceof Uint8Array) || raw.length !== SPICY_CEK_BYTES) {
		throw new SpicyCryptoError('invalid_data', 'Invalid content key.');
	}
	return subtle.importKey('raw', bytesSource(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** AES-GCM encrypt bytes → `[12-byte IV][ciphertext + tag]`. Fresh random IV unless given. */
export async function encryptRaw(
	key: CryptoKey,
	plaintext: Uint8Array,
	iv: Uint8Array = randomBytes(SPICY_IV_BYTES)
): Promise<Uint8Array> {
	const subtle = getSubtle();
	if (iv.length !== SPICY_IV_BYTES) throw new SpicyCryptoError('invalid_data', 'Invalid IV length.');
	const cipher = new Uint8Array(
		await subtle.encrypt({ name: 'AES-GCM', iv: bytesSource(iv) }, key, bytesSource(plaintext))
	);
	const out = new Uint8Array(iv.length + cipher.length);
	out.set(iv, 0);
	out.set(cipher, iv.length);
	return out;
}

/** AES-GCM decrypt `[12-byte IV][ciphertext + tag]`; throws SpicyCryptoError on wrong key/tampering. */
export async function decryptRaw(key: CryptoKey, data: Uint8Array): Promise<Uint8Array> {
	const subtle = getSubtle();
	if (!(data instanceof Uint8Array) || data.length < SPICY_MIN_CIPHER_BYTES) {
		throw new SpicyCryptoError('invalid_data', 'That encrypted value is too short.');
	}
	const iv = data.subarray(0, SPICY_IV_BYTES);
	const cipher = data.subarray(SPICY_IV_BYTES);
	try {
		return new Uint8Array(
			await subtle.decrypt({ name: 'AES-GCM', iv: bytesSource(iv) }, key, bytesSource(cipher))
		);
	} catch {
		throw new SpicyCryptoError('decrypt_failed', "Couldn't decrypt — the key is wrong or the data is damaged.");
	}
}

/** Wrap the CEK with a key-encryption key → base64(iv || ciphertext). */
export async function wrapCek(cek: Uint8Array, wrappingKey: CryptoKey): Promise<string> {
	if (!(cek instanceof Uint8Array) || cek.length !== SPICY_CEK_BYTES) {
		throw new SpicyCryptoError('invalid_data', 'Invalid content key.');
	}
	return bytesToBase64(await encryptRaw(wrappingKey, cek));
}

/** Unwrap a wrapped CEK; throws SpicyCryptoError('decrypt_failed') when the secret is wrong. */
export async function unwrapCek(wrapped: string, wrappingKey: CryptoKey): Promise<Uint8Array> {
	let raw: Uint8Array;
	try {
		raw = await decryptRaw(wrappingKey, base64ToBytes(wrapped));
	} catch (err) {
		if (err instanceof SpicyCryptoError && err.code === 'invalid_data') throw err;
		throw new SpicyCryptoError('decrypt_failed', 'Wrong password or code.');
	}
	if (raw.length !== SPICY_CEK_BYTES) {
		throw new SpicyCryptoError('decrypt_failed', 'Wrong password or code.');
	}
	return raw;
}

/** Encrypt UTF-8 text → bytes (iv || ciphertext). */
export async function encryptString(key: CryptoKey, text: string): Promise<Uint8Array> {
	return encryptRaw(key, encoder.encode(text));
}

/** Decrypt bytes (iv || ciphertext) → UTF-8 text. */
export async function decryptString(key: CryptoKey, data: Uint8Array): Promise<string> {
	return decoder.decode(await decryptRaw(key, data));
}

/** Encrypt UTF-8 text → base64 (used for encrypted note bodies in JSON). */
export async function encryptStringToBase64(key: CryptoKey, text: string): Promise<string> {
	return bytesToBase64(await encryptString(key, text));
}

/** Decrypt a base64 note body → UTF-8 text. */
export async function decryptStringFromBase64(key: CryptoKey, value: string): Promise<string> {
	return decryptString(key, base64ToBytes(value));
}

/** Copy bytes into a plain ArrayBuffer-backed Blob. */
export function bytesToBlob(bytes: Uint8Array, type = 'application/octet-stream'): Blob {
	const copy = new Uint8Array(bytes.length);
	copy.set(bytes);
	return new Blob([copy.buffer], { type });
}

/** Encrypt a Blob's bytes → Blob of ciphertext (application/octet-stream). */
export async function encryptBlob(key: CryptoKey, blob: Blob): Promise<Blob> {
	const plain = new Uint8Array(await blob.arrayBuffer());
	return bytesToBlob(await encryptRaw(key, plain));
}

/** Decrypt ciphertext bytes → Blob of plaintext with the given MIME type. */
export async function decryptToBlob(
	key: CryptoKey,
	data: Uint8Array,
	mime: string
): Promise<Blob> {
	return bytesToBlob(await decryptRaw(key, data), mime);
}

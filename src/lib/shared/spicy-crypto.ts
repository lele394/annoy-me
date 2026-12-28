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

/**
 * Derive the dedicated Chat content key from the vault content key (HKDF-SHA-256, 32 bytes,
 * info `annoy-me chat key v1`) and import it as a non-extractable AES-GCM key. One-way: the Chat
 * key cannot decrypt Spicy content or recover the CEK, so it can be stored on-device for
 * auto-unlocked Chat without weakening the Spicy code lock.
 */
export async function deriveChatKey(cek: Uint8Array): Promise<CryptoKey> {
	const subtle = getSubtle();
	if (!(cek instanceof Uint8Array) || cek.length !== SPICY_CEK_BYTES) {
		throw new SpicyCryptoError('invalid_data', 'Invalid content key.');
	}
	const base = await subtle.importKey('raw', bytesSource(cek), 'HKDF', false, ['deriveBits']);
	const bits = await subtle.deriveBits(
		{
			name: 'HKDF',
			hash: 'SHA-256',
			salt: new Uint8Array(0),
			info: encoder.encode('annoy-me chat key v1')
		},
		base,
		256
	);
	const raw = new Uint8Array(bits);
	try {
		return await subtle.importKey('raw', bytesSource(raw), 'AES-GCM', false, [
			'encrypt',
			'decrypt'
		]);
	} finally {
		raw.fill(0);
	}
}

/**
 * Derive the device-local Chat notification key from the content key (HKDF-SHA-256, 32 bytes).
 * It encrypts push-notification preview lines on the sending device and is stored (raw) in a
 * separate small IndexedDB so the service worker can show previews while the app is closed/locked.
 * It is a one-way subkey: it cannot be used to decrypt Spicy/Chat content or recover the CEK.
 */
export async function deriveChatNotifyKey(
	cek: Uint8Array
): Promise<{ raw: Uint8Array<ArrayBuffer>; key: CryptoKey }> {
	const subtle = getSubtle();
	if (!(cek instanceof Uint8Array) || cek.length !== SPICY_CEK_BYTES) {
		throw new SpicyCryptoError('invalid_data', 'Invalid content key.');
	}
	const base = await subtle.importKey('raw', bytesSource(cek), 'HKDF', false, ['deriveBits']);
	const bits = await subtle.deriveBits(
		{
			name: 'HKDF',
			hash: 'SHA-256',
			salt: new Uint8Array(0),
			info: encoder.encode('annoy-me chat notification key v1')
		},
		base,
		256
	);
	const raw = new Uint8Array(bits);
	const key = await subtle.importKey('raw', bytesSource(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
	return { raw, key };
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

// ---------------------------------------------------------------------------------------------
// Chunked AES-256-GCM for large files (Spicy videos). One-shot encryption copies the whole file
// several times; splitting it into 4 MiB chunks keeps memory bounded on phones. Format:
//
//   header (12 bytes): "AMC1" | chunkSize (uint32 BE) | chunkCount (uint32 BE)
//   chunks:            [12-byte random IV][AES-GCM ciphertext + 16-byte tag] ...
//
// Every chunk has its own fresh IV and is authenticated with additional data = header || chunk
// index (uint32 BE), so swapping, duplicating, truncating or re-ordering chunks fails. The header
// only reveals the chunk size and count (the ciphertext length already reveals the file size).
// Photos keep using the single-shot `[IV][ciphertext+tag]` format above.
// ---------------------------------------------------------------------------------------------

export const SPICY_CHUNKED_MAGIC = new Uint8Array([0x41, 0x4d, 0x43, 0x31]); // "AMC1"
export const SPICY_CHUNK_HEADER_BYTES = 12;
export const SPICY_LARGE_CHUNK_BYTES = 4 * 1024 * 1024;
export const SPICY_LARGE_MAX_CHUNK_BYTES = 16 * 1024 * 1024;
export const SPICY_LARGE_MAX_CHUNKS = 10_000;

function largeHeader(chunkSize: number, chunkCount: number): Uint8Array<ArrayBuffer> {
	const header = new Uint8Array(SPICY_CHUNK_HEADER_BYTES);
	header.set(SPICY_CHUNKED_MAGIC, 0);
	const dv = new DataView(header.buffer);
	dv.setUint32(4, chunkSize, false);
	dv.setUint32(8, chunkCount, false);
	return header;
}

/** Per-chunk additional authenticated data: 12-byte header + 4-byte big-endian chunk index. */
function chunkAad(header: Uint8Array, index: number): Uint8Array<ArrayBuffer> {
	const aad = new Uint8Array(SPICY_CHUNK_HEADER_BYTES + 4);
	aad.set(header, 0);
	new DataView(aad.buffer).setUint32(SPICY_CHUNK_HEADER_BYTES, index, false);
	return aad;
}

export interface EncryptLargeOptions {
	/** Plaintext bytes per chunk (default 4 MiB; tests use tiny values). */
	chunkSize?: number;
}

/**
 * Encrypt a large Blob (e.g. a video) with AES-256-GCM in independently authenticated chunks.
 * Memory stays bounded to roughly one chunk at a time; the result is an opaque
 * `application/octet-stream` Blob (still with the ciphertext size ≈ plaintext + tiny overhead).
 */
export async function encryptLargeBlob(
	key: CryptoKey,
	blob: Blob,
	opts: EncryptLargeOptions = {}
): Promise<Blob> {
	const subtle = getSubtle();
	const chunkSize = opts.chunkSize ?? SPICY_LARGE_CHUNK_BYTES;
	if (
		!Number.isInteger(chunkSize) ||
		chunkSize < 1 ||
		chunkSize > SPICY_LARGE_MAX_CHUNK_BYTES
	) {
		throw new SpicyCryptoError('invalid_data', 'Invalid chunk size.');
	}
	const total = blob.size;
	const chunkCount = Math.max(1, Math.ceil(total / chunkSize));
	if (chunkCount > SPICY_LARGE_MAX_CHUNKS) {
		throw new SpicyCryptoError('invalid_data', 'That file is too large to encrypt.');
	}
	const header = largeHeader(chunkSize, chunkCount);
	const parts: BlobPart[] = [header];
	for (let index = 0; index < chunkCount; index += 1) {
		const start = index * chunkSize;
		const end = Math.min(total, start + chunkSize);
		const plain = new Uint8Array(await blob.slice(start, end).arrayBuffer());
		const iv = randomBytes(SPICY_IV_BYTES);
		const cipher = new Uint8Array(
			await subtle.encrypt(
				{ name: 'AES-GCM', iv: bytesSource(iv), additionalData: chunkAad(header, index) },
				key,
				bytesSource(plain)
			)
		);
		const out = new Uint8Array(iv.length + cipher.length);
		out.set(iv, 0);
		out.set(cipher, iv.length);
		parts.push(out);
	}
	return new Blob(parts, { type: 'application/octet-stream' });
}

/**
 * Decrypt a chunked AES-256-GCM ciphertext (from `encryptLargeBlob`) into a Blob with the given
 * MIME type. Rejects bad magic/lengths/framing as `invalid_data` and any tampering, reordering,
 * truncation or wrong key as `decrypt_failed`.
 */
export async function decryptLargeBlob(
	key: CryptoKey,
	data: Uint8Array,
	mime = 'application/octet-stream'
): Promise<Blob> {
	const subtle = getSubtle();
	if (!(data instanceof Uint8Array) || data.length < SPICY_CHUNK_HEADER_BYTES) {
		throw new SpicyCryptoError('invalid_data', 'That encrypted file is too short.');
	}
	for (let i = 0; i < SPICY_CHUNKED_MAGIC.length; i += 1) {
		if (data[i] !== SPICY_CHUNKED_MAGIC[i]) {
			throw new SpicyCryptoError('invalid_data', 'That encrypted file has an unknown format.');
		}
	}
	const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const chunkSize = dv.getUint32(4, false);
	const chunkCount = dv.getUint32(8, false);
	if (
		chunkSize < 1 ||
		chunkSize > SPICY_LARGE_MAX_CHUNK_BYTES ||
		chunkCount < 1 ||
		chunkCount > SPICY_LARGE_MAX_CHUNKS
	) {
		throw new SpicyCryptoError('invalid_data', 'That encrypted file has an invalid header.');
	}
	// Every chunk holds at least an IV + tag (28 bytes).
	if (data.length < SPICY_CHUNK_HEADER_BYTES + chunkCount * SPICY_MIN_CIPHER_BYTES) {
		throw new SpicyCryptoError('invalid_data', 'That encrypted file is incomplete.');
	}
	const header = data.subarray(0, SPICY_CHUNK_HEADER_BYTES);
	const parts: BlobPart[] = [];
	let offset = SPICY_CHUNK_HEADER_BYTES;
	for (let index = 0; index < chunkCount; index += 1) {
		const remaining = data.length - offset;
		const isLast = index === chunkCount - 1;
		let plainLength: number;
		if (!isLast) {
			plainLength = chunkSize;
			if (remaining < SPICY_IV_BYTES + plainLength + SPICY_TAG_BYTES) {
				throw new SpicyCryptoError('invalid_data', 'That encrypted file is incomplete.');
			}
		} else {
			const cipherLength = remaining - SPICY_IV_BYTES;
			if (cipherLength < SPICY_TAG_BYTES) {
				throw new SpicyCryptoError('invalid_data', 'That encrypted file is incomplete.');
			}
			plainLength = cipherLength - SPICY_TAG_BYTES;
			if (plainLength > chunkSize || (chunkCount > 1 && plainLength === 0)) {
				throw new SpicyCryptoError('invalid_data', 'That encrypted file has an invalid length.');
			}
		}
		const iv = data.subarray(offset, offset + SPICY_IV_BYTES);
		const cipherStart = offset + SPICY_IV_BYTES;
		const cipherEnd = cipherStart + plainLength + SPICY_TAG_BYTES;
		const cipher = data.subarray(cipherStart, cipherEnd);
		offset = cipherEnd;
		let plain: Uint8Array<ArrayBuffer>;
		try {
			plain = new Uint8Array(
				await subtle.decrypt(
					{ name: 'AES-GCM', iv: bytesSource(iv), additionalData: chunkAad(header, index) },
					key,
					bytesSource(cipher)
				)
			);
		} catch {
			throw new SpicyCryptoError(
				'decrypt_failed',
				"Couldn't decrypt — the key is wrong or the data is damaged."
			);
		}
		if (plain.length !== plainLength) {
			throw new SpicyCryptoError('decrypt_failed', 'The decrypted file has an unexpected length.');
		}
		parts.push(plain);
	}
	if (offset !== data.length) {
		throw new SpicyCryptoError('invalid_data', 'That encrypted file has trailing data.');
	}
	return new Blob(parts, { type: mime });
}

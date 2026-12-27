import { describe, expect, it } from 'vitest';
import {
	SPICY_CEK_BYTES,
	SPICY_CODE_ITERATIONS,
	SPICY_IV_BYTES,
	SPICY_MASTER_ITERATIONS,
	SPICY_MIN_CIPHER_BYTES,
	SPICY_SALT_BYTES,
	SpicyCryptoError,
	base64ToBytes,
	bytesToBase64,
	bytesToBlob,
	decryptRaw,
	decryptString,
	decryptStringFromBase64,
	decryptToBlob,
	deriveWrappingKey,
	encryptBlob,
	encryptRaw,
	encryptString,
	encryptStringToBase64,
	generateCek,
	importCek,
	isSpicyCryptoAvailable,
	isValidBase64Within,
	randomBytes,
	unwrapCek,
	wrapCek
} from '../src/lib/shared/spicy-crypto.ts';
import { SpicyKeyPutSchema, SpicyNoteBodySchema } from '../src/lib/shared/schemas.ts';

// Keep PBKDF2 cheap in unit tests; production defaults are checked separately below.
const TEST_ITERATIONS = 1_000;

function bytes(length: number, seed = 1): Uint8Array {
	const out = new Uint8Array(length);
	for (let i = 0; i < length; i += 1) out[i] = (seed * 37 + i * 11) % 256;
	return out;
}

async function expectCryptoError(fn: () => Promise<unknown>, code: string): Promise<void> {
	try {
		await fn();
	} catch (err) {
		expect(err).toBeInstanceOf(SpicyCryptoError);
		expect((err as SpicyCryptoError).code).toBe(code);
		return;
	}
	throw new Error('expected SpicyCryptoError');
}

describe('spicy crypto: parameters + base64', () => {
	it('exposes sane production defaults and Web Crypto availability', () => {
		expect(isSpicyCryptoAvailable()).toBe(true);
		expect(SPICY_MASTER_ITERATIONS).toBeGreaterThanOrEqual(600_000);
		expect(SPICY_CODE_ITERATIONS).toBeGreaterThanOrEqual(100_000);
		expect(SPICY_SALT_BYTES).toBe(16);
		expect(SPICY_IV_BYTES).toBe(12);
		expect(SPICY_CEK_BYTES).toBe(32);
		expect(SPICY_MIN_CIPHER_BYTES).toBe(28);
		expect(generateCek()).toHaveLength(32);
		expect(bytesToBase64(generateCek())).not.toBe(bytesToBase64(generateCek()));
		expect(randomBytes(16)).toHaveLength(16);
	});

	it('round-trips base64, including large buffers', () => {
		for (const length of [0, 1, 2, 3, 15, 16, 31, 32, 33, 100, 4096]) {
			const input = bytes(length, length + 3);
			const encoded = bytesToBase64(input);
			const decoded = base64ToBytes(encoded);
			expect(decoded).toEqual(input);
		}
		// 70 kB (bigger than the 0x8000 chunk used by bytesToBase64).
		const big = randomBytes(70_000);
		expect(base64ToBytes(bytesToBase64(big))).toEqual(big);
		expect(bytesToBase64(new Uint8Array([251, 255, 254]))).toBe('+//+');
	});

	it('rejects malformed base64', () => {
		for (const bad of ['abc', 'ab=c', '!!!!', 'AAAA=', 'A A A A', 'A===']) {
			expect(() => base64ToBytes(bad), bad).toThrow(SpicyCryptoError);
		}
		try {
			base64ToBytes('not base64!');
		} catch (err) {
			expect((err as SpicyCryptoError).code).toBe('invalid_data');
		}
		expect(isValidBase64Within(bytesToBase64(new Uint8Array(16)), 16)).toBe(true);
		expect(isValidBase64Within(bytesToBase64(new Uint8Array(17)), 16)).toBe(false);
		expect(isValidBase64Within('abc', 16)).toBe(false);
	});
});

describe('spicy crypto: master password → KEK → wrapped CEK', () => {
	it('derives the same wrapping key for the same password + salt and a different one otherwise', async () => {
		const salt = randomBytes(SPICY_SALT_BYTES);
		const k1 = await deriveWrappingKey('correct horse battery staple', salt, TEST_ITERATIONS);
		const k2 = await deriveWrappingKey('correct horse battery staple', salt, TEST_ITERATIONS);
		const other = await deriveWrappingKey('correct horse battery stapl', salt, TEST_ITERATIONS);
		const otherSalt = await deriveWrappingKey('correct horse battery staple', randomBytes(16), TEST_ITERATIONS);

		const cek = generateCek();
		const wrapped = await wrapCek(cek, k1);
		expect(await unwrapCek(wrapped, k2)).toEqual(cek);
		await expectCryptoError(() => unwrapCek(wrapped, other), 'decrypt_failed');
		await expectCryptoError(() => unwrapCek(wrapped, otherSalt), 'decrypt_failed');
	});

	it('normalises the password (NFKC) so the same sentence typed on different keyboards matches', async () => {
		const salt = randomBytes(SPICY_SALT_BYTES);
		const composed = 'café au lait — my favourite sentence';
		const decomposed = composed.normalize('NFD');
		expect(decomposed).not.toBe(composed);
		const k1 = await deriveWrappingKey(composed, salt, TEST_ITERATIONS);
		const k2 = await deriveWrappingKey(decomposed, salt, TEST_ITERATIONS);
		const cek = generateCek();
		const wrapped = await wrapCek(cek, k1);
		expect(await unwrapCek(wrapped, k2)).toEqual(cek);
	});

	it('handles long sentence-like passwords with no practical length limit', async () => {
		// A 6 000-character sentence still derives and unwraps correctly (only PBKDF2 iterations cost).
		const long = 'we are going to see each other again soon, '.repeat(140);
		expect(long.length).toBeGreaterThan(5000);
		const salt = randomBytes(SPICY_SALT_BYTES);
		const kek = await deriveWrappingKey(long, salt, TEST_ITERATIONS);
		const cek = generateCek();
		const wrapped = await wrapCek(cek, kek);
		expect(wrapped.length).toBeLessThan(200);
		expect(await unwrapCek(wrapped, await deriveWrappingKey(long, salt, TEST_ITERATIONS))).toEqual(cek);
		await expectCryptoError(
			() => deriveWrappingKey(long + '!', salt, TEST_ITERATIONS).then((k) => unwrapCek(wrapped, k)),
			'decrypt_failed'
		);
	});

	it('wraps the CEK as base64(iv || ciphertext) and rejects a bad wrap or wrong key length', async () => {
		const kek = await deriveWrappingKey('pw', randomBytes(16), TEST_ITERATIONS);
		const cek = generateCek();
		const wrapped = await wrapCek(cek, kek);
		const raw = base64ToBytes(wrapped);
		expect(raw.length).toBe(SPICY_IV_BYTES + 32 + 16);
		expect(raw.length).toBe(60);
		const second = await wrapCek(cek, kek);
		expect(second).not.toBe(wrapped); // fresh IV each time
		expect(await unwrapCek(second, kek)).toEqual(cek);

		await expectCryptoError(() => unwrapCek('not-base64!', kek), 'invalid_data');
		await expectCryptoError(() => unwrapCek(bytesToBase64(new Uint8Array(8)), kek), 'invalid_data');
		// Valid ciphertext but not a 32-byte key → refused as a wrong wrap.
		const shortKey = await importCek(generateCek());
		const wrongLength = bytesToBase64(await encryptRaw(shortKey, new Uint8Array(16)));
		await expectCryptoError(() => unwrapCek(wrongLength, kek), 'decrypt_failed');
		await expectCryptoError(() => wrapCek(new Uint8Array(16), kek), 'invalid_data');
	});

	it('works with a 6-digit device code as the wrapping secret', async () => {
		const salt = randomBytes(SPICY_SALT_BYTES);
		const cek = generateCek();
		const codeKey = await deriveWrappingKey('042817', salt, TEST_ITERATIONS);
		const wrapped = await wrapCek(cek, codeKey);
		expect(await unwrapCek(wrapped, await deriveWrappingKey('042817', salt, TEST_ITERATIONS))).toEqual(cek);
		await expectCryptoError(
			() => deriveWrappingKey('042818', salt, TEST_ITERATIONS).then((k) => unwrapCek(wrapped, k)),
			'decrypt_failed'
		);
	});
});

describe('spicy crypto: content encryption (AES-256-GCM)', () => {
	it('encrypts/decrypts bytes with a fresh IV each time and detects tampering', async () => {
		const key = await importCek(generateCek());
		const plain = bytes(1000, 7);
		const c1 = await encryptRaw(key, plain);
		const c2 = await encryptRaw(key, plain);
		expect(c1.length).toBe(plain.length + SPICY_IV_BYTES + 16);
		expect(c1).not.toEqual(c2); // different IVs
		expect(Array.from(c1.subarray(0, 12))).not.toEqual(Array.from(c2.subarray(0, 12)));
		expect(await decryptRaw(key, c1)).toEqual(plain);
		expect(await decryptRaw(key, c2)).toEqual(plain);

		// Flipping one ciphertext bit fails authentication.
		const tampered = new Uint8Array(c1);
		tampered[tampered.length - 1] ^= 0x01;
		await expectCryptoError(() => decryptRaw(key, tampered), 'decrypt_failed');
		// Flipping an IV byte also fails (GCM authenticates the IV implicitly via the tag).
		const tamperedIv = new Uint8Array(c1);
		tamperedIv[0] ^= 0x80;
		await expectCryptoError(() => decryptRaw(key, tamperedIv), 'decrypt_failed');

		// Wrong key fails; truncated / empty data fails as invalid.
		const wrongKey = await importCek(generateCek());
		await expectCryptoError(() => decryptRaw(wrongKey, c1), 'decrypt_failed');
		await expectCryptoError(() => decryptRaw(key, new Uint8Array(0)), 'invalid_data');
		await expectCryptoError(() => decryptRaw(key, c1.subarray(0, 27)), 'invalid_data');
		await expectCryptoError(() => decryptRaw(key, c1.subarray(0, c1.length - 1)), 'decrypt_failed');

		// Empty plaintext still round-trips (28-byte ciphertext = IV + tag).
		const empty = await encryptRaw(key, new Uint8Array(0));
		expect(empty.length).toBe(28);
		expect(await decryptRaw(key, empty)).toEqual(new Uint8Array(0));
		// Explicit IVs are honoured (12 bytes) and invalid IV lengths rejected.
		const fixed = randomBytes(12);
		const withIv = await encryptRaw(key, plain, fixed);
		expect(Array.from(withIv.subarray(0, 12))).toEqual(Array.from(fixed));
		expect(await decryptRaw(key, withIv)).toEqual(plain);
		await expectCryptoError(() => encryptRaw(key, plain, randomBytes(8)), 'invalid_data');
	});

	it('encrypts/decrypts text (including unicode, line breaks and base64 note bodies)', async () => {
		const key = await importCek(generateCek());
		const text = 'A private note for two 💌\nSecond line — with “quotes”, emoji 🎉 and ünïcödé.';
		const cipher = await encryptString(key, text);
		expect(await decryptString(key, cipher)).toBe(text);
		const body = await encryptStringToBase64(key, text);
		expect(isValidBase64Within(body, 4096)).toBe(true);
		expect(await decryptStringFromBase64(key, body)).toBe(text);
		// The ciphertext must not contain the plaintext.
		expect(Buffer.from(cipher).toString('utf8')).not.toContain('private note');
		expect(Buffer.from(base64ToBytes(body)).toString('utf8')).not.toContain('private note');
		const wrongKey = await importCek(generateCek());
		await expectCryptoError(() => decryptStringFromBase64(wrongKey, body), 'decrypt_failed');
	});

	it('encrypts/decrypts blobs (pictures) byte-for-byte', async () => {
		const key = await importCek(generateCek());
		// Bytes that look like a JPEG header + random payload; encryption must hide them.
		const plainBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...bytes(5000, 11)]);
		const plainBlob = bytesToBlob(plainBytes, 'image/jpeg');
		const cipherBlob = await encryptBlob(key, plainBlob);
		expect(cipherBlob.type).toBe('application/octet-stream');
		expect(cipherBlob.size).toBe(plainBytes.length + 28);
		const cipherBytes = new Uint8Array(await cipherBlob.arrayBuffer());
		expect(Array.from(cipherBytes.subarray(0, 2))).not.toEqual([0xff, 0xd8]);

		const decrypted = await decryptToBlob(key, cipherBytes, 'image/jpeg');
		expect(decrypted.type).toBe('image/jpeg');
		expect(new Uint8Array(await decrypted.arrayBuffer())).toEqual(plainBytes);
		const wrongBlobKey = await importCek(generateCek());
		await expectCryptoError(() => decryptToBlob(wrongBlobKey, cipherBytes, 'image/jpeg'), 'decrypt_failed');
	});
});

describe('spicy schemas', () => {
	it('accepts wrapped key material and rejects malformed or oversized fields', () => {
		const salt = bytesToBase64(randomBytes(16));
		const wrappedCek = bytesToBase64(randomBytes(60));
		expect(
			SpicyKeyPutSchema.safeParse({ kdf: 'PBKDF2-SHA-256', iterations: 600_000, salt, wrappedCek }).success
		).toBe(true);
		expect(SpicyKeyPutSchema.safeParse({ iterations: 600_000, salt, wrappedCek }).success).toBe(true);
		expect(SpicyKeyPutSchema.safeParse({ iterations: 99_999, salt, wrappedCek }).success).toBe(false);
		expect(SpicyKeyPutSchema.safeParse({ iterations: 2_000_001, salt, wrappedCek }).success).toBe(false);
		expect(SpicyKeyPutSchema.safeParse({ iterations: 600_000.5, salt, wrappedCek }).success).toBe(false);
		expect(SpicyKeyPutSchema.safeParse({ kdf: 'scrypt', iterations: 600_000, salt, wrappedCek }).success).toBe(false);
		expect(SpicyKeyPutSchema.safeParse({ iterations: 600_000, salt: bytesToBase64(randomBytes(8)), wrappedCek }).success).toBe(false);
		expect(SpicyKeyPutSchema.safeParse({ iterations: 600_000, salt, wrappedCek: bytesToBase64(randomBytes(20)) }).success).toBe(false);
		expect(SpicyKeyPutSchema.safeParse({ iterations: 600_000, salt: 'not base64!', wrappedCek }).success).toBe(false);
	});

	it('accepts encrypted note bodies and enforces ciphertext size bounds', () => {
		expect(SpicyNoteBodySchema.safeParse({ body: bytesToBase64(randomBytes(60)) }).success).toBe(true);
		expect(SpicyNoteBodySchema.safeParse({ body: bytesToBase64(new Uint8Array(20)) }).success).toBe(false);
		expect(SpicyNoteBodySchema.safeParse({ body: 'not base64!' }).success).toBe(false);
		// 128 KiB ciphertext (max) is accepted; one byte more is refused.
		const max = new Uint8Array(128 * 1024);
		expect(SpicyNoteBodySchema.safeParse({ body: bytesToBase64(max) }).success).toBe(true);
		expect(SpicyNoteBodySchema.safeParse({ body: bytesToBase64(new Uint8Array(max.length + 1)) }).success).toBe(false);
		// Worst-case UI note (20 000 four-byte UTF-8 characters) fits comfortably.
		const worstCase = new TextEncoder().encode('😀'.repeat(20_000));
		const cipher = bytesToBase64(new Uint8Array(worstCase.length + 28));
		expect(SpicyNoteBodySchema.safeParse({ body: cipher }).success).toBe(true);
	});
});

// Client-side Spicy vault state: public key info from the server, the device-local 6-digit code
// wrapping (IndexedDB kv `spicyDevice`) and the in-memory content key while the section is unlocked.
//
// Security rules enforced here:
//  - the master password, KEK and plaintext CEK never leave this module / device;
//  - the raw CEK lives in memory only while unlocked (or briefly while choosing a device code after
//    entering the master password) and is zeroed on lock();
//  - the 6-digit code never leaves the device — it only wraps the CEK for local storage, so
//    unlocking the section needs the code (or the master password) but never a server round-trip;
//  - a device cache is bound to the vault's keyId; a reset / new master password invalidates it.

import { api, errorMessage } from './api.ts';
import {
	chatNotifyKeyDel,
	chatNotifyKeyGet,
	chatNotifyKeySet,
	kvDel,
	kvGet,
	kvSet
} from './idb.ts';
import type { SpicyKeyInfo, SpicyKeyResponse } from '#lib/shared/types.ts';
import {
	SPICY_CODE_ITERATIONS,
	SPICY_KDF,
	SPICY_MASTER_ITERATIONS,
	SPICY_SALT_BYTES,
	SpicyCryptoError,
	base64ToBytes,
	bytesToBase64,
	deriveChatKey,
	deriveChatNotifyKey,
	deriveWrappingKey,
	generateCek,
	importCek,
	isSpicyCryptoAvailable,
	randomBytes,
	unwrapCek,
	wrapCek
} from '#lib/shared/spicy-crypto.ts';

export interface SpicyDeviceCache {
	/** Vault this wrapped key belongs to (must match the server key info's keyId). */
	keyId: string;
	/** base64 local salt for the 6-digit-code KDF. */
	salt: string;
	iterations: number;
	/** base64(iv || ciphertext): the CEK wrapped under the device-code key. */
	wrappedCek: string;
}

export type SpicyUnlockErrorCode =
	| 'wrong_password'
	| 'wrong_code'
	| 'invalid_code'
	| 'invalid_input'
	| 'crypto_unavailable'
	| 'not_configured'
	| 'no_device_key'
	| 'api_error';

export class SpicyUnlockError extends Error {
	constructor(
		public code: SpicyUnlockErrorCode,
		message: string
	) {
		super(message);
		this.name = 'SpicyUnlockError';
	}
}

const KEY_CACHE = 'spicyKeyInfo';
const DEVICE_CACHE = 'spicyDevice';
/** Stored Chat key: `{ keyId, key: CryptoKey }` (non-extractable AES-GCM key derived from the CEK). */
const CHAT_KEY_CACHE = 'chatKey';
/** Manual Chat lock flag (boolean, IndexedDB kv). */
const CHAT_LOCK_FLAG = 'chatLocked';
const CODE_RE = /^\d{6}$/;

interface ChatKeyCache {
	keyId: string;
	key: CryptoKey;
}

function isChatKeyCache(value: unknown): value is ChatKeyCache {
	if (!value || typeof value !== 'object') return false;
	const entry = value as Record<string, unknown>;
	return (
		typeof entry.keyId === 'string' &&
		entry.keyId.length > 0 &&
		typeof CryptoKey !== 'undefined' &&
		entry.key instanceof CryptoKey
	);
}

function isDeviceCache(value: unknown): value is SpicyDeviceCache {
	if (!value || typeof value !== 'object') return false;
	const entry = value as Record<string, unknown>;
	return (
		typeof entry.keyId === 'string' &&
		entry.keyId.length > 0 &&
		typeof entry.salt === 'string' &&
		typeof entry.iterations === 'number' &&
		Number.isInteger(entry.iterations) &&
		entry.iterations > 0 &&
		typeof entry.wrappedCek === 'string' &&
		entry.wrappedCek.length > 0
	);
}

function messageOf(err: unknown, fallback: string): string {
	if (err instanceof SpicyUnlockError || err instanceof SpicyCryptoError) return err.message;
	return errorMessage(err, fallback);
}

class SpicyState {
	/** Public key material from the server (KDF params + wrapped CEK); never a secret. */
	keyInfo = $state<SpicyKeyInfo | null>(null);
	keyLoading = $state(true);
	keyError = $state<string | null>(null);
	/** This device's 6-digit-code wrapping of the CEK (IndexedDB), or null when no code is set. */
	deviceCache = $state<SpicyDeviceCache | null>(null);
	/** True while the section is unlocked and the content key is held in memory. */
	unlocked = $state(false);
	/** True after a correct master-password entry when a device code still has to be chosen. */
	pendingCode = $state(false);
	/** Bumped on every unlock / lock so pages can drop decrypted state. */
	sessionId = $state(0);

	// ---- Chat key + manual lock ------------------------------------------------------------
	// Chat uses its own non-extractable key derived from the CEK (HKDF, one-way) stored locally,
	// so Chat auto-unlocks after setup/one migration unlock and stays unlocked across restarts.
	// Locking Chat is a manual flag (the lock button); unlocking it again needs the 6-digit code
	// or master password. A vault key rotation (keyId change) drops the stale Chat key and asks
	// for the code/master password again.
	/** Manual Chat lock flag (persisted in IndexedDB). */
	chatLocked = $state(false);
	/** True when the Chat key is loaded and Chat is not manually locked. */
	chatReady = $state(false);
	chatKeyLoading = $state(true);

	private cek: Uint8Array | null = null;
	private cekKey: CryptoKey | null = null;
	private chatKeyObj: CryptoKey | null = null;
	private chatNotifyKeyObj: CryptoKey | null = null;
	private chatStateLoaded = false;
	private metaLoaded = false;
	private metaPromise: Promise<void> | null = null;

	/** AES-GCM key for Spicy content while unlocked (null when locked). */
	get key(): CryptoKey | null {
		return this.unlocked ? this.cekKey : null;
	}

	/** AES-GCM key for Chat content while Chat is ready (null when locked or not set up). */
	get chatKey(): CryptoKey | null {
		return this.chatReady ? this.chatKeyObj : null;
	}

	/**
	 * AES-GCM key derived from the CEK for Chat push-notification preview lines. Available while
	 * Chat is ready; the raw key is also persisted in the small `annoy-me-notify` IndexedDB so the
	 * service worker can decrypt previews while the app is closed (it cannot read Spicy/Chat
	 * content with it).
	 */
	get chatNotifyKey(): CryptoKey | null {
		return this.chatReady ? this.chatNotifyKeyObj : null;
	}

	get hasKey(): boolean {
		return this.keyInfo !== null;
	}

	get hasDeviceCode(): boolean {
		return this.deviceCache !== null;
	}

	// -----------------------------------------------------------------------------------------
	// Loading public metadata
	// -----------------------------------------------------------------------------------------

	/**
	 * Load the vault's public key info (falls back to the last cached copy when offline) and this
	 * device's wrapped-key cache. `force` re-reads the server (Settings does this on mount).
	 */
	async loadMeta(force = false): Promise<void> {
		if (this.metaPromise) {
			await this.metaPromise;
			if (!force) return;
		}
		this.metaPromise = this.loadMetaInner(force);
		try {
			await this.metaPromise;
		} finally {
			this.metaPromise = null;
		}
	}

	private async loadMetaInner(force: boolean): Promise<void> {
		if (this.metaLoaded && !force) return;
		this.keyLoading = true;
		if (!this.chatStateLoaded) this.chatKeyLoading = true;
		let key: SpicyKeyInfo | null = null;
		let serverAnswered = false;
		try {
			const res = await api.get<SpicyKeyResponse>('/api/v1/spicy/key');
			key = res.key;
			serverAnswered = true;
			this.keyError = null;
			void kvSet(KEY_CACHE, key);
		} catch (err) {
			const cached = await kvGet<SpicyKeyInfo | null>(KEY_CACHE);
			if (cached !== undefined) {
				key = cached;
				this.keyError = null;
			} else {
				this.keyError = errorMessage(err, "Couldn't check Spicy setup.");
			}
		}
		this.keyInfo = key;
		this.metaLoaded = true;
		await this.loadDeviceCache(serverAnswered);
		await this.loadChatState();
		this.keyLoading = false;
	}

	/**
	 * Load the stored Chat key + manual lock flag. A stored key bound to an older vault keyId (key
	 * rotation / re-created E2E vault) is dropped so Chat asks for the code/master password again.
	 */
	private async loadChatState(): Promise<void> {
		const storedLocked = await kvGet<boolean>(CHAT_LOCK_FLAG);
		this.chatLocked = storedLocked === true;
		const stored = await kvGet<unknown>(CHAT_KEY_CACHE);
		let entry = isChatKeyCache(stored) ? stored : null;
		if (entry && this.keyInfo && entry.keyId !== this.keyInfo.keyId) entry = null;
		if (stored !== undefined && !entry) await kvDel(CHAT_KEY_CACHE);
		this.chatKeyObj = entry && !this.chatLocked ? entry.key : null;
		this.chatNotifyKeyObj = this.chatKeyObj ? await this.loadStoredNotifyKey() : null;
		this.chatReady = Boolean(entry) && !this.chatLocked;
		this.chatKeyLoading = false;
		this.chatStateLoaded = true;
	}

	private async loadStoredNotifyKey(): Promise<CryptoKey | null> {
		try {
			if (!isSpicyCryptoAvailable()) return null;
			const raw = await chatNotifyKeyGet();
			if (!raw) return null;
			return await crypto.subtle.importKey(
				'raw',
				base64ToBytes(raw) as unknown as BufferSource,
				'AES-GCM',
				false,
				['encrypt', 'decrypt']
			);
		} catch {
			return null;
		}
	}

	private async loadDeviceCache(serverAnswered: boolean): Promise<void> {
		const stored = await kvGet<unknown>(DEVICE_CACHE);
		let device = isDeviceCache(stored) ? stored : null;
		// A device cache belongs to one vault key. If the vault was reset/re-created (different
		// keyId) or the server confirmed there is no key at all, drop the stale cache.
		if (
			device &&
			((this.keyInfo && device.keyId !== this.keyInfo.keyId) || (serverAnswered && !this.keyInfo))
		) {
			device = null;
			await kvDel(DEVICE_CACHE);
		}
		this.deviceCache = device;
	}

	// -----------------------------------------------------------------------------------------
	// In-memory key handling
	// -----------------------------------------------------------------------------------------

	private requireCrypto(): void {
		if (!isSpicyCryptoAvailable()) {
			throw new SpicyUnlockError(
				'crypto_unavailable',
				'Encryption needs HTTPS (or localhost) in this browser.'
			);
		}
	}

	private clearMemoryKey(): void {
		if (this.cek) this.cek.fill(0);
		this.cek = null;
		this.cekKey = null;
	}

	/**
	 * Hold the Spicy CEK in memory and (re)derive + store the dedicated Chat key and notification
	 * subkey from it. Called on every Spicy unlock/setup: if Chat isn't manually locked this makes
	 * Chat ready too (first migration / new device / after key rotation).
	 */
	private async holdKey(cek: Uint8Array, key: CryptoKey, keyId?: string): Promise<void> {
		this.clearMemoryKey();
		this.cek = cek;
		this.cekKey = key;
		const vaultKeyId = keyId ?? this.keyInfo?.keyId ?? '';
		try {
			const chatKey = await deriveChatKey(cek);
			const derived = await deriveChatNotifyKey(cek);
			if (vaultKeyId) await kvSet(CHAT_KEY_CACHE, { keyId: vaultKeyId, key: chatKey });
			this.chatKeyObj = chatKey;
			this.chatNotifyKeyObj = derived.key;
			await chatNotifyKeySet(bytesToBase64(derived.raw));
			derived.raw.fill(0);
			this.chatKeyLoading = false;
			this.chatStateLoaded = true;
			this.chatReady = !this.chatLocked;
		} catch {
			// Without the derived Chat key, Chat stays gated; sends simply omit push previews.
		}
	}

	// -----------------------------------------------------------------------------------------
	// Master password (pair-level, in Settings)
	// -----------------------------------------------------------------------------------------

	/**
	 * First-time setup: derive a KEK from the new master password, create a random CEK, wrap it and
	 * upload only `{ kdf, iterations, salt, wrappedCek }`. The CEK is kept in memory (pending) so a
	 * 6-digit device code can be chosen right away without re-typing the password.
	 */
	async setupMasterPassword(password: string): Promise<void> {
		this.requireCrypto();
		if (this.keyInfo) {
			throw new SpicyUnlockError('not_configured', 'A master password is already set.');
		}
		if (!password) throw new SpicyUnlockError('invalid_input', 'Enter a master password.');
		try {
			const salt = randomBytes(SPICY_SALT_BYTES);
			const iterations = SPICY_MASTER_ITERATIONS;
			const kek = await deriveWrappingKey(password, salt, iterations);
			const cek = generateCek();
			const wrappedCek = await wrapCek(cek, kek);
			const res = await api.put<SpicyKeyResponse>('/api/v1/spicy/key', {
				kdf: SPICY_KDF,
				iterations,
				salt: bytesToBase64(salt),
				wrappedCek
			});
			if (!res.key) throw new Error('Missing key info');
			const key = await importCek(cek);
			this.keyInfo = res.key;
			this.keyError = null;
			this.metaLoaded = true;
			void kvSet(KEY_CACHE, res.key);
			await this.holdKey(cek, key, res.key.keyId);
			this.unlocked = false;
			this.pendingCode = true;
		} catch (err) {
			throw new SpicyUnlockError(
				'api_error',
				messageOf(err, "Couldn't set the master password.")
			);
		}
	}

	/**
	 * Verify the master password against the server's wrapped CEK. On success the CEK is held in
	 * memory as "pending" so the UI can ask for a new 6-digit code for this device (this is also
	 * the recovery path when the code was forgotten, and how a new device is set up).
	 */
	async verifyMasterPassword(password: string): Promise<void> {
		this.requireCrypto();
		const info = this.keyInfo;
		if (!info) throw new SpicyUnlockError('not_configured', 'No master password is set yet.');
		if (!password) throw new SpicyUnlockError('wrong_password', 'Enter the master password.');
		let cek: Uint8Array;
		try {
			const kek = await deriveWrappingKey(password, base64ToBytes(info.salt), info.iterations);
			cek = await unwrapCek(info.wrappedCek, kek);
		} catch {
			throw new SpicyUnlockError('wrong_password', 'Wrong master password.');
		}
		const key = await importCek(cek);
		await this.holdKey(cek, key);
		this.unlocked = false;
		this.pendingCode = true;
	}

	/**
	 * Change the pair's master password: verify the old one, unwrap the CEK, wrap the same CEK
	 * with the new KEK and replace the public key material. Device codes stay valid (same CEK);
	 * other devices only need the new password if their saved code is cleared.
	 */
	async changeMasterPassword(oldPassword: string, newPassword: string): Promise<void> {
		this.requireCrypto();
		const info = this.keyInfo;
		if (!info) throw new SpicyUnlockError('not_configured', 'No master password is set yet.');
		if (!newPassword) throw new SpicyUnlockError('invalid_input', 'Enter a new master password.');
		let cek: Uint8Array;
		try {
			const oldKek = await deriveWrappingKey(
				oldPassword,
				base64ToBytes(info.salt),
				info.iterations
			);
			cek = await unwrapCek(info.wrappedCek, oldKek);
		} catch {
			throw new SpicyUnlockError('wrong_password', 'Current master password is incorrect.');
		}
		try {
			const salt = randomBytes(SPICY_SALT_BYTES);
			const iterations = SPICY_MASTER_ITERATIONS;
			const kek = await deriveWrappingKey(newPassword, salt, iterations);
			const wrappedCek = await wrapCek(cek, kek);
			const res = await api.put<SpicyKeyResponse>('/api/v1/spicy/key', {
				kdf: SPICY_KDF,
				iterations,
				salt: bytesToBase64(salt),
				wrappedCek
			});
			if (!res.key) throw new Error('Missing key info');
			this.keyInfo = res.key;
			this.keyError = null;
			this.metaLoaded = true;
			void kvSet(KEY_CACHE, res.key);
		} catch (err) {
			throw new SpicyUnlockError(
				'api_error',
				messageOf(err, "Couldn't change the master password.")
			);
		} finally {
			cek.fill(0);
		}
	}

	// -----------------------------------------------------------------------------------------
	// 6-digit device code
	// -----------------------------------------------------------------------------------------

	/**
	 * Wrap the in-memory CEK under a key derived from this device's 6-digit code and store it in
	 * IndexedDB. From Settings (`unlock: false`) the in-memory key is dropped right after so the
	 * section still asks for the code when opened; from the Spicy gate it unlocks immediately.
	 */
	async setDeviceCode(code: string, opts: { unlock?: boolean } = {}): Promise<void> {
		this.requireCrypto();
		if (!CODE_RE.test(code)) {
			throw new SpicyUnlockError('invalid_code', 'The code must be exactly 6 digits.');
		}
		const info = this.keyInfo;
		if (!info) throw new SpicyUnlockError('not_configured', 'No master password is set yet.');
		if (!this.cek) throw new SpicyUnlockError('not_configured', 'Enter the master password first.');
		try {
			const salt = randomBytes(SPICY_SALT_BYTES);
			const wrapKey = await deriveWrappingKey(code, salt, SPICY_CODE_ITERATIONS);
			const wrappedCek = await wrapCek(this.cek, wrapKey);
			const cache: SpicyDeviceCache = {
				keyId: info.keyId,
				salt: bytesToBase64(salt),
				iterations: SPICY_CODE_ITERATIONS,
				wrappedCek
			};
			await kvSet(DEVICE_CACHE, cache);
			this.deviceCache = cache;
			this.pendingCode = false;
			if (opts.unlock === false) {
				this.clearMemoryKey();
				this.unlocked = false;
			} else {
				this.unlocked = true;
				this.sessionId += 1;
			}
		} catch (err) {
			throw new SpicyUnlockError(
				'invalid_code',
				messageOf(err, "Couldn't set the code on this device.")
			);
		}
	}

	/** Unlock the section locally with this device's 6-digit code (no server round-trip). */
	async unlockWithCode(code: string): Promise<void> {
		this.requireCrypto();
		if (!CODE_RE.test(code)) {
			throw new SpicyUnlockError('invalid_code', 'Enter all 6 digits.');
		}
		const cache = this.deviceCache;
		if (!cache) {
			throw new SpicyUnlockError('no_device_key', 'No code is set on this device yet.');
		}
		if (this.keyInfo && cache.keyId !== this.keyInfo.keyId) {
			this.deviceCache = null;
			await kvDel(DEVICE_CACHE);
			throw new SpicyUnlockError(
				'no_device_key',
				'This device is out of date — use the master password.'
			);
		}
		let cek: Uint8Array;
		try {
			const wrapKey = await deriveWrappingKey(code, base64ToBytes(cache.salt), cache.iterations);
			cek = await unwrapCek(cache.wrappedCek, wrapKey);
		} catch {
			throw new SpicyUnlockError('wrong_code', 'Wrong code — try again.');
		}
		const key = await importCek(cek);
		await this.holdKey(cek, key);
		this.pendingCode = false;
		this.unlocked = true;
		this.sessionId += 1;
	}

	/** Change this device's 6-digit code (requires the section to be unlocked + the current code). */
	async changeCode(oldCode: string, newCode: string): Promise<void> {
		this.requireCrypto();
		if (!this.unlocked || !this.cek || !this.cekKey) {
			throw new SpicyUnlockError('not_configured', 'Unlock Spicy first.');
		}
		if (!CODE_RE.test(newCode)) {
			throw new SpicyUnlockError('invalid_code', 'The new code must be exactly 6 digits.');
		}
		const cache = this.deviceCache;
		const info = this.keyInfo;
		if (!cache || !info) {
			throw new SpicyUnlockError('no_device_key', 'No code is set on this device yet.');
		}
		try {
			const oldKey = await deriveWrappingKey(oldCode, base64ToBytes(cache.salt), cache.iterations);
			const oldCek = await unwrapCek(cache.wrappedCek, oldKey);
			const same = oldCek.length === this.cek.length && oldCek.every((byte, i) => byte === this.cek![i]);
			if (!same) throw new Error('mismatch');
		} catch {
			throw new SpicyUnlockError('wrong_code', 'Current code is incorrect.');
		}
		const salt = randomBytes(SPICY_SALT_BYTES);
		const wrapKey = await deriveWrappingKey(newCode, salt, SPICY_CODE_ITERATIONS);
		const wrappedCek = await wrapCek(this.cek, wrapKey);
		const next: SpicyDeviceCache = {
			keyId: info.keyId,
			salt: bytesToBase64(salt),
			iterations: SPICY_CODE_ITERATIONS,
			wrappedCek
		};
		await kvSet(DEVICE_CACHE, next);
		this.deviceCache = next;
	}

	// -----------------------------------------------------------------------------------------
	// Locking / forgetting / reset
	// -----------------------------------------------------------------------------------------

	/** Manually lock Chat (persisted flag). Drops the in-memory Chat keys; unlocking needs the code. */
	async lockChat(): Promise<void> {
		this.chatLocked = true;
		this.chatReady = false;
		this.chatKeyObj = null;
		this.chatNotifyKeyObj = null;
		await kvSet(CHAT_LOCK_FLAG, true);
	}

	private async storeChatKeyFromCek(cek: Uint8Array, keyId: string): Promise<void> {
		const chatKey = await deriveChatKey(cek);
		const derived = await deriveChatNotifyKey(cek);
		await kvSet(CHAT_KEY_CACHE, { keyId, key: chatKey });
		this.chatKeyObj = chatKey;
		this.chatNotifyKeyObj = derived.key;
		await chatNotifyKeySet(bytesToBase64(derived.raw));
		derived.raw.fill(0);
		this.chatKeyLoading = false;
		this.chatStateLoaded = true;
		this.chatLocked = false;
		await kvSet(CHAT_LOCK_FLAG, false);
		this.chatReady = true;
	}

	/** Unlock manually locked Chat with this device's 6-digit code (does not unlock Spicy). */
	async unlockChatWithCode(code: string): Promise<void> {
		this.requireCrypto();
		if (!CODE_RE.test(code)) {
			throw new SpicyUnlockError('invalid_code', 'Enter all 6 digits.');
		}
		const cache = this.deviceCache;
		if (!cache) {
			throw new SpicyUnlockError('no_device_key', 'No code is set on this device yet.');
		}
		if (this.keyInfo && cache.keyId !== this.keyInfo.keyId) {
			this.deviceCache = null;
			await kvDel(DEVICE_CACHE);
			throw new SpicyUnlockError(
				'no_device_key',
				'This device is out of date — use the master password.'
			);
		}
		let cek: Uint8Array;
		try {
			const wrapKey = await deriveWrappingKey(code, base64ToBytes(cache.salt), cache.iterations);
			cek = await unwrapCek(cache.wrappedCek, wrapKey);
		} catch {
			throw new SpicyUnlockError('wrong_code', 'Wrong code — try again.');
		}
		try {
			await this.storeChatKeyFromCek(cek, this.keyInfo?.keyId ?? cache.keyId);
		} finally {
			cek.fill(0);
		}
	}

	/** Unlock Chat with the master password (forgot code, new device, key rotation). */
	async unlockChatWithMasterPassword(password: string): Promise<void> {
		this.requireCrypto();
		const info = this.keyInfo;
		if (!info) throw new SpicyUnlockError('not_configured', 'No master password is set yet.');
		if (!password) throw new SpicyUnlockError('wrong_password', 'Enter the master password.');
		let cek: Uint8Array;
		try {
			const kek = await deriveWrappingKey(password, base64ToBytes(info.salt), info.iterations);
			cek = await unwrapCek(info.wrappedCek, kek);
		} catch {
			throw new SpicyUnlockError('wrong_password', 'Wrong master password.');
		}
		try {
			await this.storeChatKeyFromCek(cek, info.keyId);
		} finally {
			cek.fill(0);
		}
	}

	/** Drop Spicy's content key from memory and require the code again (Chat is unaffected). */
	lock(): void {
		const wasUnlocked = this.unlocked;
		this.clearMemoryKey();
		this.unlocked = false;
		this.pendingCode = false;
		if (wasUnlocked) this.sessionId += 1;
	}

	/** Forget this device's code + wrapped keys (local only). Next time needs the master password. */
	async forgetDevice(): Promise<void> {
		await Promise.all([
			kvDel(DEVICE_CACHE),
			kvDel(CHAT_KEY_CACHE),
			kvDel(CHAT_LOCK_FLAG),
			chatNotifyKeyDel()
		]);
		this.deviceCache = null;
		this.chatKeyObj = null;
		this.chatNotifyKeyObj = null;
		this.chatLocked = false;
		this.chatReady = false;
		this.lock();
	}

	/** Erase everything in Spicy on the server (pictures, notes, key material) and locally. */
	async resetAll(): Promise<void> {
		await api.del('/api/v1/spicy');
		this.keyInfo = null;
		this.keyError = null;
		this.deviceCache = null;
		this.keyLoading = false;
		this.metaLoaded = true;
		await Promise.all([kvDel(KEY_CACHE), kvDel(DEVICE_CACHE), chatNotifyKeyDel()]);
		this.lock();
	}

	/** Clear all in-memory state after sign-out / session expiry (IndexedDB is wiped separately). */
	resetState(): void {
		void chatNotifyKeyDel();
		this.clearMemoryKey();
		this.unlocked = false;
		this.pendingCode = false;
		this.keyInfo = null;
		this.keyError = null;
		this.deviceCache = null;
		this.keyLoading = false;
		this.metaLoaded = false;
		this.metaPromise = null;
		this.chatKeyObj = null;
		this.chatNotifyKeyObj = null;
		this.chatLocked = false;
		this.chatReady = false;
		this.chatKeyLoading = true;
		this.chatStateLoaded = false;
	}
}

export const spicy = new SpicyState();

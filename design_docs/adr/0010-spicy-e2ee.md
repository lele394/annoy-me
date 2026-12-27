# ADR-0010 — Spicy: an end-to-end encrypted section for photos and shared notes

**Status:** accepted — 2026-12-27 (first shipped in v0.2.0; amended 2026-12-27 for v0.2.1: keypad lock screen, away grace period instead of instant lock, password-manager-proof inputs; amended 2026-12-27 for v0.2.2: per-person flame likes + like filters on Spicy pictures, metadata only)
**Relates to:** [03 §3.17–3.19](../03-data-model.md), [04 §4.38–4.45](../04-api-specification.md), [05 §2.9](../05-pwa-client.md), [08 §6](../08-security-privacy.md)

## Context

The pair wanted a dedicated **Spicy** tab for more private (NSFW) pictures plus shared notes, with stronger guarantees than the rest of the app:

- access to the section is **locked behind a 6-digit code** tapped on a round 4×3 keypad (no input, no Enter; auto-submits on the 6th digit). It is asked again when you open the app or reload, when you tap Lock, or (since v0.2.1) after an away grace period — default 3 min, per-user 0–60 in Settings; 0 = asked again as soon as you leave `/spicy` or switch away from the app;
- a **master password** is set in Settings so the app can be installed on several devices and the same password derives the keys on each device; the master password has no practical length limit (a few words or a sentence);
- **the server must only ever hold ciphertext** — no plaintext files, captions, note text, passwords, codes or decryption keys;
- everything is **encrypted on the device before upload and decrypted on the fly on the device**;
- **no notifications/pings** for this section.

Everything else in the app stores plaintext on the self-hosted server (by design; see [08 §1](../08-security-privacy.md)). Spicy therefore needs its own storage, API, crypto and UI path rather than reusing `/api/v1/media` (which sniffs, resizes and re-encodes images) or `/api/v1/messages` (which creates push jobs and stores captions as plaintext).

## Decision

### 1. Key hierarchy (envelope encryption)

```
master password ──PBKDF2-HMAC-SHA-256(salt, 600 000)──▶ KEK (AES-GCM 256, device-only)
KEK ──AES-GCM-wraps──▶ CEK (random 256-bit content key)
CEK ──AES-GCM, fresh 12-byte IV per message──▶ full image, thumbnail, metadata JSON, notes
```

- **Master password:** NFKC-normalised UTF-8, unlimited length. Never leaves the device. The server stores only the random 16-byte salt, the KDF parameters (`PBKDF2-SHA-256`, iterations) and the **wrapped CEK** (`base64(IV || ciphertext)`), plus a `keyId`, `setBy` and timestamps.
- **Changing the master password** unwraps the same CEK with the old KEK and re-wraps it with a new KEK/salt. Photos and notes are not re-encrypted; `keyId`/`createdAt` stay the same and `updatedAt` changes. Existing device caches keep working (same CEK).
- **Per-device 6-digit code:** after the master password has been verified on a device, the CEK is wrapped under a key derived from the 6-digit code with a **device-local salt** (`PBKDF2-SHA-256`, 250 000 iterations) and stored in IndexedDB (`annoy-me / kv / spicyDevice` → `{ keyId, salt, iterations, wrappedCek }`). The code itself is never stored or sent anywhere. Unlocking with the code is local (no server round-trip) and fails cleanly when the code is wrong.
- **Stale cache protection:** the device cache records the vault `keyId`. A reset + new master password creates a new `keyId`, so old device caches are discarded instead of silently wrapping a dead key.
- A forgotten code is replaced by entering the master password again (which unwraps the CEK from the server's wrapped key) and choosing a new code; "Forget this device" simply deletes the local cache.

### 2. Content encryption

- **Primitive:** Web Crypto AES-256-GCM only; ciphertext format `[12-byte random IV][ciphertext + 16-byte tag]`. No custom constructions, no server-side crypto.
- **Pictures:** the device decodes the chosen image, re-encodes two plain canvas JPEGs (full ≤ 2000 px q0.86, thumb ≤ 480 px q0.80, flattened onto white — which also strips EXIF/GPS/filenames), then encrypts both plus a metadata JSON (`{ v, caption, width, height }`) with the CEK. Three ciphertext blobs (`full`, `thumb`, `meta`) are uploaded as multipart fields; nothing is sent in the clear.
- **Notes:** shared notes are UTF-8 text encrypted on the device with a fresh IV and sent as a base64 ciphertext body; edits re-encrypt with a fresh IV. Either person can create, edit or delete any shared note.
- **Display:** thumbnails, metadata and the full picture are downloaded as ciphertext from `/api/v1/spicy/items/{id}/{thumb|meta|full}`, decrypted in memory and shown through `blob:` object URLs that are revoked on lock/unmount. Nothing decrypted is written to IndexedDB, Cache Storage or disk.
- **No notifications:** creating Spicy items/notes touches no `messages`, `push_jobs` or service-worker push path.

### 3. Server storage & API (ciphertext only)

- **Migration `0012_spicy.sql` (+ `0014_spicy_likes.sql`, v0.2.2):** `spicy_key` (single row: `keyId`, `kdf`, `iterations`, `salt`, `wrapped_cek`, `set_by`, timestamps), `spicy_items` (`id`, `added_by`, timestamps, `full_bytes`, `thumb_bytes`, `meta_bytes`, plus `owner_favorited_at` / `partner_favorited_at` per-person like timestamps from 0014), `spicy_notes` (`id`, `added_by`, `body` base64 ciphertext, timestamps).
- **Files:** `DATA_DIR/spicy/<id>-{full,thumb,meta}.bin` — written atomically, byte-for-byte as uploaded, **never** sniffed, decoded, resized or logged. Deleting an item removes all three files; reset removes the directory.
- **Endpoints** (any signed-in member; both people share the vault):
  - `GET /spicy/key` → `{ key: SpicyKeyInfo | null }`; `PUT /spicy/key` `{ kdf?, iterations, salt, wrappedCek }` → `{ key }`;
  - `GET /spicy/items?limit&before[&likedBy=me|other|both]` → `{ items, hasMore, nextCursor }` (keyset paged, newest first; metadata only, each item with both people's `likes` + the caller's `favorite`; `likedBy` filters by flames, legacy `favorite=1` = `me`);
  - `POST /spicy/items` multipart `full`, `thumb`, `meta` → `{ item }`; `PATCH /spicy/items/{id}/favorite { favorite }` → `{ item }` (per-person flame like, same rules as History/trip likes); `DELETE /spicy/items/{id}`;
  - `GET /spicy/items/{id}/{part}` → `application/octet-stream`, `Content-Disposition: attachment`, `Cache-Control: private, no-store`, `nosniff`;
  - `GET/POST /spicy/notes`, `PATCH/DELETE /spicy/notes/{id}`; `DELETE /spicy` erases everything (items, notes, key, files).
- **Validation is size/shape only:** base64 sanity and byte bounds (full ≤ 8 MiB, thumb ≤ 1 MiB, meta ≤ 16 KiB, note ciphertext ≤ 128 KiB); KDF iterations 100 000–2 000 000; wrapped key 44–256 bytes. The server cannot (and does not try to) verify passwords or read content.
- **Backups/reset:** `npm run backup` copies `DATA_DIR/spicy` as ciphertext and counts `spicyFiles` + the Spicy tables; install reset moves the whole data directory, so Spicy ciphertext moves with it.

### 4. Lock model & UX

- **Bottom navigation** becomes Home · History · **Spicy** · Settings. `/spicy` has two sub-tabs: **Timeline** (day-grouped grid of decrypted thumbnails, uploader dot, **flame like badges + "Liked by you" / "Liked by <name>" filters** (v0.2.2 — per-person likes like History, flame icons instead of hearts; both pressed = liked by both; server-filtered `likedBy=me|other|both` with paged Load older; detail sheet with full picture, caption, both-people likes row + Like button, Save image, Delete, "Load older") and **Notes** (decrypted shared note cards with add/edit/delete).
- **Settings → Spicy card:** set the master password (new + confirm, no length limit), change it (current + new + confirm; verifies the old one locally), see who set it and when; choose a 6-digit code for this device right after setup (optional — otherwise the Spicy tab asks for it) or "Forget this device"; "Reset Spicy…" erases everything after a confirm dialog.
- **Gate (`SpicyGate.svelte`):** if no vault exists → "Spicy isn't set up yet" + link to Settings; if no local code cache → "Set up Spicy on this device" (master password) → choose code → unlock; if a local code exists → the **minimal lock screen**: no page header, intro, card, footer or title — just six dots and a **4×3 round-button keypad** (`1 2 3 / 4 5 6 / 7 8 9 / C 0 Del`, `SpicyKeypad.svelte`) plus a tiny "Forgot code?" text link. There is **no input and no Enter**: the 6th digit immediately calls `unlockWithCode` (5 wrong tries → 30 s cool-down; "Forgot code?" → master password → choose a new code). The choose-code flow is a two-step keypad (new → confirm, auto-submit, mismatch restarts); desktop keyboards work too (digits/Backspace/Escape). Unlocking needs no network when the device cache exists.
- **No password fields (v0.2.1):** 6-digit codes are only entered on the keypad (no `<input>` → no system keyboard, nothing for password managers to detect). The master password uses `SecretInput`: a `type="text"` input masked with CSS `-webkit-text-security: disc` (Chromium/Safari) plus `autocomplete="off"` and `data-1p-ignore` / `data-lpignore` / `data-bwignore` / `data-form-type="other"`, falling back to `type="password"` only where CSS masking is unsupported. Google Password Manager / iCloud Keychain / 1Password / LastPass / Bitwarden therefore see no password form to offer to save or fill.
- **Auto-lock (amended v0.2.1 — grace period instead of instant lock):** closing or reloading the app (`pagehide`), browser refresh, sign-out, and the explicit **Lock** button lock immediately. Leaving `/spicy` or hiding the app (camera picker, app switcher, lock screen) **starts an away timer** instead: `spicyLockMinutes` (per-user setting, 0–60, default **3 minutes**; 0 = lock at once) from the moment you leave or hide. Returning to `/spicy` (route or foreground) before the timer ends cancels it and keeps the section unlocked; otherwise `spicy.lock()` zeroes the CEK and the lock screen is shown. The elapsed time is also checked on return because timers can be throttled while hidden; changing the setting re-times a running timer. Decrypted object URLs still live only in the mounted Timeline/Notes components, so navigating away unmounts them and revokes every URL immediately — only the raw CEK stays in memory during the grace period. A pending key (after setting the master password, before choosing a code) is kept only in Settings and on the way to Spicy. This is what makes the camera in Add photos usable again (the system camera backgrounds the app briefly). Browser refresh on `/spicy` always lands locked.
- **Unconfigured vs offline:** public key info is cached in IndexedDB (`spicyKeyInfo`) so an offline device with a saved code still reaches the code screen and can unlock locally; timeline/notes then show a load error until back online.

### 5. What the server (and a database/backup thief) can still see

- That a Spicy vault exists, the KDF parameters and wrapped CEK (cracking the master password is an offline PBKDF2 attack against the passphrase).
- Item ids, uploader role, upload/update timestamps, ciphertext byte sizes, **per-person likes (which role flamed which item and when — stored in plaintext columns so the server can filter `likedBy=me|other|both`, like History/trip likes; the like is metadata only and never touches ciphertext)**, the number of items and notes; note ids/timestamps; access times/IPs in logs (no content, no query strings).
- Traffic timing/sizes to/from Cloudflare and the network.
- It cannot see: master password, 6-digit codes, KEK, plaintext CEK, image pixels, thumbnails, captions, original dimensions, note text, filenames or location.

### 6. Limitations (accepted, documented for the user)

- **Losing the master password loses the content** — there is no recovery. Changing the master password requires the old one.
- **The 6-digit code is a local lock + local key wrap**, not a second server-side secret. It is protected by PBKDF2 (250 000 iterations) in IndexedDB, and the UI rate-limits guesses, but a determined attacker with the unlocked device's storage can brute-force the 1 000 000-code space offline. The real secrecy rests on the master password and device security. The away grace period (default 3 min, configurable down to 0) means the unlocked key stays in a backgrounded tab/app for up to that long while you are still on `/spicy` or away from it — reduce it to 0 if a stricter lock is preferred.
- **Changing the master password** does not revoke devices that already cached the CEK under their code, and it does not change the CEK — anyone who kept an old wrapped CEK *and* knew the old password can still decrypt ciphertext they copied earlier. True re-keying is "Reset Spicy" (erases data) or a future re-encrypt feature.
- **XSS / compromised origin** could read the key while the section is unlocked; the app's strict CSP, Svelte escaping and no-`{@html}` rule are the mitigation.
- **Web Crypto requires a secure context:** Spicy refuses to unlock/set up over plain `http://` (non-localhost) and says "Spicy needs HTTPS".
- No forward secrecy, no per-item keys beyond the shared CEK, no metadata hiding beyond what is listed above.

## Consequences

- A new isolated, well-tested crypto module (`src/lib/shared/spicy-crypto.ts`) and server service (`src/lib/server/services/spicy.ts`) with unit + service tests (`tests/spicy-crypto.test.ts`, `tests/spicy.test.ts`), plus live browser verification (setup, multi-device recovery, adaptive lock on leaving/hiding, code change, master-password change, forget, reset, ciphertext-only checks on disk/API/DB/backup).
- More client code and one more bottom-nav tab; Settings gains a substantial "Spicy" card; docs 03/04/05/08/09/10/12/13 and README updated.
- The rest of the app (messages, media, trips, history, telemetry) is unchanged and still stores plaintext; Spicy content must never be mixed into those tables or endpoints.

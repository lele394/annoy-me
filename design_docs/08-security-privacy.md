# 08 — Security & Privacy

Two people, one small server, sensitive content: location history, personal pictures, private notes. The security model is deliberately simple and boring: strong random credentials delivered once, HttpOnly cookies, strict server-side role checks, private media, TLS everywhere, tight headers, and as little third-party exposure as possible.

---

## 1. Goals and non-goals

**Goals**
- Only the owner and the holder of a valid partner invite can read or write anything.
- The partner sees only what the owner's sharing settings allow.
- Messages, media and telemetry are never publicly reachable by URL guessing.
- A lost phone can be cut off in one action; invite links are single-use and short-lived.
- Secrets (session tokens, invite codes, VAPID private key, ntfy keys) are protected at rest and never logged or shipped to the client.
- No third-party trackers, ads, analytics, remote fonts or CDNs.

**Non-goals (stated honestly)**
- **Except for Spicy (v0.2.0, [ADR-0010](./adr/0010-spicy-e2ee.md)), there is no end-to-end encryption of stored content:** the server (his machine) can read messages, media, trips and location. For **Spicy** the server only ever holds ciphertext, a wrapped content key and minimal metadata (ids, uploader, timestamps, sizes) — it never sees the master password, the 6-digit code, the KEK/CEK, plaintext pictures, captions or note text. TLS protects transit; access control protects the API; disk/backups are his responsibility (a Spicy backup is still ciphertext).
- No protection against a compromised server, a malicious host admin (that's him), or a compromised phone with an unlocked screen — an unlocked Spicy section holds the content key in memory until it locks: immediately when you close/reload the app or tap Lock, or after the per-user away grace period (default **3 min**, setting `spicyLockMinutes` 0–60; leaving `/spicy` or switching apps/camera starts it, returning to Spicy in time keeps it unlocked; decrypted `blob:` URLs are always revoked when the page unmounts).
- No password accounts, 2FA, or account recovery beyond issuing a new invite.
- No defence against sophisticated traffic analysis by Cloudflare or the push services.

---

## 2. Assets

| Asset | Sensitivity | Where it lives |
|---|---|---|
| Location samples & current position | Very high | SQLite, API responses, backups |
| Pictures & drawings | High | `DATA_DIR/uploads`, backups |
| **Spicy pictures, thumbnails, captions, shared notes** | **Very high (NSFW)** | **Ciphertext only:** `DATA_DIR/spicy/*.bin`, `spicy_items`, `spicy_notes` (base64 ciphertext), backups. Plaintext exists only in the browser tab while unlocked (memory / `blob:` URLs) |
| **Spicy master password** | **Very high** | **Never stored or sent anywhere.** Only derived keys live on the devices; the server stores the salt, KDF parameters and the wrapped CEK (`spicy_key`) |
| **Spicy 6-digit unlock codes** | High (local gate) | **Device only:** wraps the CEK in IndexedDB (`annoy-me / kv / spicyDevice`); never sent to the server |
| Message text | High | SQLite, push payloads (encrypted in transit), notification bodies on his phone |
| Session tokens | High | Cookie (`__Host-session`) + SHA-256 in `sessions` |
| Invite codes | High while valid | Shared link → SHA-256 in `invites` |
| VAPID private key, ntfy token, envelope keys | High | `.env` on server only |
| Heart-rate samples, battery, presence | Medium | SQLite / device row |
| Device metadata (name, UA, push endpoint) | Low–medium | SQLite |

---

## 3. Threat model (pragmatic)

| # | Adversary / scenario | Capability | Mitigation | Residual risk |
|---|---|---|---|---|
| T1 | Random internet user | Scans ports, guesses URLs/IDs, replays requests | Cloudflare in front, no open app ports on home setup, everything authenticated except `/health` + redeem + public static/help, unguessable media IDs, rate limits, 404 for unauthorized resources | Zero-knowledge of content; can cause load (rate-limited, Cloudflare) |
| T2 | Someone who got the invite link (forwarded chat, shoulder-surf, old message) | Can redeem before expiry | 256-bit code, single-use, default 24 h TTL, hashed at rest, redeem rate-limited; owner sees used invites and can revoke the device; expired/used → clear error | If redeemed before he notices, revoke the device (sessions + subscriptions gone) |
| T3 | Lost/stolen phone with unlocked app | Full access to that session | Revoke device in Settings (or `DELETE /devices/{id}`) → sessions & subscriptions dead immediately; short sliding sessions; logout clears local caches + unsubscribes push | Data already viewed/cached on device; lock-screen notification previews (user can switch preview off / OS lock settings) |
| T4 | Malicious website in her/his browser trying CSRF | Cross-site form/fetch to API with cookies | `SameSite=Lax` cookie + JSON-only content type + `Origin`/`Sec-Fetch-Site` checks on all mutations; no CORS | — |
| T5 | XSS via user content | Inject script through message body, caption, display name, device name | Svelte escapes by default; no `{@html}` of user input; strict CSP without `unsafe-inline` scripts; uploads re-encoded to a normalised JPEG master and served as WebP thumbnails/derivatives with `nosniff` + `Content-Disposition: inline` (no SVG/HTML); `?variant=original` returns the stored JPEG | — |
| T6 | Malicious image upload | Exploit image decoder, polyglot, decompression bomb | Magic-byte allowlist (JPEG/PNG/WebP only), `sharp` with `limitInputPixels` (25 MP), re-encode to JPEG (destroys active payloads; EXIF is kept with Orientation/dims normalised), size limits; duplicate check by canonical EXIF-free JPEG hash only reveals which of the two pair members uploaded a picture they both already have | Decoder 0-day inside `sharp`/libvips (keep dependency updated) |
| T7 | Cloudflare / network observer | Sees traffic metadata | TLS end-to-end to Cloudflare, Full (strict) to origin or Tunnel; no secrets in URLs (cookie + JSON body only); HSTS | Cloudflare sees request/response sizes, timing, IPs (accepted; it is the chosen proxy) |
| T8 | Push service (Google/Apple/Mozilla) | Sees subscription endpoint, timing, ciphertext | Web Push payloads are encrypted `aes128gcm` and only the browser can decrypt; hint bodies still show on his lock screen by design | Metadata (timing, size) visible to push service |
| T9 | OpenFreeMap tile/glyph host (`tiles.openfreemap.org`) | Sees IP + vector tiles/glyphs viewed | Only `/map` and the History Map tab request tiles; low volume; style + attribution bundled/shown; self-hosted tiles later | Approximate viewed location leaks to the tile host |
| T10 | ntfy server (when enabled) / network reading ntfy cache | Would see notification payloads | AES-256-GCM sealed envelope; Bearer token for publishing; TLS; generic title/tags | Topic + timing + message sizes visible |
| T11 | Stolen backup files | Full data | Backups stored outside webroot, restricted permissions, same retention thinking, optional encryption at rest (e.g., `age`/GPG) | Disk theft of server/backup host |
| T12 | Dependency supply chain | Malicious npm package | Small dependency set, lockfile committed, `npm ci`, `npm audit` in CI, no postinstall scripts where avoidable (`--ignore-scripts` evaluated at M0), pinned majors | Unknown package compromise |
| T13 | Curious partner trying to exceed her role | Calls owner-only endpoints or tries to enrol a new "partner"/owner identity | Server-side role guard on every endpoint; partner gets `403` only on owner-admin endpoints (heart-rate ingest; device links for the other account), manages only her own sharing/telemetry rows (`PATCH /settings/sharing`, `POST/DELETE /telemetry/locations`, `PATCH /me` act on the caller; the other person's row is never writable), sees the other person only through their sharing filter, and sees only her own devices/invites (owner devices → `404`). Messages, media, History, deleting messages and the status card are intentionally symmetric for the two-person pair. Pair lock: after a person joins, person invites are refused (`409 already_claimed`) and device links can't rename accounts | — |
| T14 | Attacker with shell/env access to the server | Everything | Out of scope (that is the owner). **Spicy is the exception:** the server/DB/backup thief finds only ciphertext (`spicy_items`, `spicy_notes`, `DATA_DIR/spicy/*.bin`), KDF parameters, the wrapped CEK and metadata (ids, uploader role, timestamps, sizes). Without the master password or a device cache there is nothing to read; guessing the master password is an offline PBKDF2-SHA-256 (600 000 iterations) attack | Metadata (when/how many/how large), traffic analysis; a weak master password can be guessed offline; old ciphertext + old password stays decryptable after a password change (same CEK) |
| T15 | Someone who finds the phone/browser data while Spicy is locked | Local storage (IndexedDB) + the app origin | The CEK is stored only wrapped by a key derived from the 6-digit code (PBKDF2, device salt); decrypted content lives only in memory while unlocked and is never cached by the service worker/IndexedDB; the 6-digit code is entered on a no-input round keypad (auto-submits on the 6th digit; no password-manager prompts), 5 wrong codes → 30 s cool-down; `pagehide`, refresh, sign-out and the Lock button drop the key immediately; leaving `/spicy` or hiding the app (camera/app switcher) starts the away grace timer (`spicyLockMinutes`, default 3 min, 0–60, 0 = immediate) and returning to Spicy in time keeps it unlocked, while the unmounted Timeline/Notes already revoked all decrypted `blob:` URLs | The grace period is a deliberate usability trade-off (so the camera picker doesn't lock you out): for up to `spicyLockMinutes` the raw CEK can remain in a backgrounded tab that is still on `/spicy`; set 0 for immediate lock. Master-password inputs use a masked text field (`SecretInput`) instead of `type="password"` so Google Password Manager / iCloud Keychain / 1Password / LastPass / Bitwarden don't offer to save the password | The 6-digit space (1 000 000) is brute-forceable offline with device access; the UI lockout is not a crypto guarantee — the master password/device security is the real boundary |
| T16 | Someone reading network traffic or the server logs | Requests/responses | Spicy bodies are AES-256-GCM ciphertext before upload; ciphertext parts are served as `application/octet-stream` + `attachment` + `no-store` + `nosniff`; the logger never records bodies, query strings, keys or codes | Sizes, timing and access metadata |

---

## 4. Identity & sessions

### 4.1 Invites — the pair is locked: two people, ever
- Code = 32 random bytes base64url (~43 chars, 256 bits). Stored as SHA-256 hex in `invites.code_hash`; raw code appears only in the URL shown once.
- Single-use within a `BEGIN IMMEDIATE` transaction (no race can redeem twice), TTL 1–168 h (default 24 h). Every invite is fixed **role + kind** (`invites.kind`, migration 0003): `person` or `device`.
- **`person` invites claim an account — once, ever.** Allowed only while `users.claimed_at IS NULL` for the target role; the first redemption sets `claimed_at = now` inside the transaction. Afterwards any attempt is refused (`409 already_claimed`) — including a second redemption of a hand-crafted person invite, any in-app `POST /invites` for that role, and the CLI with `--kind person`. There is no API path that clears `claimed_at`. Only **one live person invite per role** exists: creating a new one deletes older unused person invites for that role.
- **Who may invite whom in-app:** a signed-in caller can create a person invite only for the **other** role (while that person has never joined), never for their own role; and can create `device` links only for their **own** role. The owner (server admin) is the only one who can create device links for either account, via the CLI (`npm run invite`), which is also the recovery path if a person loses every signed-in device.
- **`device` links add one device to an existing account and can never rename or change settings:** `redeemInvite` ignores `displayName` for `kind = 'device'`; display names are changed only by the person themselves via `PATCH /me`, or set by the joining person on their one-time `person` invite. So the owner (or anyone holding a device link) can never re-create the partner or alter how she is shown.
- **Why this stops "A remakes B and changes settings":** once B has joined, A cannot mint a partner person invite, cannot mint a device link for the partner account (`403 forbidden`), and a partner device link (only mintable by B from a signed-in device or by the server CLI) doesn't touch display name or settings. Partner can likewise never create an owner person invite after A joined (`409`) or an owner device link at all (`403`).
- Preview: `GET /auth/invite?code=` returns only `{ kind, role, expiresAt }` (60/h/IP) so the join page can label a device link "Add this device." and hide the name field. No names, no codes, no account state.
- **First-run onboarding (fresh install):** when both accounts are unclaimed, `/join` offers "You're first. This is your account." (`POST /auth/first-account`, 5/h/IP). Inside one `BEGIN IMMEDIATE` transaction it re-checks that both `users.claimed_at` are `NULL`, claims `usr_owner` with the name the person typed, creates the device + never-expiring session, and mints the 24-hour `person` invite for `usr_partner` (returned once in the response). Only one first account can ever exist; once either account is claimed the endpoint is `409 already_claimed` (also when the partner account was claimed first via a CLI link). `GET /auth/state` returns only `{ firstAccountAvailable }`; `Me.partner.invite` exposes only the live person invite's row id + expiry (never the code or hash). No default passwords exist anywhere.
- **Reset install:** owner-only `POST /admin/reset { confirm: "RESET" }` (3/h) and the admin CLI `npm run reset` (interactive confirmation; `--yes` for scripts) close the DB, move `DATA_DIR` into `${BACKUP_DIR}/reset-<stamp>/data` (the backup is written before anything is removed, and the original data is moved back if bootstrapping the fresh install fails), then bootstrap a fresh install (migrations, two unclaimed placeholder accounts, default sharing rows). It invalidates every session and push subscription on the server, clears the caller's cookie, bumps nothing else, and leaves `.env` (VAPID keys, ORIGIN) untouched. Reset backups live under `BACKUP_DIR`, so keep that folder readable only by the server admin.
- Admin bootstrap / recovery: `npm run invite -- --role owner` prints a URL to the server console (`person` while the owner has never joined; `device` afterwards).
- Redemption is rate-limited (10/h/IP); preview 60/h/IP; invite creation 10/h/user (both roles); unknown codes get the same generic `400 invite_invalid`.

### 4.2 Sessions — they never expire
- Token = 32 random bytes base64url, sent only as cookie **`__Host-session`** `<token>; Path=/; HttpOnly; Secure; SameSite=Lax` in production (no `Domain`; `Max-Age` 34560000 = 400 days, the browser maximum). In development/test (`NODE_ENV !== 'production'`) the cookie is named **`session`** without `Secure`, because some browsers reject `Secure`/`__Host-` cookies over plain `http://localhost` ([13 DR-06](./13-design-review.md)). `NODE_ENV` defaults to production when unset.
- DB stores only SHA-256(token) as the session primary key. Lookup hashes the cookie and joins `sessions` → `devices` → `users`.
- **No expiry:** `sessions.expires_at` is `0` (never) for every session (new and migrated) and `resolveSession` only rejects revoked sessions (`revoked_at IS NOT NULL`). It is just the two of you on your own server; a login lives until you sign out, remove the device, or an admin revokes it. Maintenance deletes only sessions revoked more than 30 days ago.
- **Sliding cookie:** when a session has not been used for more than a day (`last_used_at` older than `sessionTouchMs`), the next request updates `last_used_at` and the hook **re-issues the cookie with a fresh 400-day `Max-Age`** — so an app opened at least once a year (or on every PWA launch) effectively never loses its login, and a stolen copy of the cookie does not stop being valid just because the real device is idle. Removing the device kills all its sessions immediately.
- Revocation: logout revokes the current session; `DELETE /devices/{id}` deletes the device and cascades its sessions, push subscriptions and queued jobs. Access is denied on the very next request. The owner can remove any device; the partner can remove only her own devices (the owner's devices → `404`).
- **Reset ends every session:** `POST /admin/reset` / `npm run reset` create a new database, so all existing session tokens stop resolving. Clients get `401` on the next call (`(app)` layout `am:unauthorized` → `session.expire()`), clear local data and return to `/join`, which shows the first-account setup on the fresh install.
- CSRF: `SameSite=Lax` + mutating requests require `Content-Type: application/json` (or multipart for `/media`) and same-origin `Origin`/`Sec-Fetch-Site`; failure → `403`. (The PWA's `apiFetch` sends `{}` with a JSON content type on every body-less mutation — including DELETE — so the guard never blocks the app's own deletes; see [13 DR-35](./13-design-review.md).)
- The cookie is never read by JS; the PWA never stores tokens in `localStorage`.

---

## 5. Authorization matrix

| Resource / action | Anonymous | Partner | Owner |
|---|---|---|---|
| `GET /health`, `/help`, static PWA assets, manifest, SW | ✅ | ✅ | ✅ |
| `POST /auth/redeem`, `GET /auth/invite?code=` | ✅ (with valid invite code) | — | — |
| `GET /auth/state` (public) | ✅ `{ firstAccountAvailable }` only | ✅ | ✅ |
| `POST /auth/first-account` | ✅ only while **both** accounts are unclaimed | — (`409 already_claimed`) | — (`409 already_claimed`) |
| `POST /admin/reset` (backup + fresh install) | ❌ | ❌ (`403 forbidden`) | ✅ (`confirm: "RESET"`, 3/h) |
| `GET /me`, `PATCH /me` (own display name, own `historyMapLimit` 1–100) | ❌ | own | own |
| `POST /auth/logout`, `POST /push/subscriptions`, `DELETE /push/subscriptions`, `POST /push/test` | ❌ | own subscriptions | own subscriptions |
| `POST /devices/self/heartbeat` | ❌ | own device | own device |
| `GET /invites` | ❌ | invites for the partner account (no codes) | all invites (no codes) |
| `POST /invites` | ❌ | person invite for the owner only while unclaimed (`409` after), else `device` link for the partner account only | person invite for the partner only while unclaimed (`409` after), else `device` link for the owner account only |
| `GET /devices` | ❌ | own devices only | all devices |
| `DELETE /devices/{id}` | ❌ | own devices only (others → `404`) | any device |
| `POST /messages` | ❌ | ✅ (`silent`, `notify`, `picture`, `drawing`; `location` only on `picture`) | ✅ (same kinds, any direction) |
| `GET /messages`, `GET /messages/{seq}` | ❌ | ✅ shared pair thread (all messages) + own unread count | ✅ shared pair thread + own unread count |
| `DELETE /messages/{seq}` | ❌ | ✅ any message (same delete control as the owner) | ✅ any message |
| `POST /messages/read` | ❌ | ✅ marks incoming (the other person's) messages up to `upTo` | ✅ marks incoming (the other person's) messages up to `upTo` |
| `GET /history/photos` | ❌ | ✅ both senders' pictures (with saved location) | ✅ both senders' pictures (with saved location) |
| `POST /media` | ❌ | ✅ | ✅ |
| `GET /media/{id}` | ❌ | ✅ any media of the pair (used by History) | ✅ any media of the pair |
| `GET /status` | ❌ | `{ self: own raw, other: owner filtered by owner's sharing }` + own unread count | `{ self: own raw, other: partner filtered by partner's sharing }` + own unread count |
| `PATCH /settings/sharing` | ❌ | ✅ own switches only | ✅ own switches only |
| `DELETE /telemetry/locations` | ❌ | ✅ own samples only (own epoch) | ✅ own samples only (own epoch) |
| `POST /telemetry/locations` | ❌ | ✅ own samples (own epoch / sharing) | ✅ own samples (own epoch / sharing) |
| `POST /telemetry/heart-rate` | ❌ | ❌ | ✅ (hidden UI, future COROS slot) |
| `POST /telemetry/request` (Request update!) | ❌ | ✅ — pushes "<name> has requested a location update" only to the owner's subscriptions (rate limit 5/min) | ✅ — same, only to the partner's subscriptions |
| `GET /telemetry/locations` | ❌ | 405 (removed with live-map tracks — only latest spots via `/status`) | 405 |

Authorization is enforced in `hooks.server.ts` (session) plus per-route guards (`requireOwner` for invites/devices/heart-rate admin endpoints, `requireAuth` + ownership checks for sharing/telemetry/messages) and the service layer (invite kind/pair-lock rules in `createInvite`/`redeemInvite`; telemetry functions always take the caller's `userId`/role and filter the `other` view by the subject's own sharing row) — never only by hiding UI. Unauthorized resources return `404` (not `403`) to avoid confirming existence of media/messages; cross-account actions that are deliberately refused (device link for the other account, second person invite) return `403`/`409` with a clear message. The experience is symmetric: both people share and see the same things under their own switches, and either can delete any message.

---

## 6. Cryptography

| Purpose | Primitive | Notes |
|---|---|---|
| Session / invite token generation | `crypto.randomBytes(32)` → base64url | ≥ 256 bits entropy |
| Token storage | SHA-256 hex | High-entropy tokens don't need a slow KDF |
| Transport | TLS 1.2+ (Cloudflare edge; Full strict or Tunnel to origin) | HSTS enabled at Cloudflare (`max-age=15552000; includeSubDomains`) |
| Web Push | VAPID (ES256) + `aes128gcm` payload encryption (RFC 8291/8188) via `web-push` | `VAPID_PRIVATE_KEY` only on server; `TTL`/`urgency` as in [06](./06-notifications-and-push.md) |
| ntfy envelope (future) | AES-256-GCM via WebCrypto | 96-bit random nonce per message, AAD `annoy:v1:<kid>`, keyring with `kid` rotation; spec in [06 §5.2](./06-notifications-and-push.md#52-sealed-envelope-aes-256-gcm) |
| Media integrity | SHA-256 of full variant | ETag + debugging |
| **Spicy content (pictures, thumbnails, metadata JSON, notes)** | **AES-256-GCM via WebCrypto**, 96-bit random IV per message, ciphertext = `IV ‖ ciphertext ‖ 16-byte tag` | Key = random 256-bit **CEK**; decrypted only on the device while the section is unlocked |
| **Spicy master password → KEK** | **PBKDF2-HMAC-SHA-256**, 16-byte random salt, **600 000 iterations**, salt/iterations stored on the server with the wrapped key; password NFKC-normalised, no length limit | KEK (AES-GCM 256) wraps the CEK (`base64(IV ‖ ciphertext)`); never sent to the server. Changing the password re-wraps the same CEK with a new salt |
| **Spicy 6-digit device code → local wrap key** | **PBKDF2-HMAC-SHA-256**, device-local 16-byte salt, **250 000 iterations** | Wraps the CEK in IndexedDB (`kv spicyDevice { keyId, salt, iterations, wrappedCek }`); the code never leaves the device; no server round-trip to unlock |
| IDs | `crypto.randomBytes` (≥ 128 bits for media/subscriptions) | Non-enumerable |

No custom cryptography beyond the constructions above; they use standard WebCrypto primitives and are unit-tested for tamper detection (wrong key, flipped ciphertext/IV bit, truncated data, wrong password/code, NFKC normalisation, long passwords).

**At rest:** SQLite file + uploads are plaintext on the server's disk, **except Spicy** — `spicy_key` holds only public KDF parameters + the wrapped CEK, `spicy_items` / `spicy_notes` hold ciphertext metadata (ids, roles, timestamps, sizes, per-person like timestamps) and base64 ciphertext, and `DATA_DIR/spicy/` holds opaque ciphertext `.bin` files. Full-disk encryption on the host is still recommended (FileVault/BitLocker/LUKS) — his operational choice; the app does not implement SQLCipher (native addon, key management complexity not justified for v1).

**Spicy key lifecycle (summary, details in [ADR-0010](./adr/0010-spicy-e2ee.md)):** first setup creates a random CEK, derives the KEK from the master password and uploads `{ kdf, iterations, salt, wrappedCek }`. Each device that knows the master password unwraps the CEK and stores it locally wrapped under its own 6-digit code. Unlock with the code happens locally; "Forgot the code" re-verifies via the master password and wraps the CEK under a new code. Reset (`DELETE /api/v1/spicy`) removes items, notes, key material and files and changes the vault `keyId`, invalidating stale device caches. Losing the master password makes the content unrecoverable; changing it does not rotate the CEK or revoke cached devices.

---

## 7. Web hardening

### 7.1 Response headers (production, set in `hooks.server.ts`)
```
Content-Security-Policy (production): default-src 'self'; script-src 'self' 'sha256-…(bootstrap hash)';
  style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:;
  connect-src 'self' https://tiles.openfreemap.org; font-src 'self' data:; worker-src 'self'; manifest-src 'self';
  object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: geolocation=(self), camera=(self), microphone=(), payment=(), usb=()
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
Strict-Transport-Security: max-age=15552000; includeSubDomains      (app sets it when NODE_ENV=production; Cloudflare adds/keeps it)
X-Frame-Options: DENY                                               (legacy; CSP covers)
```
- **CSP is generated by SvelteKit** through `csp: { mode: 'hash', directives: {…} }` in `vite.config.ts` for production builds only (dev has no CSP, so Vite HMR works). SvelteKit hashes its own inline bootstrap script (`script-src 'self' 'sha256-…'`); the rest of the directive lists are as above. `'unsafe-inline'` is allowed only for **styles** (MapLibre inline control positioning, Svelte transitions). No inline event handlers, no `eval`.
- **`font-src` must allow `data:`** because Vite inlines Fredoka's small unicode-range subsets as `data:font/woff2` — `font-src 'self'` alone broke the display font in production ([13 DR-12](./13-design-review.md)).
- **`Referrer-Policy` is `strict-origin-when-cross-origin`, not `same-origin`.** Cross-origin map requests (OpenFreeMap tiles/glyphs; earlier OSM raster tiles, which returned 403 without a Referer) receive only `https://<origin>`, never the path, so invite codes in `/join/<code>` are never exposed to third parties (the join page loads only same-origin resources). Same-origin requests keep the full referrer ([13 DR-09](./13-design-review.md)).
- No `upgrade-insecure-requests` in the CSP: HTTPS is enforced at Cloudflare (Always Use HTTPS + HSTS); leaving it out keeps local `http://localhost` production builds testable.
- `https://tiles.openfreemap.org` is the only external origin allowed (`connect-src`: TileJSON, vector tiles, glyphs; the reskinned style JSON is bundled, no sprite or third-party style is fetched). MapLibre's web worker is a same-origin build asset (`worker-src 'self'`, wired with `setWorkerUrl`), so no `blob:` worker or extra script origin is needed. If the tile host moves, update `connect-src` + `TILE_SOURCE_URL`/`GLYPHS_URL` in `scripts/build-map-style.mjs` + the source `url`s in the generated style JSON (`npm run map:style`).

### 7.2 Uploads & media
- Allowlist: JPEG, PNG, WebP by magic bytes (not by client MIME or filename); reject SVG/HTML/GIF/HEIC/PDF etc. (`415`).
- Size caps: request ≤ 12 MB, pixels ≤ 25 MP, stored JPEG master ≤ 2560 px + WebP derivative ≤ 1200 px + thumb 480 px. EXIF **is kept** in the stored JPEG and full WebP derivative (user request; GPS, dates, camera info; Orientation reset to 1 and dimensions updated); XMP/IPTC are not carried, thumbnails are metadata-free. The location switch OFF removes the GPS IFD from the EXIF before upload while keeping the other tags; auto-rotate is applied first.
- Stored outside the webroot under random `med_…` keys; served only through the authorized handler with `Content-Type: image/webp`, `Content-Disposition: inline`, `nosniff`, `Cache-Control: private, max-age=86400, immutable`.
- No user-controlled filenames are used on disk.

### 7.3 Outbound requests (SSRF surface)
- Only push endpoints stored in `push_subscriptions` (`https:` only, no redirects, 10 s timeout), the configured ntfy URL, and the two fixed flight-data bases (`FLIGHT_ROUTE_API_BASE` default `https://api.adsbdb.com/v0`, `FLIGHT_LIVE_API_BASE` default `https://api.adsb.lol/v2`; both configurable only by the server operator). Flight requests use fixed `/callsign/{normalized flight number/callsigns}` paths built from validated `[A-Z0-9]{2,8}` values, never a user-supplied URL, with a 12 s timeout and defensive JSON parsing. The optional `ADSB_LOL_API_KEY` is sent only as a server-side `x-api-key` header and is never exposed to clients. No URL previews, no link unfurling.

### 7.4 Logging & errors
- **Dependency-free JSON logger** (`src/lib/server/logger.ts`, ~30 lines): level filter + one JSON line per event. There are no request/response dump helpers and no body logging; call sites pass only explicit safe fields, so cookies, tokens, bodies, coordinates and push endpoints never reach a log line ([13 DR-18](./13-design-review.md)).
- Log: timestamp, level, event (`api`, `maintenance`, `push_job_failed`, …), method, path (no query string), status, duration ms, user role, sanitised error code/message.
- Client error responses never include stack traces or SQL; unexpected errors are logged server-side and returned as `{ error: { code: "internal_error", message: "Something went wrong" } }`.

### 7.5 Rate limiting & abuse
- In-memory token buckets per [04 §1.6](./04-api-specification.md#16-rate-limits-in-memory-token-buckets-per-session-or-per-ip); single process so memory buckets are sufficient. Cloudflare rate limiting / Bot Fight as optional outer layer. `429` includes `Retry-After`.

### 7.6 Dependencies
- Keep the dependency list short (SvelteKit, Svelte, Vite, Tailwind, Zod, web-push, sharp, maplibre-gl, idb, Fredoka font package, dev/test tools — no pino, no HTTP framework, no ORM, no PWA plugin, no CSS runtime). Commit `package-lock.json`; use `npm ci` in deploy; run `npm audit --omit=dev` and `npm audit signatures` where supported in CI; review Dependabot/Renovate PRs before deploying. `sharp` prebuilt binary verified on Windows + Node 26 in M0.

---

## 8. Secrets

| Secret | Where | How generated | Rotation |
|---|---|---|---|
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | `.env` (server) | `npm run setup` → `web-push generate-vapid-keys` | New keys → `npm run push:reset` → clients resubscribe on next launch (they detect `applicationServerKey` mismatch) → test |
| `NTFY_TOKEN` | `.env` (server) | ntfy user token | Revoke/create in ntfy, restart |
| `NTFY_ENVELOPE_KEYS` / active `kid` | `.env` + native client config | `npm run setup` / `openssl rand -base64 32` | Add new kid as active, keep old 14 days, remove |
| Invite codes | Shown once; hash in DB | `POST /invites` / CLI | Single-use + TTL; unused ones expire; owner can delete rows |
| Session tokens | Cookie + hash in DB | server on redeem | Logout / revoke device |
| `DATA_DIR`, backups | Host disk | — | Host disk encryption recommended |

`.env` is never committed (`.gitignore`), `.env.example` lists variable names with placeholders. Config is validated at boot (Zod); the app refuses to start in production with missing/short secrets.

---

## 9. Privacy

- **Data minimisation:** the list in [07 §1](./07-telemetry-map-heart-rate.md#1-data-inventory-per-person--identical-for-both) is everything collected. No analytics, no crash reporting SDK, no fingerprinting, no ads, no remote fonts, no third-party JS.
- **Third parties involved (unavoidable or optional):**
  - **Cloudflare** — reverse proxy; sees IPs, request metadata, TLS termination at edge.
  - **Browser push services (Apple/Google/Mozilla)** — deliver encrypted Web Push hints; see subscription endpoint, timing, payload size.
  - **OpenFreeMap tile servers (`tiles.openfreemap.org`)** — see IP, the vector tiles + glyphs requested (TileJSON, `.pbf`) and the origin-only Referer (`https://<origin>`) when a map is opened; the style JSON is bundled, and Home uses a doodle preview, so tiles are fetched only on `/map` and the History Map tab. A picture detail's "Map ↗" link is a normal user-initiated navigation to openstreetmap.org. OpenFreeMap is a free, keyless public tile host (no account, no cookies); MapLibre GL is bundled locally and the worker is a same-origin asset.
  - **ntfy (optional, self-hosted)** — his own server; sees ciphertext only.
- **Location-specific safeguards:** opt-in prompt from a tap, visible "Sharing" state on both sides, pause switch, delete-all action, 30-day retention, no location in logs/push/IndexedDB, and the API only ever exposes each person's **latest** spot (older samples are never returned; the live-map track endpoint was removed). "Request update!" sends only a fixed text notification ("<name> has requested a location update") with no coordinates; the requester is rate-limited to 5/min. The History map shows at most the newest `historyMapLimit` (default 30, per-user setting 1–100) located pictures.
- **Interaction retention:** the server keeps only the newest `MESSAGE_RETENTION_COUNT` text interactions (quiet notes + notifications; default **200**, set in `.env`, `0` = keep all); older text rows are deleted on insert and by hourly maintenance (`push_jobs` cascade). Pictures and drawings are saved forever and never count toward the limit — deleting them stays a manual, per-message action by either person. Text older than the retention window cannot be recovered from the app (backups may still hold it until they age out).
- **Picture location:** the composer's "Save location with this picture" switch (default ON) decides per picture whether a location is saved: the photo's own EXIF GPS when present, otherwise the device's current location at send time; OFF sends no location at all, and no location is guessed or derived server-side. A saved location lives on the message row (`messages.photo_*`), is returned to both people in the shared thread and History, and is never placed in a push payload. The stored file keeps the photo's own EXIF (GPS included) when the switch is ON; with the switch OFF the client removes the GPS IFD from the EXIF before uploading, so no coordinates travel in the file or the row. It is deleted with the message; "Delete location history" and the sharing switches only govern telemetry `location_samples`, not picture locations. Either person sees the location of pictures they send; the server never logs coordinates.
- **Notification preview privacy:** whoever sends controls per-message whether text appears on the other's lock screen (preview switch); the recipient controls OS-level notification visibility. Both people can now send and read every message, so previews apply symmetrically (push title = sender name, body = text/caption when preview is on, generic copy otherwise).
- **Spicy (E2E encrypted section):** pictures are re-encoded on the device (original EXIF/GPS/filenames are discarded before encryption), captions/dimensions live only inside the encrypted metadata blob, notes and their edits are encrypted with fresh IVs, and the server accepts only base64/size-validated ciphertext. The server never logs or returns plaintext, never generates thumbnails/derivatives from Spicy files and creates **no notifications, push jobs or messages** for Spicy. There is **no Spicy cache** in IndexedDB, Cache Storage or the service worker: the encrypted list is fetched on unlock and decrypted in memory; `blob:` URLs are revoked on lock/unmount; the content key is zeroed from memory on lock — immediately on `pagehide`/refresh, sign-out, the Lock button or when the away grace period (`spicyLockMinutes`, default 3 min, 0–60) runs out after leaving `/spicy` or hiding the app (camera, app switcher). No password inputs are used for the 6-digit code (round keypad, no soft keyboard) and the master password field is a CSS-masked text input (`SecretInput`) with password-manager ignore attributes, so browsers do not offer to save or autofill it. Public key info (`spicyKeyInfo`) and the code-wrapped key (`spicyDevice`) are the only Spicy values in IndexedDB; both are cleared on "Forget this device", "Reset Spicy", sign-out/reset (`clearLocalData`). Backups copy Spicy files as ciphertext (`spicyFiles` in the manifest). Metadata visible to the server: ids, uploader role, timestamps, ciphertext sizes, **per-person likes (which role flamed which opaque item id)**, note count, access timing — see [ADR-0010 §5](./adr/0010-spicy-e2ee.md). Likes are stored as two timestamp columns on `spicy_items` (`owner_favorited_at` / `partner_favorited_at`, migration 0014) and never touch ciphertext; the client filters with `likedBy=me|other|both`.
- **Shared/untrusted devices:** session is per device and revocable; logout clears IndexedDB caches, unsubscribes push and revokes the session; the PWA never caches API responses in the service worker.
- **Data export/delete:** either person can delete their own telemetry history (their samples and epoch only); either person can delete any message (deleting a picture removes its media and its History entry when unreferenced). **Data export is not built yet — deferred, to be done later.** For now an export is just a copy of the data directory (`DATA_DIR`: `app.db` + `uploads/`) or a `npm run backup` set; no `npm run export` script exists yet. Backups may retain deleted location data (samples and picture locations) until they age out (documented).
- **Invite-link hygiene:** every link is single-use, expires after 24 h by default (max 7 days), and is stored only as a SHA-256 hash. Person invites exist only until the person first joins and only one is live at a time; device links are mintable only by the account owner (or server CLI). Anyone who holds a device link before it is used can add a device to that account, so send links privately and remove unfamiliar devices in Settings → Devices. Session cookies never expire, so removing a device is the way to cut off a lost phone; logging out on a shared computer is still done from Settings → Sign out on this device.
- **Minors / legal:** personal two-person project; no public service, no terms or privacy policy pages required for v1.

---

## 10. Incident runbook (quick reference)

| Situation | Actions |
|---|---|
| Phone lost/stolen | Settings → Devices & notifications → **Remove device** (or `DELETE /api/v1/devices/{id}`); Optionally `POST /invites` only after the old device is removed; change ntfy token if applicable |
| Invite link leaked | Unused invites expire (24 h); delete the row or simply let it expire; if already redeemed, remove the device as above |
| Suspect session compromise | Remove the device (cascades sessions) |
| VAPID key compromise | Generate new VAPID keys in `.env` → restart → `npm run push:reset` → each client relaunches, detects key mismatch, resubscribes; verify test notifications |
| ntfy token leak | Revoke token in ntfy, create new, update `.env`, restart; rotate envelope keys if payload plaintext may have been exposed (not possible for hint-only v1) |
| Want to stop all location sharing now | Settings → Sharing → Location off (+ Delete location history) |
| Server disk compromised | Rotate VAPID keys, ntfy token, envelope keys; remove all devices, re-invite both; treat all messages/media/location as exposed |
| Push rejected with `unauthorized` | Check `VAPID_*` and `VAPID_SUBJECT` in `.env`, restart, send test from Settings |
| Want a clean start (fresh install, keep `.env`) | Owner: Settings → Data & backups → **Reset install…** (type RESET), or stop the server and run `npm run reset -- --yes`. Old DB + uploads land in `${BACKUP_DIR}/reset-<stamp>/`; every device is signed out and re-creates the first account on `/join` |
| Spicy master password lost | Not recoverable — the encrypted pictures/notes cannot be decrypted. Either person can Settings → Spicy → **Reset Spicy…** (erases items, notes, key material and files) and set a new master password; or reset the whole install |
| Spicy code forgotten (master password known) | On the Spicy lock screen tap the small **Forgot code?** link → "Use your master password" → enter the master password → choose a new 6-digit code on the keypad (re-wraps the same key on this device) |
| Spicy phone/device lost | Remove the device in Settings → Devices (kills its session); the device's cached Spicy key stays wrapped by its 6-digit code. To revoke access cryptographically, **Reset Spicy** (erases everything, new CEK) — changing the master password alone keeps the same CEK |
| Spicy master password or code leaked | Change the master password (Settings → Spicy) and/or the device code (key icon on the Spicy header), remove unknown devices; if the CEK itself may be exposed, **Reset Spicy** |

---

## 11. Pre-launch security checklist (signed off in M7)

- [ ] No endpoint returns data to anonymous callers except `/health`, `/help`, `/auth/state` (`{ firstAccountAvailable }` only), `/auth/invite` preview (`kind`/`role`/`expiresAt` only), redeem/first-account (with valid invite code / fresh install only), and static assets.
- [ ] Pair lock: after both users are claimed, `POST /invites` for the other role → `409 already_claimed`, `kind:'device'` for the other role → `403 forbidden`, `kind:'person'` for your own role → `400`, a hand-crafted person invite redemption → `409 already_claimed`, and device-link redemption never changes `display_name` — all covered by `tests/auth.test.ts`.
- [ ] First-run onboarding + reset: a second `POST /auth/first-account` → `409 already_claimed` (also when the partner joined first via CLI); the first account's invite is single-use/24 h; reset is owner-only (`403` for the partner), requires `confirm: "RESET"`, leaves a `reset-<stamp>/data` backup with the old DB + uploads, ends all sessions, and restores the first-account state — covered by `tests/auth.test.ts` and `tests/install.test.ts`.
- [ ] Partner cannot read or delete owner devices (`GET /devices` returns only her own; `DELETE` on an owner device → `404`), and cannot create owner invites/device links — covered by `tests/auth.test.ts`.
- [ ] Sessions never expire: a session with `expires_at` in the past still resolves; removing its device revokes it on the next request; `DELETE`/body-less mutations from the PWA carry `Content-Type: application/json` and pass the CSRF guard.
- [ ] Symmetric model: both people can read/update only their own sharing row, upload/delete only their own samples, delete any message, and receive `{ self (raw), other (filtered by the other's switches) }` from `/status` (latest spot only — `GET /telemetry/locations` is 405); pausing/mutating one person's sharing never changes the other's data or view; `PATCH /me` only touches the caller's `displayName`/`historyMapLimit`; `POST /telemetry/request` only pushes to the other person's subscriptions and is rate-limited (authorization matrix in §5; `tests/auth.test.ts`, `tests/messages.test.ts`, `tests/telemetry.test.ts`, `tests/push-hints.test.ts`).
- [ ] Cookies have `__Host-` prefix, `Secure`, `HttpOnly`, `SameSite=Lax`; no tokens in URLs or localStorage.
- [ ] CSP, HSTS, `nosniff`, frame-ancestors, Permissions-Policy present on production responses; CSP console clean.
- [ ] Uploading SVG/HTML/text/oversized file → rejected; EXIF GPS from a test JPEG is absent from the stored WebP (covered by `tests/media.test.ts`); picture location is persisted only in `messages.photo_*` when supplied on a `picture` (covered by `tests/messages.test.ts`).
- [ ] `GET /media/{id}` and `GET /history/photos` for an unknown id → `404`; unauthenticated → `401`; signed-in pair members → `200` (pair-wide by design, §5).
- [ ] Invite reuse → `410`; expired → `410`; brute-force codes rate-limited.
- [ ] Revoking a device kills its session on the next request and stops its push jobs.
- [ ] Logs from an end-to-end session contain no message text, coordinates, tokens or endpoints.
- [ ] `.env` not in git; `.env.example` has no real secrets; `.gitignore` covers `data/`, `.env`, backups.
- [ ] Paused sharing returns `null` for location, battery and heart rate to the partner (`GET /status`); covered by `tests/telemetry.test.ts`.
- [ ] Location uploads with a stale epoch or while paused are dropped whole (`tests/telemetry.test.ts`); deleting history increments the epoch.
- [ ] Production CSP has no console violations (Fredoka `data:` fonts load, hash of bootstrap script present); MapLibre loads its same-origin worker (`worker-src 'self'`), OpenFreeMap TileJSON/tiles/glyphs load over `connect-src https://tiles.openfreemap.org`, and the origin-only Referer policy is kept.
- [ ] Update prompt + invite popup: a new worker taking over an open page running an older build shows "A new version is ready" (Reload works, dismissed banner stays away until the next worker); a reload right after a deploy shows no banner; `Me.partner.invite` never contains the code (only id + expiry); replacing/expiring the link while user two hasn't joined pops once with `Create a new 24-hour link`.
- [ ] Data export: **not built yet (deferred)** — for now copy/zip `DATA_DIR` or use `npm run backup` (08 §9).
- [ ] **Spicy E2E:** `GET/PUT /spicy/key` returns only public KDF parameters + wrapped CEK; `GET /spicy/items` exposes no captions/plaintext; `GET /spicy/items/{id}/{part}` returns `application/octet-stream` + `attachment` + `no-store` + `nosniff`; `DATA_DIR/spicy` files are not images (no JPEG/PNG magic) and the DB/WAL contain no plaintext caption/note text; creating Spicy items/notes adds no rows to `messages` or `push_jobs` — covered by `tests/spicy.test.ts` / `tests/spicy-crypto.test.ts` and the live pass in [13 §4](./13-design-review.md). Reset removes every file, row and key; "Forget this device" clears the local wrapped key; the lock screen is a title-less, input-less round keypad that auto-submits on the 6th digit; closing/reloading the app or tapping Lock drops the key immediately, while leaving `/spicy`/hiding the app starts the `spicyLockMinutes` grace timer (default 3 min; 0 locks at once; expiry, quick return and the camera-like hidden→visible cycle live-checked); no `type="password"` inputs exist in the Spicy flows (live-checked in Chromium) and the master password field is CSS-masked text + password-manager ignore attributes. Spicy likes ("flames") are per-person like `messages`/`trip_images` (`PATCH /spicy/items/{id}/favorite`, `likedBy=me|other|both`): only the like timestamps are stored (`spicy_items.owner_favorited_at` / `partner_favorited_at`), never picture content, and liking never touches the ciphertext (`tests/spicy.test.ts`).
- [ ] Backup restore drill completed and verified.
- [ ] `npm audit --omit=dev` reviewed; lockfile committed.


---

## Addendum — folded security & privacy changes v0.2.3–v0.2.21

> Synced from change notes through `6ac8fc0`.

### New data flows and their privacy properties

- **Spicy ratings (v0.2.3):** plaintext server metadata only — `spicy_items.owner_rating` / `partner_rating` integers 0–5 stored in the rater's column; the server enforces that only the non-uploader can rate (403 for uploader). No content/caption/ciphertext exposure; ciphertext files untouched; likes unaffected.
- **Spicy videos (v0.2.9):** encrypted end-to-end on the device with chunked AES-256-GCM (`AMC1` header: magic + chunkSize + chunkCount; per-chunk fresh 12-byte IV + tag; AAD = `header || chunkIndex`). Server accepts only opaque full (≤61 MB), poster (≤1 MB) and metadata (≤16 KB) parts; same opaque storage/serving headers as Spicy photos (`application/octet-stream`, `attachment`, `private, no-store`, `nosniff`); no sniffing/sharp/logging; content-free Spicy push. Container metadata inside the original video stays inside the ciphertext (decrypting devices can read what the camera wrote). Whole ciphertext is downloaded/decrypted in memory (no range streaming for encrypted videos).
- **Voice messages (v0.2.4) & video Picture messages (v0.2.8):** these are **not** E2E-encrypted at rest — like photos/drawings, the server stores the original audio/video and serves it pair-only via authenticated `/api/v1/media/{id}` with Range support. Upload validation: audio sniffed WebM/MP4/Ogg ≤10 MiB, duration finite >0 ≤5 min, images/audio cross-kind rejected; video sniffed MP4/QuickTime/WebM ≤90 MB, location rejected for video/voice, voice excluded from location/map. Signed media URLs remain session-protected; existing CSP/referrer/nosniff headers apply. `Permissions-Policy` now allows `microphone=(self)` (needed for voice recording; cross-origin still blocked) alongside `camera=(self)`, `geolocation=(self)`.
- **Storage usage (v0.2.9):** `GET/POST /api/v1/storage/usage[/recompute]` are signed-in only and expose only aggregate sizes/buckets and timestamps (no filenames/paths). `recompute` rate-limited 30/h/user. Scan skips symlinks/special files; `storage_usage` is a singleton cache. Per-entry `storageBytes` exposes only stored original + thumb/poster sizes (Spicy full+thumb+meta) already visible to a pair member.
- **Spicy notifications (v0.2.7):** content-free doorbell push only (`Something spicy happened 🔥`, sender name, `/spicy`); no item ids, ciphertext, sizes or captions in `hint_json`. Per-user opt-out (`users.spicy_notifications` default 1, `PATCH /me`). No notification on edits/likes/ratings/deletes.

### Chat E2E model, relay and split key (v0.2.11–v0.2.21)

- **Local-first plaintext:** Chat history and decrypted media live only in the browser's IndexedDB (`chat_messages`, `chat_blobs`); they are never uploaded to the server as plaintext and are cleared by `clearLocalData()` on sign-out/session expiry/install reset. Server stores/relays only opaque AES-GCM envelopes (≤64 KiB) and blobs (≤61 MB) in `DATA_DIR/chat` + metadata rows (ids, sender, sender device, sizes, timestamps, receipts); never parses/sniffs/logs payloads; no plaintext, MIME types, text, reactions, receipts or notification previews on the server. Blob GET uses `application/octet-stream`, `Content-Disposition: attachment`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`; service worker never caches `/api/*`.
- **Relay lifetime:** envelopes/blobs deleted once every active device of both people has a receipt (sender device gets immediate receipt), or after 7-day TTL (hourly cleanup); orphan blobs after 24 h. Chat identities/ids are UUID-like; `ChatEnvelopeCreateSchema` validates ids, sizes, blob ownership/uniqueness, optional preview (base64 ≤1024 bytes); `parseChatPayload` strictly validates decrypted payloads (text ≤4000, media allowlists, reaction emoji allowlist, receipt target list 1–200, reply refs: id regex/no self-reply/sender role/preview ≤240 flattened/mediaKind; unknown fields dropped). Malformed/unsafe payloads rejected (return null).
- **Chat key derivation (v0.2.21):** dedicated Chat key = HKDF-SHA-256(CEK, info `annoy-me chat key v1`, 32 bytes) imported as **non-extractable** AES-GCM `CryptoKey`, stored in IndexedDB `chatKey { keyId, key }`. One-way domain separation: Chat key cannot decrypt Spicy content or recover the CEK/master key; Spicy ciphertext remains protected by the 6-digit-code-wrapped CEK device cache. Vault key rotation (keyId mismatch) drops stale Chat key and device code cache and requires the master password to derive a new Chat key. Chat notifications use a separate HKDF subkey (`annoy-me chat notification key v1`, raw stored in `annoy-me-notify` for the service worker) that can only decrypt notification preview lines.
- **Manual Chat lock flag (v0.2.21):** `chatLocked` persisted flag + in-memory Chat/notify key drop; unlocking via 6-digit code (validated against `spicyDevice`, unwraps CEK locally to re-derive Chat key) or master password (unwraps server-wrapped CEK; used for forgotten code/new device/key rotation); **does not unlock Spicy**. Spicy's 6-digit code, auto-lock grace timer (`spicyLockMinutes`), pagehide/visibility/Settings rules remain Spicy-only. ChatPanel sync/sends/receipts/reactions all require `spicy.chatKey` (null when locked); Chat presence heartbeat only while ready & visible.
- **Chat push previews (v0.2.12–v0.2.21):** preview lines encrypted on the sending device with the notify subkey (≤1024 bytes base64) and sent inside `hint_json` to the recipient's push subscriptions; service worker decrypts locally and merges up to 12 lines into the single `chat`-tag notification; dismissed notification starts fresh. Server presence (in-memory per-device, 8 s ping / 20 s TTL) suppresses/cancels Chat pushes while recipient has Chat open+visible; opt-out is Chat visibility/lock (no separate Chat notification toggle). Old pending envelopes encrypted with the pre-split raw CEK (≤7 day TTL) can't be decrypted with the derived Chat key and remain unacked until TTL; local history unaffected.
- **Reply snapshots:** encrypted `replyTo` ref (id, sender, clipped preview ≤240, mediaKind) embedded in message payload; parser rejects self-replies/malformed; arbitrary client text rendered only as escaped Svelte text (no HTML injection). "Answer in chat" quotes add optional `sent` (legacy `{seq, kind}` back-link for older clients) and `sentItem` (rich snapshot of the original message — body, media metadata + same-origin `/api/v1/media/<id>` URLs, location, likes — or trip `{id, title, kind, image}`). `parseReplyRef` strictly validates the snapshot: bounded strings/ids, role/boolean/finite-number checks, media URLs restricted to `/api/v1/media/<id>` (optional `?variant=thumb|original`), and reply id must equal the message `clientId` (or trip image id). Trip quotes omit `sent`, so older clients fall back to `preview` + `mediaKind`; new clients render the actual note/image/video/audio inline and open the item's card as a Sheet inside `/chat` (no plaintext stored server-side beyond the existing media files; media is fetched via the authenticated same-origin API).
- **Mini-game link cards (v0.3.16+):** challenge/vote/move Chat messages carry only an optional content-free `game` link (`action`, `gameType`, `gameTitle`, and for votes `targetGameType`/`targetTitle`; move notices add `moveKind`, `moveSummary` (public last-move description such as `B2` or `Fleet ready`) and `moveRole` (`owner`/`partner`, who actually moved); strict parser drops extra fields and rejects unknown ids/actions/oversized titles). No board arrays, fleets, shot maps, full move histories, game ids, state snapshots, hidden information or sender-side redaction is embedded in the shared E2E payload; tapping the card only navigates Home / `am:game-open`, and each device fetches `GET /games/current` with its own session so Battleship's `viewFor` redaction still hides the opponent's unsunk fleet and placement coordinates per viewer. The Home widget's send-to-chat reminder icon only re-queues those same public move fields into the E2E Chat payload — no extra server request, board snapshot or hidden data — and game notices send no Chat push preview, avoiding a second push carrying their fallback text.
- **Flight tracker (v0.3.19):** public ADS-B/route data only. The server sends only the normalized flight number / callsign candidates to adsbdb.com and adsb.lol — no user ids, names, chat data, locations or device IDs. **Manual entries with no flight number make no external API call at all**; manual origin/destination overrides come from a bundled OurAirports public-domain dataset (`src/lib/server/data/airports.json`, served only through the signed-in same-origin `GET /api/v1/flights/airports` search endpoint) and override queried routes. The browser never calls any provider directly (same-origin `/api/v1/flights*` only; CSP `connect-src` unchanged). Stored rows hold public flight metadata, the user-chosen departure time, `added_by` role (for the map colour), live aircraft telemetry and sampled positions; no personal data. At most 4 tracked (`scheduled`/`active`) flights; history stays until either person deletes it (positions cascade) or install reset. Upstream responses are parsed into strict bounded fields (no raw payload storage); flight API routes are per-user rate-limited (120/h for lookup/create/refresh/update/delete, 600/h for airport search) and the shared poller honors adsb.lol 429 `Retry-After`/backoff; the optional adsb.lol key stays in server env.
- **Abuse/rate limits:** `chat:blob` 300/h/user, `chat:envelope` 1200/h/user, `chat:ack` 1200/h/user, `chat:presence` 7200/h/user (8 s heartbeat ≈450/h/device + visibility transitions); `spicy:rating` 600/h/user, `storage:usage:recompute` 30/h/user; flight lookup/create/refresh/update/delete 120/h/user each; existing message/media/push limits unchanged.

### Web hardening & UI safety

- `Permissions-Policy: geolocation=(self), camera=(self), microphone=(self), payment=(), usb=()`; CSRF guard (same-origin JSON/multipart only) and strict origin/Host checks unchanged; CSP/nosniff/frame/referrer/COOP/CORP headers unchanged; no new external origins or dependencies.
- **Sheet Back guard:** `Sheet` pushes a same-URL history entry with `__annoySheetEntry` marker; Back closes topmost sheet instead of navigating; stale entries never pop across SvelteKit navigations; `waitForSheetHistory()` used before navigation after close. Deep link `/?m=<seq>` cleans URL via `replaceState` before opening the sheet.
- **Side-swipe navigation:** `SectionSwipe` ignores control/input/link/media/slider/dialog targets, `[data-chat-id]` (no conflict with swipe-to-reply), composer, dock, map, horizontal scrollers, screen edges (20 px), and while Chat keyboard is open; passive listeners only; navigation cooldown; no data mutation beyond `goto`.
- **Mobile keyboard/Chat composer:** visualViewport-driven CSS only; no new network calls; composer fixed within content column; `overscroll-behavior: none`; no exposure of keyboard contents.
- **Test coverage:** `tests/chat.test.ts` (blob/relay/receipt/TTL/envelope validation/payload + reply validation/notification previews + Chat identity/notification/presence push, deriveChatKey one-way separation, deriveChatNotifyKey), `tests/spicy.test.ts` (ratings 403/400, Spicy notifications + opt-out), `tests/media.test.ts`/`messages.test.ts` (voice/video validation, Range, likes), `tests/storage.test.ts`, `tests/sections.test.ts`, `tests/install.test.ts` (19 migrations) — **283 tests in 28 files** at v0.2.21.
- **Open device checks:** real iOS Safari/Android keyboard + visualViewport behaviour, Push APNs/FCM delivery/notification merging, Safari MediaRecorder/HEIC/.mov playback, large video encryption memory; `npm audit --omit=dev` / production CSP console check / backup restore drill remain in the checklist below.

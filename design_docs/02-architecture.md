# 02 — Architecture

## 1. System context

```mermaid
flowchart LR
    subgraph Her["Her iPhone (iOS 16.4+)"]
        PWA_H["Safari Home Screen PWA<br/>Home: Latest, status, composer, thread · History · Live map · push (installed)"]
    end

    subgraph Him["His phone (Android)"]
        PWA_O["Chrome installed PWA<br/>Home: Latest, composer, thread, live map card · History · telemetry sampler · sharing controls · push"]
        NTFY_APP["ntfy Android app (optional, future)<br/>Google-free alerts"]
    end

    CF["Cloudflare proxy<br/>DNS, TLS, WAF, rate limiting"]

    subgraph Server["Self-hosted Node.js server"]
        APP["SvelteKit on adapter-node<br/>UI + /api/v1 + service layer"]
        DB[("SQLite<br/>app.db (WAL)")]
        FILES[("uploads/<br/>WebP media")]
        JOBS["In-process workers<br/>push jobs, retention"]
    end

    PUSH["Browser push services<br/>(Apple APNs / Google FCM endpoints<br/>via Web Push, VAPID)"]
    OSM["OpenStreetMap tile server"]
    NTFY["Self-hosted ntfy (optional, future)<br/>push.example.com"]

    PWA_H -- "HTTPS: short GET/POST" --> CF
    PWA_O -- "HTTPS: short GET/POST" --> CF
    CF --> APP
    APP --> DB
    APP --> FILES
    APP --> JOBS
    APP -- "outbound HTTPS, aes128gcm + VAPID" --> PUSH
    PUSH -. "wakes service worker (partner → owner)" .-> PWA_O
    PUSH -. "wakes service worker (owner → partner, iOS 16.4+ Home Screen app)" .-> PWA_H
    APP -. "outbound HTTPS publish (optional)" .-> NTFY
    NTFY -. "persistent connection" .-> NTFY_APP
    NTFY_APP -. "tap opens PWA home" .-> PWA_O
    PWA_H -- "HTTPS tile images" --> OSM
```

**Key properties**

- **No inbound connection to either phone.** Both clients only open outbound HTTPS requests. No IP discovery, no dynamic DNS, no public ports on phones, no NAT traversal.
- **Short requests, plus one content-free SSE stream per tab.** Everything is request/response except the live doorbell (`GET /api/v1/events`, v0.3.11): a Server-Sent Events stream with a 10 s comment heartbeat that stays under Cloudflare's proxy idle timeout, reconnects automatically, and carries no stored message content (a bare `message`/`chat`/`spicy`/`game`/`flight` hint, plus Chat's ephemeral opaque typing ciphertext as a named `typing` event on the same connection; capped at 16 streams per user, oldest evicted on overflow). No WebSockets, no long polling; a dropped stream just falls back to the pollers. The only other persistent connection is optional and lives between the self-hosted ntfy server and the ntfy Android app (future).
- **Push is a doorbell.** The push services (Apple/Google, chosen by the browser) only ever carry an encrypted hint. Content is fetched from the Node server with the session cookie.
- **One origin.** `https://annoy.example.com` serves the PWA and `/api/v1`. Optional ntfy uses a separate hostname (`push.example.com`) so its timeouts/streaming settings never touch the app.

> `annoy.example.com` / `push.example.com` are placeholders; the real domains are configurable (`ORIGIN`, `NTFY_URL`).

## 2. Containers / components

| Component | Responsibility | Runs on |
|---|---|---|
| **PWA shell & UI** (Svelte 5 + SvelteKit routes, Tailwind) | Shared Home (shared countdown, thread + composer, status card + live-map preview with distance), History (picture timeline + map), **Spicy** (E2E encrypted timeline + shared notes behind a 6-digit code lock gate, with per-person flame likes + like filters), live map (with distance), settings (incl. Spicy master-password card), install help — identical for both people | Both browsers |
| **Service worker** (hand-written, SvelteKit `src/service-worker.ts`) | Precache app shell; offline fallback; `push` → show notification; `notificationclick` → deep link; `pushsubscriptionchange` → re-register | Browser |
| **Client data layer** (`src/lib/client`) | Fetch wrapper, push subscription helpers, IndexedDB (`idb`) for outbox + light caches, visibility-driven sync, geolocation sampler, heartbeat | Browser |
| **HTTP API** (`src/routes/api/v1/**/+server.ts`) | Auth, validation (Zod), role guards, status codes, cookies; delegates to services | Node |
| **Auth service** | Invite codes with kind (`person` once-ever claim / own-account `device` link), pair lock (`users.claimed_at`), never-expiring sessions, token hashing, device records | Node |
| **Message service** | Idempotent shared-thread insert (both senders, all kinds), per-user unread, high-water read receipts, picture location validation/storage, photo history paging, deletion by either person, enqueue push jobs for the recipient | Node |
| **Countdown service** (`services/countdown.ts`) | The pair's single shared "until we see each other again" countdown (migration `0011`): `getCountdown`, `setCountdown` (future target ≤ 10 years, label ≤ 60, keeps `created_at`, records `set_by`), `clearCountdown`; either person may set, edit or clear | Node |
| **Spicy service** (`services/spicy.ts`) | End-to-end encrypted section (migrations `0012` + `0014`): public key material (`spicy_key`: KDF params + base64 wrapped CEK, `keyId` kept across password changes), encrypted items (`spicy_items` + opaque `DATA_DIR/spicy/<id>-{full,thumb,meta}.bin` written byte-for-byte, keyset-paged list newest first, per-person flame likes `owner_favorited_at`/`partner_favorited_at` + `likedBy=me|other|both` filter, delete removes files), encrypted shared notes (`spicy_notes` base64 ciphertext, create/edit/delete by either person), reset-all (rows + key + directory). Size/base64 validation only — **never sniffs, decodes, resizes, logs or notifies**; no `messages`/`push_jobs` rows | Node |
| **Media service** | Validate magic bytes, normalise with `sharp` (JPEG master ≤ 2560 q85 **keeping EXIF**, Orientation/dims updated; metadata-free WebP thumb 480), duplicate check by canonical EXIF-free JPEG SHA-256 (409 `duplicate_media`), on-the-fly WebP derivative ≤ 1200 **keeping EXIF** with parameterised disk cache, private storage | Node |
| **Telemetry service** | **Symmetric:** per-person sharing rows, batch insert with dedupe/epoch per user (only the latest spot is exposed), retention purge, `getStatus(auth)` → `{ self, other, unreadCount }` (`other` always filtered by that person's switches); no track listing (removed) | Node |
| **Push providers** (`webpush` default; `ntfy` optional) | Turn a message into a hint and deliver it; record results | Node |
| **Job runner** | Poll `push_jobs`, send with retry/backoff, disable dead subscriptions; hourly retention | Node (in-process `setInterval`, no external queue) |
| **SQLite** (`node:sqlite`, WAL) | All relational state | Node (file in `DATA_DIR`) |
| **Media storage** | `DATA_DIR/uploads/YYYY/MM/<mediaId>-full.{jpg,webp,mp4,mov,webm}` + `-thumb.webp`; cached derivatives in `DATA_DIR/cache/media/` | Disk on server |
| **Scripts** | `setup`, `invite`, `backup`, `purge` | Node CLI |

## 3. Key flows

### 3.1 One person sends a regular notification → the other gets woken

The same flow runs in both directions (partner → owner or owner → partner); only the recipient's subscriptions get jobs.

```mermaid
sequenceDiagram
    autonumber
    participant H as Sender PWA (either role)
    participant S as Node server
    participant D as SQLite
    participant W as Push job worker
    participant PS as Push service (browser endpoint)
    participant O as Recipient PWA (the other role)

    H->>S: POST /api/v1/messages {clientId, kind:"notify", body, preview}
    S->>S: requireAuth, validate
    S->>D: INSERT message (idempotent on client_id)
    S->>D: INSERT push_jobs (one per recipient subscription) [if kind != silent]
    S-->>H: 201 {message}
    W->>D: claim due jobs
    W->>PS: HTTPS POST (VAPID + aes128gcm payload)
    PS-->>W: 201 Created (or 404/410 → disable subscription, or 429/5xx → retry)
    PS--)O: wake service worker
    O->>O: showNotification(title, body, tag:"msg-42", data:{url:"/?m=42"})
    Note over O: User taps notification
    O->>S: GET /api/v1/messages?after=<lastSeq> (cookie)
    S-->>O: shared thread incl. #42 + caller's unreadCount
    O->>S: POST /api/v1/messages/read {upTo: 42}
```

### 3.2 Silent message

`kind: silent` is stored and returned by `GET /messages`, **no push job is created**. The recipient's app sees it on the next sync trigger (cold start, tab becomes visible, 30 s visible-tab poll, `online` event, or any push tap). The unread badge updates for the recipient (and via `setAppBadge` when the page is alive).

### 3.3 Picture upload

```mermaid
sequenceDiagram
    autonumber
    participant H as Her PWA
    participant S as Node server
    participant M as Media service
    participant F as DATA_DIR/uploads
    participant D as SQLite

    H->>H: pick/capture image → read EXIF GPS with exifr (original file) → canvas downscale to ≤2560px JPEG → upload Blob
    H->>S: POST /api/v1/media (multipart, ≤12MB, cookie; JPEG carries the EXIF again)
    S->>M: sniff magic bytes, dimension limits
    H->>H: canvas downscale to JPEG → re-attach original EXIF (APP1 copy patched Orientation=1 + dims, or rebuilt GPS/date/camera for HEIC/PNG/WebP; GPS removed if toggle OFF)
    M->>M: sharp → rotate, resize ≤2560px, flatten white, keepExif(), JPEG q85 + metadata-free WebP thumb 480px
    M->>M: sha256(normalised JPEG with APP1 Exif stripped) → duplicate check (pair-wide)? → 409 duplicate_media {uploadedBy} (no files written)
    M->>F: write <id>-full.jpg, <id>-thumb.webp
    M->>D: INSERT media row (id, dims, bytes, sha256, storage keys)
    S-->>H: 201 {media:{id,width,height,mime:"image/jpeg",sizeBytes,thumbUrl,fullUrl,originalUrl}}
    opt location toggle ON
        H->>H: use EXIF GPS if present, else getCurrentPosition(); if neither → no location
    end
    H->>S: POST /api/v1/messages {clientId, kind:"picture", mediaId, body?, preview?, location?}
    S->>D: INSERT message (+ photo_lat/lon/accuracy/source), enqueue recipient push jobs (hint only)
    S-->>H: 201 {message}
    Note over H,S: Either person opens the message / History → GET /api/v1/media/<id>?variant=thumb|full|original (cookie; any signed-in pair member). Pictures: full = WebP ≤1200px built on the fly from the stored JPEG (3rd+ hit/day → cached on disk for 5 days, timer reset on every cache hit); original = stored JPEG. Videos: full/original stream with Range.
```

### 3.4 Foreground telemetry — symmetric (both people share with each other)

```mermaid
sequenceDiagram
    autonumber
    participant A as Person A's PWA (visible, sharing ON)
    participant S as Node server
    participant D as SQLite
    participant B as Person B's PWA (visible)

    loop every 60s while visible (each person)
        A->>S: POST /api/v1/devices/self/heartbeat {appState:"foreground", batteryPct, charging}
        S->>D: UPDATE devices SET last_seen_at, app_state, battery_pct, charging (caller's device)
        S-->>A: 200 {serverTime, sharing: caller's own sharing}
    end
    loop every 5 min while visible (and on enable / refocus if stale) — each person
        A->>A: getCurrentPosition → IndexedDB telemetry_outbox
        A->>S: POST /api/v1/telemetry/locations {epoch: A's epoch, samples:[...]}
        S->>D: INSERT OR IGNORE (device_id, client_id) with user_id = A
        S-->>A: 200 {accepted, duplicates}
        A->>A: delete acked samples from outbox
    end
    loop every 30s while Home / Live map / Settings is visible (each person)
        A->>S: GET /api/v1/status → { self: A raw, other: B filtered by B's sharing }  (latest spots only)
        S-->>A: status + unreadCount
    end
    Note over A,B: Request update! → A calls POST /telemetry/request → push "type: location_request" to B → B's app takes a fresh fix (if open/visible; on tap if closed) + heartbeat
```

### 3.5 Pairing (invite → session)

```mermaid
sequenceDiagram
    autonumber
    participant CLI as Owner terminal / owner PWA
    participant S as Node server
    participant D as SQLite
    participant P as Partner Safari

    CLI->>S: npm run invite -- --role partner  (person while unclaimed; device afterwards) — or the owner's Settings → Create partner invite
    S->>D: INSERT invites (code_hash, role, kind='person'|'device', expires_at); person only while users.claimed_at IS NULL
    S-->>CLI: one-time URL https://annoy.example.com/join/<code>
    CLI-->>P: share link privately
    P->>S: GET /api/v1/auth/invite?code=...  → { kind, role, expiresAt }  (join page copy)
    P->>S: POST /api/v1/auth/redeem {code, deviceName, platform:"ios", displayName?}
    S->>D: lookup hash, check unused + unexpired (single transaction)
    alt kind = 'person' (first join, once ever)
        S->>D: refuse if claimed; set users.claimed_at, optionally display_name
    else kind = 'device' (own-account device link)
        S->>D: never touch display_name (ignore displayName)
    end
    S->>D: mark invite used, INSERT device + session (token hash, expires_at = 0 → never expires)
    S-->>P: 200 {user, device, kind} + Set-Cookie: __Host-session=...; Max-Age=400 days
```

**First-run onboarding (fresh install, no CLI needed):** `/join` calls `GET /api/v1/auth/state` → `{ firstAccountAvailable: true }` while both `users.claimed_at` are `NULL`; `POST /api/v1/auth/first-account { displayName, deviceName, platform? }` runs in one `BEGIN IMMEDIATE` transaction: it re-checks both unclaimed rows, names + claims `usr_owner`, inserts the device + never-expiring session, and mints a 24-hour `person` invite for `usr_partner` (returned once as `invite.url`; older unused partner invites are deleted). The client keeps that URL in memory (`client/invites.svelte.ts`), lands on Home and shows the "Invite your person" card; user two joins with the normal `/join/<code>` flow. Once either account is claimed, `first-account` → `409 already_claimed`. **Reset:** `POST /api/v1/admin/reset` (owner) or `npm run reset -- --yes` (CLI) checkpoint + close the DB, move `DATA_DIR` to `${BACKUP_DIR}/reset-<stamp>/data`, write `manifest.json`, and bootstrap a fresh install (`ensureInstallRows`).

**Pair lock + sessions in one line:**

### 3.6 Spicy — end-to-end encrypted upload & unlock (v0.2.0)

```
Device (unlocked Spicy)                                   Server (ciphertext only)
  choose photo ─▶ prepareSpicyImage: decode once,          DATA_DIR/spicy/spi_…-{full,thumb,meta}.bin
                  canvas JPEG full ≤2000 + thumb ≤480        + spicy_items row (id, added_by, timestamps, sizes)
  caption/meta ─▶ JSON {v,caption,width,height}
  CEK (AES-256-GCM) ─▶ encrypt full / thumb / meta (fresh IV each)
        │ multipart POST /api/v1/spicy/items {full, thumb, meta}
        └─────────────────────────────────────────────────▶ store bytes untouched, return SpicyItem (no content)
  on view: GET /api/v1/spicy/items/{id}/{thumb|meta|full} ◀─ octet-stream, attachment, no-store, nosniff
  decrypt in memory (CEK) ─▶ blob: URL shown; revoked on lock

Key setup / new device / unlock (no plaintext leaves the device):
  master password ──PBKDF2-SHA-256(salt, 600k)──▶ KEK ──unwrap──▶ CEK (from spicy_key.wrapped_cek)
  device code ──PBKDF2-SHA-256(local salt, 250k)──▶ wrap CEK ──▶ IndexedDB kv spicyDevice
  unlock = code → local wrap key → unwrap CEK in memory (no network); lock = zero CEK, revoke blob URLs
  notes: text ──AES-GCM(CEK)──▶ base64(iv‖ct) ──▶ spicy_notes.body (edit = fresh IV)
  likes: PATCH /spicy/items/{id}/favorite ──▶ spicy_items.owner_favorited_at / partner_favorited_at (metadata only;
         the like is never encrypted and never touches ciphertext — like History/trip likes); GET /spicy/items?likedBy=me|other|both
```

All Spicy crypto runs in the browser (`shared/spicy-crypto.ts`); the server only stores the salt, KDF parameters, wrapped CEK and opaque ciphertext (plus plain metadata: ids, uploader role, timestamps, sizes and per-person like timestamps) ([ADR-0010](./adr/0010-spicy-e2ee.md), [08 §6](./08-security-privacy.md)). **No push jobs, messages or service-worker events are created for Spicy; the service worker skips all `/api/*` so ciphertext is never cached.** Locking: `pagehide`/refresh, sign-out and the Lock button drop the key immediately; leaving `/spicy` or hiding the app (camera picker/app switcher) starts the per-user away grace timer (`spicyLockMinutes`, default 3 min, 0–60, migration 0013) — returning to `/spicy` in time keeps it unlocked, otherwise the key is zeroed and the round-keypad lock screen returns. 6-digit codes are entered only on the round `SpicyKeypad` (auto-submit on the 6th digit; no input/keyboard); master-password fields use `SecretInput` (CSS-masked text, not `type="password"`) so password managers don't offer to save them.

## 4. Technology stack

Chosen in [ADR-0002](./adr/0002-node-sveltekit-sqlite-stack.md). Majors as of Dec 2026 are listed in the [README](./README.md#5-environment-notes-verified-on-the-planning-machine); pin exact versions in `package.json` at M0.

| Layer | Choice | Why |
|---|---|---|
| Runtime | **Node.js 26 LTS** (installed: v26.15.1), npm 11 | Already installed; built-in SQLite, WebCrypto, `fetch`, test runner |
| App framework | **SvelteKit 3.7** (`@sveltejs/adapter-node`), **Svelte 5.63**, **Vite 8.4**, **TypeScript 6.0** | One codebase + one Node process for pages and API; SPA shell (`ssr = false`) + `/api/v1` endpoints; small bundles |
| Styling | **Tailwind CSS 4** (`@tailwindcss/vite`) + CSS custom properties for the "Sticker & Ink" tokens ([12](./12-visual-design.md)) | Fast mobile-first UI, no runtime CSS-in-JS |
| Display font | **Fredoka Variable** via `@fontsource-variable/fredoka` (self-hosted, bundled) | Rounded cartoony headings without any third-party font request |
| Validation | **Zod 4** (shared between client forms and server handlers) | One schema source in `src/lib/shared/schemas.ts` |
| Database | **`node:sqlite`** (`DatabaseSync`) with WAL, foreign keys, numbered SQL migrations | Zero native build step (important on Windows/Node 26); sync API is fine for a 2-user app; `backup()` built in |
| Media | **`sharp`** 0.35 (JPEG normalise ≤ 2560 q85, WebP derivative ≤ 1200, thumb 480; EXIF kept via `keepExif()`, orientation/dims updated; thumb metadata-free) + **`piexifjs`** (client: rebuild EXIF for HEIC/PNG/WebP originals, strip GPS IFD when location is off) + `crypto.randomBytes` IDs; **`exifr`** 7.1 (client-side EXIF GPS read, dynamic `import('exifr')` in the Composer); `piexifjs` (dev-only, builds GPS JPEG fixtures in tests/verification) | Verified prebuilt binary on Windows; no extra ID dependency; EXIF is read before the canvas strips it |
| Push | **`web-push`** 4 (ESM named exports; VAPID, aes128gcm) | Battle-tested Web Push sender; only needed on server |
| ntfy envelope (future) | **WebCrypto AES-256-GCM** (`crypto.subtle`) | No dependency; same code path in Node and browsers |
| **Spicy E2E (v0.2.0)** | **WebCrypto only** (`crypto.subtle`): PBKDF2-HMAC-SHA-256 (600 000 iterations for the master password, 250 000 for a device's 6-digit code) → AES-GCM 256 wrapping key → wrapped random 256-bit CEK → AES-256-GCM for full image, thumbnail, metadata JSON and notes (fresh 96-bit IV per message, `[IV ‖ ciphertext ‖ tag]`); AES-KW not used | Zero new dependencies; the same pure module runs in the browser and in Node tests; requires a secure context (HTTPS/localhost); never runs on the server with real secrets |
| Map | **MapLibre GL JS 6.23** loaded via dynamic `import` of `#lib/client/map/mapkit.ts` only when a map mounts; **OpenFreeMap vector tiles** (`https://tiles.openfreemap.org/planet`, OpenMapTiles schema, no API key) + glyphs, with the app's own **"Sticker & Ink" style JSON** (`src/lib/client/map/style-light.json` / `style-dark.json`, 91 layers, generated by `scripts/build-map-style.mjs` / `npm run map:style` from OpenFreeMap Liberty and recoloured to the app tokens, no sprite/POI icons). Follows `prefers-color-scheme` via `setStyle`. CSP: `connect-src https://tiles.openfreemap.org`, `worker-src 'self'`; worker emitted as a same-origin asset and wired with `setWorkerUrl` ([ADR-0008](./adr/0008-vector-map-openfreemap.md)) |
| Media & videos | `services/media.ts`: image pipeline (sharp → **JPEG master** ≤ 2560 q85 **keeping EXIF** + metadata-free WebP thumb 480; **dedup** by normalised-JPEG SHA-256 pair-wide → `409 duplicate_media` with `uploadedBy`; **on-the-fly WebP derivative** ≤ `MEDIA_DERIVATIVE_MAX_EDGE` (default 1200) with **parameterised cache** in `DATA_DIR/cache/media` — cache after >`MEDIA_CACHE_HITS_PER_DAY` (default 2) hits on one UTC day, TTL `MEDIA_CACHE_TTL_DAYS` (default 5 days) sliding on every hit, hourly sweep; pure policy in `shared/media-cache.ts`) and trip-video pipeline (`sniffVideo`: MP4/MOV/WebM by magic bytes; `createVideoMediaFromUpload`: original video bytes ≤ 90 MB + client poster re-encoded to WebP ≤ 1280 px; no server transcode, no ffmpeg); `GET /media/{id}` serves images/thumbs as before and **streams videos with HTTP Range** (`206` / `416`, `Accept-Ranges: bytes`); `shared/media.ts` (`isVideoMime`, `mediaNoun`, `videoExtension`, `mediaCountLabel`, `parseByteRange`); `shared/video-meta.ts` (`parseMp4CreationTime` — MP4/QuickTime `moov/mvhd`); client `images.ts` (`isVideoFile`, `createVideoPoster` via canvas + `<video>`, `readTripVideoMeta`). Videos live **only in Trips** — `POST /messages` rejects video media |
| Trips | `trips` + `trip_images` tables (migration `0006`; `0007` adds per-photo `taken_at` from EXIF/file date, clears old device-fallback spots and adds `users.trip_photo_order`; `0008` favorites + include-trip flag; `0009` timeline window, accent colours, cache; `0010` per-person likes `owner_favorited_at` / `partner_favorited_at` on `messages` and `trip_images`, backfilling legacy shared hearts to both), service `services/trips.ts` (EXIF-only locations, capture dates, taken-ordered photos/cover, keyset-paged history media), pure helpers `src/lib/shared/trip-cluster.ts` (40 m radius, centroid pins) + `src/lib/shared/trip-order.ts` (day grouping + oldest/newest order + Unknown date) + `src/lib/shared/window.ts` (sliding window for the timeline and trip walls), `TripMap.svelte` on the same MapLibre + OpenFreeMap map. Personal trip → creator only owns it; duo trip → both people. Photos reuse the `media` pipeline and the shared client photo helpers (`client/images.ts`) | Keeps albums out of the message thread; grouping keeps the map readable when many photos were taken at one spot; no length limit for notes | See [03 §3.13–3.14](./03-data-model.md), [04 §4.30–4.36](./04-api-specification.md), [05 §2.7a](./05-pwa-client.md) |
| Client storage | **`idb`** wrapper over IndexedDB (`kv`, `telemetry_outbox`, `messages_cache`) | Telemetry outbox, cached session/sharing, last-sync cursor, 200-message read cache, public Spicy key info + code-wrapped CEK in `kv` (never Spicy content, plaintext CEK, passwords or codes) |
| Logging | **Built-in JSON logger** (`src/lib/server/logger.ts`) | ~30 lines, no dependency; callers only pass safe fields, so tokens/coordinates/bodies never reach logs |
| Testing | **Vitest 5** (service-level tests on a temp SQLite DB + installer/updater helper tests + trip clustering/ordering + video container/meta helpers + per-person likes/filters + phone-side EXIF extraction (GPS + date-time, JPEG and real iPhone HEIC fixtures checked) + version info + media cache/dedup + EXIF preservation/segment helpers + sliding window/day grouping/accents + distance formatting (metric m/km) + countdown calendar/breakdown/display units + shared countdown service + paint-bucket flood fill (incl. Night/ink no-leak) + drawing colour helpers + **Spicy E2E crypto** (PBKDF2/AES-GCM wrap + content round trips, tamper/wrong-key/wrong-code detection, NFKC + long passwords, schemas) + **Spicy service** (key material lifecycle & validation, ciphertext stored byte-for-byte, parts/read/delete, keyset paging, notes CRUD, no messages/push jobs, reset removes files/rows, stale-keyId setup, **per-person flame likes: caller-only toggle, re-like keeps timestamp, both viewers' `favorite`/`likes`, `likedBy=me|other|both` + legacy `favoritesOnly` + filtered cursor paging, ciphertext untouched**) + Spicy auto-lock setting (default 3, clamped 0–60, per-user, schema 0–60) + 14 migrations, **240 tests in 24 files**) — **Playwright planned for M6** (not installed yet) | See [09 §4](./09-roadmap.md) |
| Service worker | Hand-written `src/service-worker.ts`; `$app/manifest` (`immutable`, `assets`) for precache; registered **only in production builds** (`serviceWorker.register` false in dev) | Full control of push/cache; avoids a PWA plugin lagging SvelteKit 3 |
| Deploy | `adapter-node` build (`node build`) as a systemd unit or Docker container behind Cloudflare Tunnel or Nginx/Caddy | Single small process |
| Config | Env vars read in `src/lib/server/config.ts` (simple `.env` loader; existing env wins; media knobs `MEDIA_DERIVATIVE_MAX_EDGE` 1200, `MEDIA_CACHE_HITS_PER_DAY` 2, `MEDIA_CACHE_TTL_DAYS` 5); SvelteKit options in `vite.config.ts`; `#lib/*` subpath imports with explicit `.ts` for server/shared modules | SvelteKit 3 conventions (verified against installed 3.7.0) |

**Deliberately not used:** FastAPI/Python (superseded), separate Express/Fastify server, WebSockets (two SSE streams cover typing + live doorbells), Redis/queue service, Postgres, ORM (raw SQL + small repo modules are clearer at this size), `vite-plugin-pwa`/Workbox (optional; the hand-written worker is ~100 lines and we need custom push behaviour), CSS frameworks with runtime JS, icon fonts, Google Fonts, analytics.

## 5. Repository layout (planned)

```text
gem-annoy-me/
├─ design_docs/                     # this folder (00–13 + adr/)
├─ src/
│  ├─ app.html  app.css  app.d.ts  ambient.d.ts
│  ├─ hooks.server.ts               # session resolution → locals.auth, sliding cookie refresh, CSRF/origin check, headers, starts workers
│  ├─ service-worker.ts             # precache via $app/manifest, offline.html fallback, push, notificationclick, pushsubscriptionchange
│  ├─ lib/
│  │  ├─ shared/                    # isomorphic, no secrets
│  │  │  ├─ types.ts                # API DTO types (User, Message, PersonStatus, TrackWho, …)
│  │  │  ├─ constants.ts            # roles, limits, defaults
│  │  │  ├─ schemas.ts              # Zod request schemas (incl. SpicyKeyPutSchema, SpicyNoteBodySchema)
│  │  │  └─ spicy-crypto.ts         # WebCrypto E2E: PBKDF2 → KEK, wrap/unwrap CEK, AES-256-GCM encrypt/decrypt (IV‖ct‖tag), base64/blob helpers
│  │  ├─ server/                    # server-only modules (never imported by client code)
│  │  │  ├─ config.ts  logger.ts  ids.ts  http.ts  guards.ts  rate-limit.ts  jobs.ts
│  │  │  ├─ db/
│  │  │  │  ├─ index.ts             # DatabaseSync singleton, pragmas, migration runner, tx()
│  │  │  │  └─ migrations/0001_init.sql … 0008_favorites_timeline_trips.sql  0009_media_timeline_colors.sql  0010_per_person_likes.sql  0011_countdown.sql  0012_spicy.sql  0013_spicy_lock_timeout.sql  0014_spicy_likes.sql
│  │  │  └─ services/
│  │  │     ├─ auth.ts              # invites, sessions, devices, me (partner = the other user), display names
│  │  │     ├─ messages.ts          # shared-thread create/list/get/read/delete, photo location, photo history, push enqueue, interaction retention (pruneOldInteractions)
│  │  │     ├─ push.ts              # hint builder (/?m=<seq>), subscriptions, recipient fan-out, job worker, Web Push, test, reset
│  │  │     ├─ media.ts             # sniff, sharp → JPEG master + WebP thumb, dedup, WebP derivative + cache, atomic files, orphan/cache cleanup
│  │  │     ├─ telemetry.ts         # sharing, epoch, heartbeat, batches, latest-spot status (per-caller unread), HR, retention
│  │  │     └─ spicy.ts             # E2E: public key material (salt/iterations/wrappedCek), encrypted items + DATA_DIR/spicy files, per-person flame likes + likedBy filter, encrypted notes, reset (no sniffing/notifications)
│  │  ├─ client/                    # browser-only
│  │  │  ├─ api.ts  idb.ts  format.ts  poller.ts  push.ts  install.svelte.ts  uuid.ts
│  │  │  ├─ session.svelte.ts  telemetry.svelte.ts  toast.svelte.ts  unread.svelte.ts
│  │  │  ├─ spicy.svelte.ts          # Spicy E2E store: public key info, device code wrap (kv spicyDevice), CEK in memory only, unlock/lock/setup/change/forget/reset
│  │  │  ├─ spicy-images.ts          # device-side re-encode for Spicy: decode once → canvas JPEG full ≤2000 + thumb ≤480 (EXIF/GPS stripped)
│  │  │  ├─ map/                     # mapkit.ts (MapLibre helpers, pins, 15 %-padded fit) + style-light.json / style-dark.json (generated)
│  │  ├─ components/                # Icon, Pip, BottomNav (4 tabs), Sheet, Switch, KindTile, MessageListItem, MessageDetail,
│  │  │                             # StatusCard, CountdownCard, Composer, DrawingCanvas, MapView, PhotoMap, PushNotice, PushControls, ToastHost,
│  │  │                             # SpicyGate, SpicyKeypad (round 4×3 keypad), SecretInput (CSS-masked master-password field), SpicyTimeline, SpicyNotes, SpicySettingsCard
│  ├─ routes/
│  │  ├─ +layout.svelte  +layout.ts (ssr = false)  +error.svelte
│  │  ├─ (app)/                     # authenticated shell (boot, auth gate, shared nav dock, offline banner)
│  │  │  ├─ +layout.svelte
│  │  │  ├─ +page.svelte            # Home for both roles: shared countdown, Latest (3 newest), composer, shared thread, PushNotice, status card + live-map preview with distance (?m=<seq>)
│  │  │  ├─ history/+page.svelte    # History: Locket-style month/tile timeline + PhotoMap & photo rail + detail sheet
│  │  │  ├─ inbox/+page.svelte      # legacy redirect → /?m=<seq> (or /)
│  │  │  ├─ sent/+page.svelte       # legacy redirect → /
│  │  │  ├─ map/+page.svelte        # "Live map" page (no tab; Home back link): themed vector map, latest spots only, distance card (m/km), Request update! + Share now
│  │  │  ├─ spicy/+page.svelte      # Spicy (E2E encrypted): minimal keypad lock screen when locked → Timeline + Notes (decrypted on the fly), lock + change-code buttons; away grace timer (spicyLockMinutes) in the (app) layout
│  │  │  ├─ trips/[id]/+page.svelte # Trip page: notes, grouped-pin map (TripMap), photo & video wall grouped by taken day, add photos/videos (multi-select; photos: EXIF GPS + date; videos: original bytes + browser poster + mvhd/file date), edit sheet
│  │  │  └─ settings/+page.svelte   # sharing, devices & PushControls, invite your person / device links, history, profile, data & backups (+ owner reset sheet), sign out
│  │  ├─ join/+page.svelte  join/[code]/+page.svelte   # /join: first-account setup on a fresh install, else paste an invite link; /join/[code] previews link kind (person vs device)
│  │  ├─ help/+page.svelte
│  │  └─ api/v1/                    # health, auth/redeem, auth/invite (preview), auth/logout, me, invites, devices, devices/[id],
│  │                                # devices/self/heartbeat, push/subscriptions, push/test, messages,
│  │                                # messages/read, messages/[seq], history/photos, media, media/[id], status,
│  │                                # settings/sharing, telemetry/locations, telemetry/request, telemetry/heart-rate,
│  │                                # auth/state, auth/first-account, admin/reset, trips, trips/[id], trips/[id]/images, trips/[id]/images/[imageId],
│  │                                # countdown, spicy (DELETE all), spicy/key, spicy/items, spicy/items/[id], spicy/items/[id]/[part], spicy/items/[id]/favorite, spicy/notes, spicy/notes/[id]
├─ static/  manifest.webmanifest  offline.html  robots.txt  icons/ (192, 512, maskable, apple-touch, badge-72, favicon.svg)
├─ install.sh  update.sh             # wrappers: scripts/ensure-node.sh (Node >= 26 / nvm) → scripts/install.mjs | scripts/update.mjs
├─ scripts/  _lib.mjs  install.mjs  install-lib.mjs  update.mjs  update-lib.mjs  ensure-node.sh  setup.mjs  invite.mjs  backup.mjs  reset.mjs  reset-push.mjs  make-icons.mjs  build-map-style.mjs  build-info.mjs  bump-version.mjs  install-hooks.mjs
├─ .githooks/pre-commit              # bumps the patch version in package.json + package-lock.json and stages them with the commit
├─ install.sh                       # one-command production installer wrapper (Node >= 26 check; if node is missing/older and nvm is available: nvm install --lts + nvm alias default 'lts/*', sudo-aware; then scripts/install.mjs)
├─ deploy/cloudflared-config.yml.example   # Cloudflare Tunnel ingress sample (hostname → http://127.0.0.1:3000)
├─ .github/workflows/ci.yml         # CI: npm ci → check → test → build on Node 26
├─ tests/    setup.ts  helpers.ts  auth.test.ts  messages.test.ts  telemetry.test.ts  media.test.ts  exif.test.ts  photo-meta.test.ts  likes.test.ts  media-cache.test.ts  push-hints.test.ts  rate-limit.test.ts  install.test.ts  install-script.test.ts  trips.test.ts  trip-cluster.test.ts  trip-order.test.ts  window.test.ts  video.test.ts  version.test.ts  update.test.ts  distance.test.ts  countdown.test.ts  drawing.test.ts  spicy-crypto.test.ts  spicy.test.ts  (240 tests in 24 files)
├─ data/                            # gitignored: app.db (+wal/shm), uploads/YYYY/MM/med_*-full.{jpg,webp,mp4,mov,webm} + -thumb.webp, cache/media/ (hot WebP derivatives), spicy/spi_*-{full,thumb,meta}.bin (opaque Spicy ciphertext)
├─ backups/                         # gitignored: backup-<stamp>/{app.db, uploads/, manifest.json} + reset-<stamp>/{data/, manifest.json}
├─ logs/                            # gitignored: launchd stdout/stderr logs
├─ .env  .env.example  .gitignore  .gitattributes
├─ package.json  package-lock.json  tsconfig.json  vite.config.ts  vitest.config.ts
└─ README.md
```

Not yet created (planned in 09/10): `deploy/` (systemd unit, Dockerfile, compose, tunnel example), `src/lib/shared/envelope.ts` + ntfy provider (future), Playwright specs, a git repository.

## 6. Architectural rules (invariants to review against)

1. **All API handlers are thin**: parse/validate (Zod) → authorize (session + role) → service → JSON. No SQL in route files.
2. **Every mutating endpoint is idempotent or explicitly non-repeatable**: messages and telemetry use client-generated IDs; read-marking and heartbeats are naturally idempotent.
3. **The server never fetches arbitrary URLs.** The only outbound requests are (a) push endpoints from stored Web Push subscriptions (require `https:`, no redirects, timeout) and (b) the configured ntfy URL.
4. **No secrets or PII in logs.** Coordinates, message bodies, invite codes, session tokens and push endpoints are never logged; the built-in JSON logger only receives explicit safe fields (no request/body dumps, no redaction config to get wrong).
5. **Role checks live on the server, and the pair is locked.** The client hides UI it doesn't need, but every endpoint independently enforces its rule: owner-only admin/telemetry endpoints (`requireOwner`), pair-shared messaging/media/history for any signed-in member, owner-or-sender for deletes, own-account-only device links and once-ever person invites (`users.claimed_at`). The partner role never sees raw telemetry outside the sharing policy. Sessions never expire and are revoked per device.
6. **Media is never under `static/`.** Files live in `DATA_DIR/uploads` and are only served through the authorized media handler.
7. **Timestamps are epoch-ms integers in SQLite and ISO-8601 UTC strings in JSON.** Client-recorded timestamps are untrusted input: clamp future values to server time, always store `received_at`.
8. **Forward-only numbered migrations** run in a transaction at boot (and in tests); backups happen before upgrades.
9. **Push is best-effort.** A failed push never fails the message POST; job state is visible to the owner in Settings → Devices & notifications.
10. **No long-lived connections to the app server.** Polling only while a tab is visible, at ≥ 30 s intervals for Home/History/status/map, plus push-triggered and visibility-triggered sync for both roles.

## 7. Hosting topology

```text
                 ┌──────────────────────────────────────────────┐
  Her iPhone ───▶│  Cloudflare (proxy, TLS, WAF, DNS)           │
  His Android ──▶│  annoy.example.com  →  origin :3000          │
                 └──────────────────────────────────────────────┘
                                     │
                     ┌───────────────▼────────────────┐
                     │ Node 26 · SvelteKit adapter-node│
                     │  PORT=3000  ORIGIN=https://...  │
                     │  DATA_DIR=/var/lib/annoy        │
                     │   ├─ app.db (+ WAL, -shm)       │
                     │   └─ uploads/YYYY/MM/*.webp     │
                     └───────────────┬────────────────┘
                                     │ outbound HTTPS only
                                     ▼
              push endpoint (Apple/Google/Mozilla as provided by the browser)
              optional: https://push.example.com (self-hosted ntfy, future)
```

Two supported deployment shapes (details in [10](./10-operations-deployment.md)):

- **Home server + Cloudflare Tunnel (recommended default):** `cloudflared` dials out to Cloudflare; no inbound ports, no origin certificate management; Node listens on `127.0.0.1:3000`.
- **VPS:** Nginx or Caddy terminates TLS from Cloudflare (Full strict, Cloudflare Origin Cert), proxies to `127.0.0.1:3000`; systemd keeps the process alive.

## 8. Why these boundaries (summary)

- **SvelteKit single app vs. separate API + SPA:** one deployable, shared TypeScript types/Zod schemas, server hooks for auth/security headers, file-based routes for `api/v1`. The API remains a clean JSON boundary under `/api/v1` so a future native Android client can call it directly.
- **SQLite vs. Postgres:** ~10–20 k rows total (30 days × 288 samples = 8 640 location rows worst case) and two users. One file, one backup step, zero services to run.
- **In-process job runner vs. queue service:** push volume is a handful per day; a `push_jobs` table + 5-second tick with backoff is enough and survives restarts.
- **Web Push vs. ntfy/FCM:** both ends are PWAs; only Web Push can wake them while closed without extra infrastructure. See [ADR-0004](./adr/0004-web-push-default-ntfy-optional.md).


---

## Addendum — folded changes v0.2.3–v0.2.21

> Synced from change notes through `6ac8fc0`. The v0.2.2 architecture is unchanged; the following modules, routes, migrations and boundaries were added.

### Server modules & services

- `src/lib/server/services/storage.ts` — recursive `DATA_DIR` scan (uploads / spicy / cache / database / other; Chat bucket added by migration 0019), cached `storage_usage` row, shared in-flight recompute.
- `src/lib/server/services/chat.ts` — opaque Chat relay: `createChatBlob` (28 B–61 MB, `DATA_DIR/chat/<id>.bin`), `readChatBlob`, `createChatEnvelope` (validates ids/blob ownership, idempotent retry, sender-device receipt, optional encrypted preview → `enqueueChatPush`), `listChatEnvelopes` (per-device pending only, oldest first, 50/page), `ackChatEnvelopes` (per-device receipts), `sweepDeliveredEnvelopes` (delete envelope + unreferenced blobs once every active device of both people acked), `cleanupChatRelay` (7-day envelope TTL, 24 h orphan blobs; hourly maintenance tick in `jobs.ts`).
- `src/lib/server/services/chat-presence.ts` — in-memory per-device Chat presence (`setChatPresence`, `isChatPresenceActive`, 20 s TTL; single Node process).
- `src/lib/server/services/push.ts` — extended with Spicy doorbell (`buildSpicyHint`/`enqueueSpicyPush`), video/voice hints, Chat hints (`buildChatHint`/`enqueueChatPush` with recipient presence check, `cancelPendingChatPushesForUser`, presence re-check in `processPushJobs`), nullable `message_seq` + `hint_json` support.
- `src/lib/server/services/spicy.ts` — ratings (`setSpicyItemRating`), encrypted video-sized parts (61 MB cap), content-free Spicy push enqueue in item/note transactions, `clearSpicyContent()` (route `DELETE /api/v1/spicy` clears Spicy content/files only; keeps shared vault key for Chat); `resetSpicy()` remains the full test/reset helper.
- `src/lib/server/services/media.ts` — audio `sniffAudio`/`createVoiceMediaFromUpload` (≤10 MiB, ≤5 min, WebM/MP4/Ogg, no thumb, Range streaming), video support for Picture messages, `thumb_size_bytes`, `storageBytes`.
- `src/lib/server/services/messages.ts` — `voice` kind validation (audio-only media, ≤5 min, location rejected), picture accepts image or video (location rejected for video), voice in `listPhotoHistory`, voice likeable via `setMessageFavorite`.
- `src/hooks.server.ts` — `Permissions-Policy` changed to `geolocation=(self), camera=(self), microphone=(self), payment=(), usb=()` (voice recording requires `microphone=(self)`).
- `src/service-worker.ts` — Spicy push (`type:'spicy'`, tag `spicy`, opens `/spicy` via `open-spicy` message) and Chat push (`type:'chat'` with encrypted `previews`, serialized queue, decrypts with stored `annoy-me-notify` subkey, merges lines via `mergeChatNotificationBody` into one `chat`-tag notification, `chat-received` message, opens `/chat` via `open-chat`).

### Client architecture

- `src/lib/shared/chat.ts` — Chat wire/local types + strict `parseChatPayload` (`message` with optional `replyTo` snapshot, `reaction`, `receipt`), media/reaction/receipt validation, audio MIME normalization, `buildChatNotifyLine`/`mergeChatNotificationBody`, `buildChatReplyRef`/`chatReplyFallback`.
- `src/lib/shared/spicy-crypto.ts` — `deriveChatKey(cek)` (HKDF-SHA-256 one-way, non-extractable AES-GCM Chat key), `deriveChatNotifyKey(cek)` (HKDF notification subkey), chunked `encryptLargeBlob`/`decryptLargeBlob` (`AMC1`, 4 MiB chunks, AAD = header || chunk index).
- `src/lib/client/spicy.svelte.ts` — shared vault state for Spicy + Chat: Spicy CEK/unlocked/lock/auto-lock helpers; Chat state (`chatLocked`, `chatReady`, `chatKeyLoading`, stored `chatKey {keyId, key: CryptoKey}`, `chatNotifyKey`); `lockChat`, `unlockChatWithCode`, `unlockChatWithMasterPassword`; keyId rotation detection; `forgetDevice` clears Spicy device code + Chat key + lock flag + notify key.
- `src/lib/client/idb.ts` — DB v2 stores `chat_messages` (index `by_order=[createdAt,id]`) and `chat_blobs`; Chat window helpers; `annoy-me-notify` DB (`chatNotifyKeyGet/Set/Del`); `clearLocalData()` clears Chat stores + notify key.
- `src/lib/client/sections.ts` — `DOCK_SECTIONS` (Home, Chat, Send, History, Spicy) + `dockSectionIndex`, shared by BottomNav and SectionSwipe.
- `src/lib/components/SectionSwipe.svelte` — render-less global side-swipe navigation (touch/pen swipe 64 px threshold; horizontal wheel 70 px with momentum lock; ignores controls, maps, dialogs, `data-chat-id`, composer, dock, horizontal rails, screen edges, open keyboard).
- `src/lib/components/ChatPanel.svelte` — Chat UI/client logic: 60-message sliding window (30-step, anchor preservation), relay sync polling (2.5 s visible), encrypted read receipts, media upload/download/decrypt, reactions/double-tap heart, swipe-to-reply + quote bubbles, optimistic send/rollback, push presence heartbeat (8 s ping / 20 s TTL, post on hide/pagehide/unmount), visualViewport keyboard layout.
- `src/lib/client/sheet-history.ts` + `Sheet.svelte` — same-URL history guard so Back closes sheets instead of navigating; nested/busy sheet handling; `waitForSheetHistory()` for callers navigating right after close.
- New pages/components: `routes/(app)/send/+page.svelte` (Send cards + sent confirmation), `routes/(app)/chat/+page.svelte` (banner, Lock Chat, gate/loading/ChatPanel), `E2ESettingsCard.svelte`, `StorageFootprint.svelte`, `SpicyGate.svelte` (`purpose: 'spicy' | 'chat'`), updated `Composer.svelte` (voice/record, video, capture inputs), `SpicyTimeline.svelte` (ratings, videos, flame likes), `SpicySettingsCard.svelte`, `Settings` storage + E2E sections, `StatusCard`/list/cards for voice/video.
- New API routes: see [04 §7 Addendum](./04-api-specification.md); new migrations 0014–0019: see [03 Addendum](./03-data-model.md).

### Boundaries (unchanged + extended)

- **Chat is not a server-side message store:** plaintext history/media live only in device IndexedDB; server keeps opaque ciphertext envelopes/blobs only until every active device of both people acks or TTL expires. No server parsing, sniffing, logging of payloads or MIME types.
- **Chat key separation:** Spicy CEK stays protected by the 6-digit-code-wrapped device cache; Chat's derived key is one-way and non-extractable, stored locally for auto-unlock; Chat manual lock/drop/key-rotation is a client concern; server never sees any key.
- **No new external services or dependencies** were added for Chat/videos/storage; chat relay uses the same SQLite + filesystem deployment (`DATA_DIR/chat`).
- **Sync updates:** Chat relay cleans up hourly in `jobs.ts`; no push for Spicy edits/likes/ratings; Chat push only for message envelopes with preview and respects recipient Chat-open presence.

## Addendum — hardening pass (2027-01-01, v0.3.23–v0.3.30)

> Fine-grained notes live in `design_docs/changes/2027-01-01-*.md`; this summarizes the structural changes.

- **Verification:** `tests/routes.test.ts` (table-driven auth coverage over every API handler, validation/envelope, access control, upload limits, SSE), `tests/hooks.test.ts` (CSRF/origin guard, security headers, session resolution/sliding cookie), `tests/client-idb.test.ts` (IndexedDB stores via `fake-indexeddb`), `tests/chat-client-logic.test.ts`, `tests/query-efficiency.test.ts`, `tests/confirm.test.ts` — 491 tests in 50 files.
- **Tooling:** Biome (`biome.json`, `npm run lint` in CI) for TS/MJS sources; `noUnusedLocals` / `noUnusedParameters` enabled in `tsconfig.json`; dead exports removed. (`noUncheckedIndexedAccess` measured at ~192 errors and deferred.)
- **Upload limits:** `assertDeclaredBodyFits` (Content-Length pre-check) on every multipart route; the media route sniffs a 64-byte head and applies the per-kind byte cap before copying the file into memory; trip notes capped at 20,000 chars; `LIMITS.multipartOverheadBytes = 1 MiB`.
- **Chat client logic modules:** `client/chat-window.ts` (sliding window + scroll edges), `client/chat-upload.ts` (upload estimate/compression budget), `client/chat-gesture.ts` (swipe/long-press/double-tap rules), extracted from `ChatPanel.svelte` and unit-tested.
- **Message queries:** `SELECT_MESSAGE` LEFT JOINs `media` (no per-message media SELECT); data migration `2027-01-01-media-thumb-sizes` backfills legacy `media.thumb_size_bytes` at boot so serialising never writes.
- **Live stream:** one SSE stream per tab — `/api/v1/events` also carries Chat typing as named `event: typing` frames (client re-dispatches `am:chat-typing`); `MAX_LIVE_STREAMS_PER_USER = 16` with oldest-stream eviction; game/flight pollers are 5 min and the Chat-unread poll is 60 s fallbacks (SSE refreshes immediately).
- **Confirm UI:** `client/confirm.ts` + `ConfirmHost.svelte` (mounted in the root layout, driven by `confirmAction()`) replace every native `window.confirm`.
- **Ops docs & hygiene:** scheduled-backup examples, rate-limit/proxy note, accurate `/health` fields, aligned backup/reset/install table-count lists, unused `NTFY_*` keys removed from `.env.example`.

# 04 — API Specification (`/api/v1`)

Base URL: `https://annoy.example.com/api/v1` (same origin as the PWA).
All request and response bodies are JSON (`Content-Type: application/json; charset=utf-8`, camelCase fields, ISO-8601 UTC timestamps) unless noted. Implemented as SvelteKit `+server.ts` handlers; this document is the contract for the PWA today and for a future native Android client tomorrow.

---

## 1. Conventions

### 1.1 Authentication
- Browser clients authenticate with the **`__Host-session`** cookie (`HttpOnly; Secure; Path=/; SameSite=Lax`, no `Domain`). The raw token is 32 random bytes (base64url); the DB stores only its SHA-256. **Sessions never expire**: they end only on `POST /auth/logout`, device removal or an explicit revoke. The cookie is set with `Max-Age=34560000` (400 days, the browser maximum) and re-issued by any request once the session has not been used for a day.
- Every endpoint except `GET /health`, `POST /auth/redeem` and static PWA assets requires a valid, unexpired, unrevoked session. Missing/invalid ⇒ `401 unauthenticated`.
- Role checks are per endpoint (table in §3). Wrong role ⇒ `403 forbidden`. Messaging and media are shared by the pair now; only admin/telemetry-upload endpoints remain owner-only.
- No CORS: the API is same-origin only and sends no `Access-Control-Allow-*` headers.

### 1.2 CSRF & request hygiene
- Mutating requests (`POST`, `PATCH`, `DELETE`) with JSON bodies must have `Content-Type: application/json` (never `text/plain`/form encodings) **and** an `Origin` header equal to `ORIGIN` when the header is present; `Sec-Fetch-Site` must be `same-origin` when present. This is enforced in `hooks.server.ts` for `/api/*`.
- Multipart uploads (`POST /media`) likewise require `Origin`/`Sec-Fetch-Site` same-origin.
- API responses carry `Cache-Control: no-store` (media is the exception, §5.2).

### 1.3 Error format

```json
{ "error": { "code": "validation_error", "message": "body must be at most 2000 characters", "details": [{ "path": "body", "message": "too long" }] } }
```

| HTTP | `error.code` | When |
|---|---|---|
| 400 | `validation_error` | Zod validation failed; malformed JSON |
| 400 | `invite_invalid` | Unknown invite code |
| 401 | `unauthenticated` | No/invalid/expired session |
| 403 | `forbidden` | Valid session, wrong role |
| 404 | `not_found` | Missing resource **or** resource the caller may not see (don't leak existence) |
| 409 | `conflict` | State conflict (e.g. media already attached) |
| 409 | `already_claimed` | A person invite was requested/redeemed for an account that has already joined — each person joins once, ever |
| 410 | `invite_expired` / `invite_used` | Invite no longer redeemable |
| 413 | `payload_too_large` | Upload over an endpoint's own media limit (image 12 MB, video 90 MB, poster 4 MB, sticker 2 MB…) |
| 413 | `request_too_large` | Request body exceeded adapter-node's `BODY_SIZE_LIMIT` (per-request body cap); `details.limitBytes` carries the limit when known |
| 415 | `unsupported_media_type` | Upload is not JPEG/PNG/WebP (after magic-byte sniffing) or JSON endpoint got another type |
| 422 | `image_unprocessable` | Image decoded but invalid/corrupt or dimensions too large |
| 429 | `rate_limited` | With `Retry-After` header |
| 500 | `internal_error` | Unexpected; logged with request id, details never returned |

### 1.4 Limits & defaults

| Limit | Value |
|---|---|
| `silent`/`notify` body | 1–2000 chars after trim |
| Caption (`picture`/`drawing` body) | ≤ 500 chars |
| Media upload request | ≤ 12 MB image; ≤ 25 MP source; **stored master: JPEG long edge ≤ 2560 px, q85** (**EXIF kept** — GPS, dates, camera; Orientation reset to 1, EXIF pixel dimensions updated; transparency flattened onto white) + metadata-free WebP thumb 480 px; duplicate pictures (same canonical EXIF-free JPEG SHA-256) are skipped with `409 duplicate_media` |
| Picture derivative served to the app | WebP long edge ≤ `MEDIA_DERIVATIVE_MAX_EDGE` (default **1200** px, 200–2560), built on the fly from the stored JPEG; `?variant=original` serves the stored JPEG |
| Derivative cache (server-side) | after **more than** `MEDIA_CACHE_HITS_PER_DAY` hits on one UTC day (default **2** → 3rd hit) the derivative is cached in `DATA_DIR/cache/media` for `MEDIA_CACHE_TTL_DAYS` (default **5** days); every cache hit resets the timer; `MEDIA_CACHE_TTL_DAYS=0` disables it |
| Trip name | 1–80 chars after trim |
| Trip notes ("What happened") | **No length limit** — any string is stored and returned as-is (line breaks preserved); only the server's HTTP body limit (`BODY_SIZE_LIMIT`, 100M by default) applies |
| Media uploads (`POST /media`) | images: ≤ 12 MB, JPEG/PNG/WebP; trip videos: ≤ 90 MB, MP4/MOV/WebM (sniffed by magic bytes) + a `poster` image field ≤ 4 MB (JPEG/PNG/WebP). Adapter-node needs `BODY_SIZE_LIMIT=100M` (installer/updater set it) — also under Cloudflare's 100 MB request cap |
| Trip photos & videos | any number per trip (media rate limit applies); location optional and **EXIF GPS only** (`lat`/`lon`/`accuracyM?`/`source: "exif"` — `source: "device"` is rejected with `400 validation_error`; the uploader's current location is never accepted), `takenAt` optional ISO date-time from the image's own date (EXIF/file date; `null` = unknown, never the upload time), only the uploader's own fresh upload, and a media row can be used by at most one message or one trip photo |
| Telemetry batch | 1–500 samples; request ≤ 256 KB |
| `GET /messages` limit | default 50, max 100 |
| `GET /history/photos` limit | default 100, max 200 (returns `photos` + `hasMore`); the timeline requests `timelineWindow` (default 50) first and then `timelineStep` (default 25) per scroll |
| `GET /history/trips` limit & paging | default **50**, max 200; `before` = keyset cursor from the previous page's `nextCursor`; `likedBy=me\|other\|both` keeps only items liked by the caller, the other person, or both (legacy `favorite=1` = `likedBy=me`; other values → `400 validation_error`); returns `{ items, hasMore, nextCursor }` |
| History map limit (`users.history_map_limit`) | 1–100, default 30 — per-user setting (`Me.config.historyMapLimit`) |
| Include trips in the timeline (`users.include_trip_media`) | boolean, default **`true`** (migration 0009 backfills existing users to 1; an explicit opt-out is 0) — per-user setting (`Me.config.includeTripMediaInTimeline`); client-side, controls whether `GET /history/trips` items are merged into the timeline |
| Timeline window (`users.timeline_window`) | integer 10–200, default **50** — per-user setting (`Me.config.timelineWindow`): max tiles rendered at once in the History timeline and on trip walls |
| Timeline scroll step (`users.timeline_step`) | integer 5–100, default **25** — per-user setting (`Me.config.timelineStep`): tiles loaded at the bottom and unloaded at the top per scroll (and the reverse when scrolling up) |
| Spicy auto-lock (`users.spicy_lock_minutes`) | integer 0–60, default **3** (migration 0013) — per-user setting (`Me.config.spicyLockMinutes`): minutes the unlocked Spicy key stays in memory after leaving `/spicy` or hiding the app (camera/app switcher) before the 6-digit code is required again; **0 = lock immediately**; closing/reloading the app or tapping Lock always locks right away. `PATCH /me { spicyLockMinutes }` |
| Accent colour (`users.accent_color`) | `#rrggbb` (stored lowercase) or `null`; defaults owner `#6b9bff` (sky), partner `#ff6b5c` (coral) — `User.accentColor`, `Me.partner.accentColor`, `PATCH /me { accentColor }` |
| Trip photo order (`users.trip_photo_order`) | `oldest` (default) or `newest` — per-user setting (`Me.config.tripPhotoOrder`) |
| Countdown (`PUT /countdown`) | `targetAt` ISO-8601 date-time, must be in the future and within **10 years** (past → `400 validation_error` "Pick a time in the future."; beyond 10 years → `400`); `label` optional, trimmed, ≤ 60 chars. One shared countdown per pair; either person can set, edit or clear (120 mutations / hour / user) |
| **Spicy ciphertext** (E2E encrypted, v0.2.0) | `spicy_key`: `kdf` `PBKDF2-SHA-256`, `iterations` 100 000–2 000 000, `salt` base64 16–64 bytes, `wrappedCek` base64 44–256 bytes. `spicy_items` upload: `full` ciphertext 28 B–8 MiB, `thumb` 28 B–1 MiB, `meta` 28 B–16 KiB (multipart fields, opaque bytes). `spicy_notes`: `body` base64 ciphertext 28 B–128 KiB (UI text limit 20 000 chars). Item list `limit` 1–100 (default 50), `before` = `nextCursor`. The server only validates base64/shape/sizes and never reads or transforms the content |
| Interaction retention (`MESSAGE_RETENTION_COUNT`, server) | 0–100 000, default **200** — only the newest N `silent`/`notify` messages are kept; `picture`/`drawing` messages are kept forever and never count; `0` = keep all |
| First-account onboarding (`POST /auth/first-account`) | allowed only while **both** `users.claimed_at` are `NULL`; creates `owner` + a 24 h `person` invite for `partner` in one transaction; afterwards `409 already_claimed` |
| Install reset (`POST /admin/reset` / `npm run reset`) | moves the whole `DATA_DIR` into `${BACKUP_DIR}/reset-<stamp>/data` (never deleted), then a fresh install (2 unclaimed accounts, 0 rows); `.env` untouched |
| Invite links | single-use; TTL 1–168 h (default 24 h). `person`: only while the target account is unclaimed, one live link per account; `device`: own account only (CLI: either account) |
| Picture `location` | `lat ∈ [-90, 90]`, `lon ∈ [-180, 180]`, `accuracyM ∈ [0, 1 000 000]` or `null`, `source ∈ exif｜device`; only allowed on `kind: "picture"` |
| Message media | `picture` and `drawing` messages require **image** media (JPEG/PNG/WebP uploaded through `POST /media`); a trip video cannot be attached to a message (`400 validation_error`) — videos live in Trips only |
| `GET /telemetry/locations` | ≤ 5000 samples returned (then `truncated: true`) |
| Heartbeat interval | client sends every 60 s while visible; presence window 90 s |
| Location sampling interval | 5 min default (server tells client via `/me` `config.locationIntervalMinutes`) |
| Location retention | 30 days default (`LOCATION_RETENTION_DAYS`) |

### 1.5 Idempotency
- `POST /trips/{id}/images` is not idempotent on its own: each call attaches one media row; retrying with the same `mediaId` returns `409 conflict` ("already in a trip") after the first success. The client uploads a fresh media row per attempt.
- `POST /messages` requires `clientId` (UUID v4). Replaying the same `clientId` from the same sender returns `200` with the existing message (no duplicate, no new push jobs). Same `clientId` from a different sender ⇒ `409 conflict`.
- `POST /telemetry/locations` dedupes on `(deviceId, clientId)`; duplicates are counted, not errors.
- `POST /messages/read`, `PATCH /settings/sharing`, `POST /auth/logout`, `DELETE` endpoints are naturally idempotent.
- `POST /push/subscriptions` upserts by `endpoint`.

### 1.6 Rate limits (in-memory token buckets, per session or per IP)

| Scope | Limit |
|---|---|
| `POST /auth/redeem` | 10 / hour / IP |
| `GET /auth/state` (public install state) | 120 / hour / IP |
| `POST /auth/first-account` (fresh install only) | 5 / hour / IP |
| `POST /admin/reset` | 3 / hour / owner user |
| `GET /auth/invite` (public link preview) | 60 / hour / IP |
| `POST /invites` | 10 / hour / user (both roles) |
| `POST /messages` | 60 / min / user |
| `POST /media` | 120 / hour / user (same bucket for message pictures, trip photos and trip videos — enough for adding a batch at once) |
| `POST /trips` | 30 / hour / user |
| `PATCH /trips/{id}`, `DELETE /trips/{id}` | 300 / hour / user each |
| `POST /trips/{id}/images` | 300 / hour / user |
| `PATCH /messages/{seq}/favorite`, `PATCH /trips/{id}/images/{imageId}/favorite` | 600 / hour / user (shared `favorite:` bucket) |
| `PUT /countdown`, `DELETE /countdown` | 120 / hour / user each (separate buckets) |
| `PUT /spicy/key` | 60 / hour / user |
| `POST /spicy/items` | 240 / hour / user |
| `DELETE /spicy/items/{id}` | 600 / hour / user |
| `POST /spicy/notes`, `PATCH/DELETE /spicy/notes/{id}` | 300 / hour / user (separate buckets) |
| `DELETE /spicy` (erase all) | 10 / hour / user |
| `DELETE /trips/{id}/images/{imageId}` | 300 / hour / user |
| `POST /telemetry/locations` | 120 / hour / user |
| `POST /push/test` | 10 / hour / user |
| Heartbeats, status polls, reads, `/health` | not separately limited in v1 (Cloudflare / proxy limits apply at the edge) |

Cloudflare rate limiting can add a coarse outer layer but is not required.

---

## 2. Resource shapes

### `User`
```json
{ "id": "usr_partner", "role": "partner", "displayName": "Her", "accentColor": "#ff6b5c" }
```
`accentColor` is this person's chosen colour (`#rrggbb`, lowercase) or the role default when they never picked one (owner sky `#6b9bff`, partner coral `#ff6b5c`).

### `Me` — `GET /me`
```json
{
  "user": { "id": "usr_partner", "role": "partner", "displayName": "Her", "accentColor": "#b18cff" },
  "device": { "id": "dev_7Qx…", "name": "Her iPhone", "platform": "ios" },
  "partner": { "displayName": "Me", "accentColor": "#6b9bff", "claimed": true, "invite": null },
  "config": {
    "vapidPublicKey": "BNcRd…",
    "pushEnabled": true,
    "drawingEnabled": true,
    "locationIntervalMinutes": 5,
    "historyMapLimit": 30,
    "tripPhotoOrder": "oldest",
    "includeTripMediaInTimeline": true,
    "timelineWindow": 50,
    "timelineStep": 25,
    "spicyLockMinutes": 3,
    "maxTextLength": 2000,
    "maxCaptionLength": 500,
    "maxUploadBytes": 12582912,
    "bodySizeLimitBytes": 104857600,
    "serverTime": "2026-12-25T18:00:00.000Z"
  }
}
```
`config` is what the PWA needs at boot (push key, limits, polling interval for telemetry, feature flag for the Draw tab, `historyMapLimit` — how many of the newest located pictures the caller's History map shows, 1–100, default 30 — `tripPhotoOrder` — `"oldest"` or `"newest"` order of the trip photo wall — `includeTripMediaInTimeline` — whether the History timeline also merges in the photos & videos added to trips, **default `true`** — `timelineWindow` — max tiles rendered at once in the timeline / trip walls, 10–200, default 50 — and `timelineStep` — tiles loaded/unloaded per scroll, 5–100, default 25). `bodySizeLimitBytes` is adapter-node's per-request body cap (`BODY_SIZE_LIMIT`, parsed like `100M`/`13M`/`512K`; default **512 KB** in production when unset, `null` in dev/test when unset) so the PWA can preflight media uploads against it and offer "Increase compression / Ignore and upload anyway" before sending. `partner.displayName` is the other user's display name; `partner.accentColor` is the other person's chosen colour; `partner.claimed` = that person has joined at least once (`users.claimed_at IS NOT NULL`), i.e. their account is locked and only device links can be created for it. `partner.invite` = `{ "id": "inv_…", "expiresAt": "2026-12-27T01:13:07.413Z" }` for the current **live** (unused, unexpired) `person` invite while the other account is still unclaimed, otherwise `null` — id + expiry only, never the code. Home compares it with the link it holds to pop "Your invite link expired / was replaced" and to show "A link is already active" after a reload. Heart-rate fields and the `/telemetry/heart-rate` endpoint remain in the API, but the PWA hides the heart-rate UI for now ([13 DR-25](./13-design-review.md)).

### `Countdown`, `CountdownResponse` — `GET/PUT /countdown`
```json
{
  "countdown": {
    "label": "Next visit",                 // '' when none
    "targetAt": "2027-01-15T17:30:00.000Z", // UTC instant; each device shows it in local time
    "setBy": "owner",                      // 'owner' | 'partner' | null (who last set/edited it)
    "createdAt": "2026-12-27T14:00:00.000Z",
    "updatedAt": "2026-12-27T14:00:00.000Z"
  },
  "serverTime": "2026-12-27T14:00:05.000Z" // server clock for drift-free countdown ticks
}
```
`countdown` is `null` when none is set. `GET` returns the pair's shared countdown (either signed-in member); `PUT` sets/edits it and returns the same shape; `DELETE` removes it for both (`204`, idempotent).

### Spicy (end-to-end encrypted) — `GET/PUT /spicy/key`, `/spicy/items`, `/spicy/notes` (plus `PATCH /spicy/items/{id}/favorite`)
```json
// GET /spicy/key → { "key": null } | { "key": SpicyKeyInfo }
{
  "key": {
    "keyId": "sk_RRmEedUgTouWyixU",       // same across master-password changes; new after a reset
    "kdf": "PBKDF2-SHA-256",
    "iterations": 600000,
    "salt": "base64(16-byte random salt)",
    "wrappedCek": "base64(IV ‖ AES-GCM(KEK, CEK) ‖ tag)", // ciphertext only — no password/KEK/plaintext CEK
    "setBy": "owner",                      // 'owner' | 'partner' | null
    "createdAt": "…", "updatedAt": "…"
  }
}

// GET /spicy/items?limit=50[&before=<nextCursor>][&likedBy=me|other|both] → SpicyItemsResponse
{
  "items": [
    { "id": "spi_…", "addedBy": "owner", "createdAt": "…", "updatedAt": "…",
      "fullBytes": 11716, "thumbBytes": 3473, "metaBytes": 108,
      "favorite": false, "likes": { "owner": false, "partner": true } }   // likes = metadata only; no captions/content/keys
  ],
  "hasMore": false,
  "nextCursor": null
}
// POST /spicy/items (multipart full, thumb, meta) → 201 { "item": SpicyItem }
// PATCH /spicy/items/{id}/favorite { "favorite": boolean } → 200 { "item": SpicyItem }   (caller's own flame; likes + favorite updated)
// DELETE /spicy/items/{id} → 204
// GET /spicy/items/{id}/{full|thumb|meta} → 200 opaque ciphertext bytes
//   content-type: application/octet-stream · content-disposition: attachment · cache-control: private, no-store · nosniff

// GET /spicy/notes → { "notes": SpicyNote[] }   (newest first)
{
  "notes": [
    { "id": "spn_…", "addedBy": "owner",
      "body": "base64(IV ‖ AES-GCM(CEK, UTF-8 text) ‖ tag)",  // ciphertext; only devices can read it
      "createdAt": "…", "updatedAt": "…" }
  ]
}
// POST /spicy/notes { body } → 201 { "note": SpicyNote } · PATCH /spicy/notes/{id} { body } → { "note" } · DELETE → 204
// DELETE /spicy → 200 { "removed": { "items": 2, "notes": 1, "key": true } }
```

### `InstallState`, `FirstAccountResponse`, `InstallResetResponse`
```json
{ "firstAccountAvailable": true }                                  // GET /auth/state (public)
{ "user": User, "device": DeviceInfo,                             // POST /auth/first-account
  "invite": { "id": "inv_…", "url": "https://…/join/<code>", "expiresAt": "…", "role": "partner", "kind": "person" } }
{ "backupName": "reset-20261226-004942", "backupPath": "backups/reset-20261226-004942",
  "counts": { "users": 2, "devices": 2, "messages": 7, "media": 3, "location_samples": 0, "heart_rate_samples": 0 }, "mediaFiles": 4 }   // POST /admin/reset
```

### `Message`
```json
{
  "seq": 42,
  "clientId": "3f2c1a0e-8a1d-4c43-9f5e-2b0f0f7a9c11",
  "sender": "partner",
  "kind": "notify",
  "body": "thinking of you 🙃",
  "media": null,
  "preview": true,
  "createdAt": "2026-12-25T17:20:19.732Z",
  "readAt": null,
  "location": null,
  "favorite": false,
  "likes": { "owner": false, "partner": false }
}
```
- `kind: "picture"` example: `body` = caption or `null`; `media` = `{ "id": "med_…", "width": 2048, "height": 1536, "mime": "image/jpeg", "sizeBytes": 312345, "thumbUrl": "/api/v1/media/med_…?variant=thumb", "fullUrl": "/api/v1/media/med_…", "originalUrl": "/api/v1/media/med_…?variant=original" }` (`mime` is `image/jpeg` for new uploads, `image/webp` for legacy rows; `fullUrl` serves the WebP derivative ≤ 1200 px for pictures, the video stream for videos; `originalUrl` is the stored JPEG / legacy WebP / original video, used by Save image / Save video). Its `location` is `null` when the picture was sent without a location (toggle off, or no EXIF GPS and no device position), otherwise:
  ```json
  { "lat": 48.85, "lon": 2.35, "accuracyM": null, "source": "exif" }
  { "lat": 51.5, "lon": -0.12, "accuracyM": 22, "source": "device" }
  ```
  `source: "exif"` comes from the photo's own GPS tags (`accuracyM` is always `null`); `source: "device"` is the sender's current position at send time. `location` is `null` for every other kind.
- `sender` is `"owner"` or `"partner"`; `readAt` is set once the other person has read it (each message has exactly one recipient). It is `null` on your own unread-sent messages and on unread incoming messages; visible to the sender as the "Read" indicator and to the recipient as the unread marker (`readAt === null && sender !== me`).

### `SharingSettings`
```json
{ "locationEnabled": true, "shareBattery": true, "shareHeartRate": true, "telemetryEpoch": 0, "updatedAt": "2026-12-25T17:00:00.000Z" }
```
(Live-map tracks/`shareHistory`/`historyHours` were removed on 2026-12-26 — the app only shares each person's latest spot.)

### `PersonStatus` (inside `GET /status` — one shape for both people)
```json
{
  "displayName": "Alex",
  "lastSeenAt": "2026-12-25T17:59:40.000Z",
  "appState": "foreground",
  "batteryPct": 78,
  "charging": false,
  "heartRate": { "bpm": 68, "recordedAt": "2026-12-25T17:40:00.000Z", "source": "manual" },
  "location": { "lat": 47.322, "lon": 5.0415, "accuracyM": 8, "recordedAt": "2026-12-25T17:55:00.000Z" },
  "sampleCount24h": 37,
  "sharing": { "locationEnabled": true, "shareBattery": true, "shareHeartRate": true, "telemetryEpoch": 0, "updatedAt": "…" }
}
```
**Symmetric model.** `GET /status` returns `{ "self": PersonStatus, "other": PersonStatus, "unreadCount": n, "serverTime": "…" }` to everyone: `self` is the caller's own status, raw/unfiltered; `other` is the other person's status, always filtered by **their** sharing settings (the same rules for both people — whether the viewer is the owner or the partner). Filtering for `other`: **when `locationEnabled=false` the whole card is paused — `location`, `batteryPct`, `charging`, `heartRate` are all `null` and `sampleCount24h` is `0`**, regardless of the individual share switches. Otherwise: `batteryPct/charging = null` when `shareBattery=false` or battery data is older than 30 min; `heartRate = null` when `shareHeartRate=false` or there is no sample; `location = null` when no sample exists yet. `sharing` is always returned (so the UI can explain "paused"). **`unreadCount` is per caller for both roles** (incoming messages with `readAt === null`).

---

`likes` on a `Message` says who likes the picture/drawing: `{ "owner": boolean, "partner": boolean }` (always both `false` for quiet notes/notifications, which cannot be liked). `favorite` is the **caller's own** like — for the owner `favorite === likes.owner`, for the partner `favorite === likes.partner` — so the same payload has a different `favorite` for each viewer while `likes` is identical. Toggling changes only the caller's like. See §4.27b.

### `TripSummary`, `TripDetail`, `TripImage`
`imageCount` counts photos **and** videos; `videoCount` says how many of them are videos (`media.mime` starts with `video/`). `firstTakenAt` / `lastTakenAt` are the earliest / latest `takenAt` among the trip's dated items (photos or videos; undated items are ignored; both `null` when nothing is dated) — the trip's **time window** (`MM/YY - MM/YY` or `MM/YY` in the UI). `TripImage.media.thumbUrl` is the webp thumbnail or video poster; for a video `media.fullUrl` streams the original video. `TripImage.likes` says who likes the item (`{ "owner": boolean, "partner": boolean }`); `TripImage.favorite` is the **caller's own** like (owner → `likes.owner`, partner → `likes.partner`; see §4.35).
```json
// TripSummary (GET /trips, list items)
{ "id": "trip_…", "title": "Lisbon weekend", "kind": "duo", "createdBy": "owner",
  "imageCount": 7, "videoCount": 1, "locatedCount": 6,
  "firstTakenAt": "2026-07-01T09:00:00.000Z", "lastTakenAt": "2026-09-15T17:00:00.000Z",
  "coverThumbUrl": "/api/v1/media/med_…?variant=thumb", "coverFullUrl": "/api/v1/media/med_…",
  "notesPreview": "Sun, tiles and too many pastéis. Day 1: Belém …",
  "createdAt": "2026-12-26T23:58:00.000Z", "updatedAt": "2026-12-27T00:02:11.000Z",
  "canEdit": true }

// TripDetail (GET/POST/PATCH /trips…): the summary + the full notes + images oldest taken first (unknown dates last)
{ "id": "trip_…", "title": "…", "kind": "personal", "createdBy": "partner", "imageCount": 1, "locatedCount": 1,
  "coverThumbUrl": "…", "coverFullUrl": "…", "notesPreview": "…", "createdAt": "…", "updatedAt": "…",
  "canEdit": false,
  "notes": "Four days of silence, one very loud frog.\n…",
  "images": [
    { "id": "timg_…", "tripId": "trip_…",
      "media": { "id": "med_…", "width": 2560, "height": 1920, "mime": "image/jpeg", "sizeBytes": 312345,
                 "thumbUrl": "/api/v1/media/med_…?variant=thumb", "fullUrl": "/api/v1/media/med_…",
                 "originalUrl": "/api/v1/media/med_…?variant=original" },
      "addedBy": "partner", "takenAt": "2026-07-10T09:00:00.000Z", "createdAt": "2026-12-27T00:01:00.000Z",
      "favorite": false,
      "likes": { "owner": false, "partner": false },
      "location": { "lat": 46.2044, "lon": 6.1432, "accuracyM": null, "source": "exif" } }
    // location is null when the photo has no EXIF GPS (or location saving was off); takenAt is null when the image has no date
  ] }
```
- `kind`: `"personal"` (owned by its creator only) or `"duo"` (owned by both people). `canEdit` = the caller owns the trip: personal → `createdBy` is the caller; duo → always true for signed-in members. Owners can edit name + notes, add/remove photos and delete the trip; the other person can view everything but every write returns `403 forbidden`.
- `notes` is returned in full with no length limit and line breaks preserved. `notesPreview` is the first ~160 characters with whitespace collapsed.
- `images` are ordered oldest first (`created_at`, insertion order). `location` is `null` for photos added without one; `source: "exif"` comes from GPS tags (`accuracyM` null), `source: "device"` from the uploader's position at upload time.

---

## 3. Endpoint index

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| GET | `/health` | — | — | Liveness check + the build the server is running (`version`, `commit`, `buildId`) |
| GET | `/version` | ✓ | any | What the server is running (version, commit, subject, build time, `buildId`) vs the git checkout on the server (`rebuildNeeded`) |
| POST | `/auth/redeem` | — | — | Redeem invite code → device + session cookie (person invite: once ever; device link: adds a device, no rename) |
| GET | `/auth/invite?code=` | — | — | Preview whether a link is a `person` invite or a `device` link (for the join page) |
| GET | `/auth/state` | — | — | Fresh-install check `{ firstAccountAvailable }` (drives `/join`; no names or counts) |
| POST | `/auth/first-account` | — | — | Fresh install only: create user one (`owner`) with name + device, and return a 24 h `person` invite link for user two |
| POST | `/auth/logout` | ✓ | any | Revoke current session, clear cookie |
| GET | `/me` | ✓ | any | Bootstrap payload for the PWA (includes `partner.claimed`) |
| PATCH | `/me` | ✓ | any | Change own `displayName`, `historyMapLimit`, `tripPhotoOrder`, `includeTripMediaInTimeline`, `timelineWindow`, `timelineStep` and/or `accentColor` |
| GET | `/invites` | ✓ | any | List invites without codes (owner: all; partner: her account's) |
| POST | `/invites` | ✓ | any | Mint an invite: device link for the caller's own account, or a person invite for the other person while they have never joined |
| GET | `/devices` | ✓ | any | Devices, push counts, presence, push health (owner: all devices; partner: her own) |
| DELETE | `/devices/{id}` | ✓ | owner or own | Revoke device (sessions + subscriptions): owner any device, partner her own |
| POST | `/push/subscriptions` | ✓ | any | Register/refresh this browser's Web Push subscription |
| DELETE | `/push/subscriptions` | ✓ | any | Remove a subscription (on unsubscribe / disable) |
| POST | `/push/test` | ✓ | any | Send a test notification to caller's subscriptions |
| GET | `/messages` | ✓ | any | Sync/list the shared thread (`after`, `before`, `limit`) + caller's unread count |
| POST | `/messages` | ✓ | any | Create a message (`silent`, `notify`, `picture`, `drawing`; idempotent) |
| GET | `/messages/{seq}` | ✓ | any | Single message |
| POST | `/messages/read` | ✓ | any | Mark the other person's messages up to `upTo` as read (high-water mark) |
| DELETE | `/messages/{seq}` | ✓ | any | Delete message (+ media if unreferenced) — either person can delete any message |
| GET | `/history/photos` | ✓ | any | Picture **and drawing** history for the timeline + located pictures for the map (`before`, `limit`, `likedBy=me\|other\|both` for per-person like filters; legacy `favorite=1` = `likedBy=me`) |
| GET | `/history/trips` | ✓ | any | Trip photos & videos for the timeline (all trips, newest taken first, trip title/kind, `likes` + caller's `favorite`; keyset `limit` 1–200 default 50, `before` cursor, `likedBy=me\|other\|both`; returns `{ items, hasMore, nextCursor }`; merged by day when `includeTripMediaInTimeline` is on — default ON) |
| PATCH | `/messages/{seq}/favorite` | ✓ | any | Like / unlike a picture or drawing **for the caller** `{ favorite: boolean }` → `{ message }` (per-person like; notes/notifications → 400) |
| POST | `/media` | ✓ | any | Upload an image (`file`) → normalised **JPEG** master + WebP thumb (duplicate → `409 duplicate_media` with `uploadedBy`), or a trip video (`file` + `poster`) → original video bytes + WebP poster media |
| GET | `/media/{id}` | ✓ | any signed-in member | Fetch `full` (default: WebP derivative ≤ 1200 px for pictures, cached after > 2 hits/day for 5 days sliding; video stream with HTTP Range `206`/`416` for videos), `thumb` (WebP) or `original` (stored JPEG / legacy WebP / original video) |
| GET | `/status` | ✓ | any | `{ self, other }` status cards + caller's unread count (`self` raw, `other` filtered by their sharing) — also the source of both latest spots for the Home/Map distance |
| GET | `/countdown` | ✓ | any | The pair's shared countdown `{ countdown: Countdown \| null, serverTime }` |
| PUT | `/countdown` | ✓ | any | Set or edit the countdown `{ targetAt: ISO, label?: string }` → `{ countdown, serverTime }` (future, ≤ 10 years; either person; keeps `createdAt`, updates `setBy`) |
| DELETE | `/countdown` | ✓ | any | Clear the countdown for both people (`204`, idempotent) |
| GET | `/spicy/key` | ✓ | any | Public Spicy key material: `{ key: SpicyKeyInfo \| null }` (KDF params + wrapped CEK only — never a password or decryption key) |
| PUT | `/spicy/key` | ✓ | any | Set / change the master key material `{ kdf?, iterations, salt, wrappedCek }` → `{ key }` (keeps `keyId`/`createdAt` on a password change) |
| GET | `/spicy/items` | ✓ | any | Encrypted Spicy pictures, newest first, keyset paged (`limit`, `before`), with both people's `likes` + caller's `favorite`; `likedBy=me\|other\|both` filters (legacy `favorite=1` = `me`) — metadata only |
| POST | `/spicy/items` | ✓ | any | Upload one encrypted picture (multipart `full`, `thumb`, `meta` ciphertext) → `201 { item }` |
| PATCH | `/spicy/items/{id}/favorite` | ✓ | any | Flame / unflame a Spicy picture **for the caller** `{ favorite: boolean }` → `{ item }` (per-person like, like History) |
| DELETE | `/spicy/items/{id}` | ✓ | any | Delete one Spicy picture + its 3 ciphertext files |
| GET | `/spicy/items/{id}/{part}` | ✓ | any | Fetch ciphertext part `full` / `thumb` / `meta` (octet-stream, attachment, no-store, nosniff) |
| GET | `/spicy/notes` | ✓ | any | All shared Spicy notes, newest first (still ciphertext `body`) |
| POST | `/spicy/notes` | ✓ | any | Create a note from its encrypted `body` → `201 { note }` |
| PATCH | `/spicy/notes/{id}` | ✓ | any | Replace a note's encrypted `body` (either person) → `{ note }` |
| DELETE | `/spicy/notes/{id}` | ✓ | any | Delete a shared Spicy note |
| DELETE | `/spicy` | ✓ | any | Erase everything in Spicy for both people: items + files, notes, key material → `{ removed: { items, notes, key } }` |
| PATCH | `/settings/sharing` | ✓ | any (own) | Update the caller's own sharing switches (both people share with each other) |
| DELETE | `/telemetry/locations` | ✓ | any (own) | Delete the caller's own location history |
| POST | `/telemetry/locations` | ✓ | any (own) | Batch upload the caller's own location samples (only the latest spot is shown) |
| POST | `/telemetry/request` | ✓ | any | Ask the other person for a fresh location (sends them a "… has requested a location update" notification) |
| POST | `/telemetry/heart-rate` | ✓ | owner | Add a manual HR sample (COROS slot; UI hidden) |
| POST | `/devices/self/heartbeat` | ✓ | any | Presence + battery for either person; returns the caller's own sharing settings |
| POST | `/admin/reset` | ✓ | owner | Move the data directory into a backup set, then bootstrap a fresh install (all sessions end, cookie cleared) |
| GET | `/trips` | ✓ | any | List every trip **chronologically, newest on top, oldest at the bottom** (by `lastTakenAt`; trips without dated items fall back to `createdAt`, ties by creation): summary + counts + time window (`firstTakenAt`/`lastTakenAt`) + cover + `notesPreview` + `canEdit` |
| POST | `/trips` | ✓ | any | Create a trip `{ title, kind: "personal"\|"duo", notes? }` → `{ trip }` (caller becomes creator/owner) |
| GET | `/trips/{id}` | ✓ | any | One trip with `notes` (full, unlimited), `images` oldest taken first (unknown dates last), the time window (`firstTakenAt`/`lastTakenAt`) + `canEdit` |
| PATCH | `/trips/{id}` | ✓ | owner(s) | Edit `title` and/or `notes` (no length limit); `403` for the non-creator on a personal trip |
| DELETE | `/trips/{id}` | ✓ | owner(s) | Delete the trip, its photos + unreferenced media files |
| POST | `/trips/{id}/images` | ✓ | owner(s) | Add a photo to a trip `{ mediaId, location?, takenAt? }` — location EXIF-only (`source: "exif"`), `takenAt` from the image (personal → creator only; duo → both) |
| DELETE | `/trips/{id}/images/{imageId}` | ✓ | owner(s) | Remove one photo from a trip (+ media files when unreferenced) |
| PATCH | `/trips/{id}/images/{imageId}/favorite` | ✓ | any | Like / unlike a trip photo or video **for the caller** `{ favorite: boolean }` → `{ image }` (per-person like; works on personal trips too) |

---

## 4. Endpoint details

### 4.1 `GET /health` (public)
`200 { "status": "ok", "time": "2026-12-25T18:00:00.000Z", "version": "0.1.1", "commit": "1fb8fa7", "buildId": "my526ttl" }`. No DB details, no uptime. `version` is the `package.json` version baked in at build time (the pre-commit hook bumps its patch part on every commit), `commit` is the short git commit the build was made from (`""` when built without git) and `buildId` is a unique id per build shared by the client bundle, the server and the service worker. The open app polls this endpoint to notice a new deployment.

### 4.1a `GET /version` (any signed-in member)
What the server is running next to what the checkout on the server is at — powers Settings → Version and the "new version" prompt:

```json
{
  "running": {
    "version": "0.1.1",
    "commit": "1fb8fa7",
    "commitSubject": "feat(history): show drawings on the timeline like pictures",
    "commitDate": "2026-12-27T00:19:15+01:00",
    "builtAt": "2026-12-26T23:34:18.536Z",
    "buildId": "my523emi",
    "dirty": false
  },
  "checkout": { "commit": "f05ec5e", "commitSubject": "chore: bump", "commitDate": "2026-12-26T23:36:00+01:00" },
  "rebuildNeeded": true
}
```

- `running` is baked into the server build (`APP_BUILD`; `dirty` = built from a checkout with uncommitted tracked changes).
- `checkout` is `git log -1` in the server's working directory (`null` when the server does not run from a git checkout or git is unavailable). `git` is looked up on `PATH` first, then at the standard Git for Windows paths.
- `rebuildNeeded` is `true` when `checkout.commit` differs from `running.commit` — e.g. `git pull` + service restart without re-running the build / `./install.sh`.
- The client compares `running.buildId` with the `buildId` baked into its own bundle: equal → this app is up to date; different → the server has a newer build and the app offers **Reload**.

### 4.2 `POST /auth/redeem`
Request: `{ "code": "<url-code>", "deviceName": "Her iPhone", "platform": "ios", "displayName": "Sam" }` (`deviceName` 1–60 trimmed; `platform` ∈ `ios|android|other`, optional — default from UA; `displayName` optional 1–40, updates the joining user's display name — this is how she sets what he'll see on notifications).
Behaviour: hash code → look up invite (with its `kind`) in a `BEGIN IMMEDIATE` transaction → verify `used_at IS NULL`, `expires_at > now`, the role's user exists → depending on `kind`:
- **`person`** (first join, once ever): if `users.claimed_at` is already set → `409 already_claimed` ("Ask them for a device link…"). Otherwise set `claimed_at = now`, and if `displayName` was sent, update `display_name` (the joining person picks their own name; the invite creator can never set it).
- **`device`** (adds a device to an existing account): **never** changes `display_name` — a `displayName` in the request is ignored. If the account was somehow unclaimed (a CLI device link redeemed before any person invite), `claimed_at` is set to now and the existing name is kept.
Then: mark used → insert device → insert session (id = SHA-256 of the token, `expires_at = 0` = never expires) → set cookie.
`200 { "user": User, "device": { "id", "name", "platform" }, "kind": "person" | "device" }` + `Set-Cookie: __Host-session=…; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=34560000` (400 days; dev/test cookie is named `session` without `Secure`; the DB stores only the SHA-256 of the token). Sessions never expire; whenever a session has not been used for a day, the next response re-issues the cookie with a fresh `Max-Age`.
Errors: `400 invite_invalid`, `410 invite_expired`, `410 invite_used`, `409 already_claimed`, `400 validation_error`, `429 rate_limited`.

**Preview — `GET /auth/invite?code=<url-code>` (public, 60 / hour / IP):** `200 { "kind": "person" | "device", "role": "owner" | "partner", "expiresAt": "…" }`; same errors as redeem (`400 invite_invalid`, `410 invite_used`, `410 invite_expired`). Reveals nothing about names or codes; the join page uses it to show "You've got an invite." (person, with the optional name field) vs "Add this device." (device link, no name field; the button reads "Add this device").

### 4.2a `GET /auth/state` (public, 120 / hour / IP)
`200 { "firstAccountAvailable": boolean }` — `true` only while **both** accounts are unclaimed (fresh install or just reset). The `/join` page calls it on mount: `true` → the "You're first. This is your account." setup form; `false` → the invite-link form. Reveals nothing else (no names, counts or whether the person is online).

### 4.2b `POST /auth/first-account` (public; fresh install only, 5 / hour / IP)
Request: `{ "displayName": "Alex", "deviceName": "Pixel 9", "platform": "android" }` (`displayName` 1–40 trimmed, required; `deviceName` 1–60 trimmed; `platform` ∈ `ios|android|other`, optional — default from UA). Behaviour (one `BEGIN IMMEDIATE` transaction): ensure the two account rows exist → re-read both → if **either** is claimed → `409 already_claimed` ("This install already has its first account…") → otherwise set `usr_owner.display_name = displayName` and `claimed_at = now`, insert the device + a never-expiring session, and mint a 24-hour single-use `person` invite for `usr_partner` (a newer link replaces older unused partner invites). `201 { "user": { id: "usr_owner", role: "owner", displayName }, "device": { id, name, platform }, "invite": { "id", "url", "expiresAt", "role": "partner", "kind": "person" } }` + session cookie (`invite.id` = the `invites.id` row id, not a secret; the client uses it to match the link it holds with `partner.invite`). The raw code is only in `invite.url` (shown once); only its SHA-256 is stored. Errors: `409 already_claimed`, `400 validation_error`, `429 rate_limited`. The admin CLI `npm run invite -- --role owner` stays available as an alternative bootstrap/recovery path (the first-account endpoint is then refused because the owner is claimed).

### 4.3 `POST /auth/logout`
Revokes the current session (`revoked_at = now`), clears the cookie. `204`.

### 4.4 `GET /me`
Returns `Me` (§2). Also updates `devices.last_seen_at` opportunistically (throttled).

### 4.5 `PATCH /me` (any role)
Request (any subset, at least one): `{ "displayName": "Alex", "historyMapLimit": 30, "tripPhotoOrder": "newest", "includeTripMediaInTimeline": true, "timelineWindow": 50, "timelineStep": 25, "spicyLockMinutes": 3, "accentColor": "#b18cff" }` — `displayName` 1–40 chars trimmed; `historyMapLimit` integer 1–100 (how many of the newest located pictures the caller's History map shows); `tripPhotoOrder` `"oldest"` or `"newest"` (order of days and photos on the trip photo wall); `includeTripMediaInTimeline` boolean (also merge trip photos & videos into the History timeline, default true); `timelineWindow` integer 10–200 (max tiles rendered at once in the timeline and trip walls, default 50); `timelineStep` integer 5–100 (tiles loaded/unloaded per scroll, default 25); `spicyLockMinutes` integer 0–60 (minutes the unlocked Spicy section survives leaving it or switching apps before the code is asked again; default 3, 0 = immediate; stored clamped); `accentColor` `#rrggbb` (this person's colour, stored lowercase; invalid → `400 validation_error`). `200 { "user": User, "config": MeConfig }` (`user.accentColor` reflects the new colour). Only the caller's own profile/config changes.

### 4.6 `GET /invites` (any role)
```json
{ "invites": [ { "id": "inv_…", "role": "partner", "kind": "person", "createdAt": "…", "expiresAt": "…", "usedAt": null, "usedByDevice": null } ] }
```
Codes are never retrievable again. The **owner** sees every invite (both accounts); the **partner** sees only invites for her account (`role = partner`: her person invite history + her device links). Newest first, max 50. `kind` is `person` (claims an account once ever) or `device` (adds a device).

### 4.7 `POST /invites` (any role)
Request: `{ "role": "owner" | "partner" (optional), "kind": "person" | "device" (optional), "expiresInHours": 24 }` (`expiresInHours` 1–168, default 24). Defaults: `role` = caller's role; `kind` = `device` when `role` is the caller's role, `person` when it is the other role. The pair is locked to two people, ever:
- **`device`** — adds one device to an existing account. In-app callers may only create device links for **their own** role (`role` = caller's role); asking for the other role with `kind: "device"` → `403 forbidden`. Device links never rename (see §4.2).
- **`person`** — invites the **other** person (the only other role) for their first and only join. Allowed only while that account has never been claimed (`users.claimed_at IS NULL`); afterwards → `409 already_claimed` ("<name> has already joined. You can only create links to add devices to your own account."). Requesting a person invite for your own role → `400 validation_error`. Creating a new person invite deletes older unused person invites for that role, so only one live link exists.
`201 { "id": "inv_…", "code": "<raw code, shown once>", "url": "https://annoy.example.com/join/<code>", "role": "partner", "kind": "person", "expiresAt": "…" }`.
Examples: `POST /invites {}` → device link for the caller; `POST /invites { "kind": "device" }` → same; owner `POST /invites { "role": "partner" }` → person invite while the partner is unclaimed, else `409 already_claimed`. Rate limit: 10 / hour / user.
The server CLI (`npm run invite -- --role owner|partner [--kind person|device]`) is the admin escape hatch: by default it picks `person` while the account is unclaimed and `device` afterwards (for **either** account — e.g. to recover a lost phone); an explicit `--kind person` on a claimed account exits with an error.

### 4.8 `GET /devices` (any role)
```json
{ "devices": [
  { "id": "dev_…", "userRole": "owner", "name": "My Pixel", "platform": "android", "createdAt": "…", "lastSeenAt": "…", "appState": "foreground",
    "batteryPct": 78, "pushSubscriptions": 1, "pushHealthy": true, "pushLastError": null },
  { "id": "dev_…", "userRole": "partner", "name": "Her iPhone", "platform": "ios", "createdAt": "…", "lastSeenAt": "…", "appState": "foreground",
    "batteryPct": null, "pushSubscriptions": 0, "pushHealthy": false, "pushLastError": null }
] }
```
`pushHealthy` = ≥ 1 enabled subscription with `failure_count = 0`. The **owner** (server admin) gets every device; the **partner** gets only her own devices. Used by Settings → Devices & notifications (owner) and Settings → Your devices (partner).

### 4.9 `DELETE /devices/{id}` (owner or the device's own user)
Deletes the device row (cascades sessions, push subscriptions, queued jobs, owner location samples from that device). `204`. The owner may delete any device; the partner may delete only her own devices (another account's device → `404`). If it was the caller's current device, the cookie is cleared too.

### 4.10 `POST /push/subscriptions`
Request:
```json
{ "endpoint": "https://fcm.googleapis.com/fcm/send/…", "keys": { "p256dh": "B…", "auth": "…" }, "platform": "android" }
```
Validation: `endpoint` is `https:` URL ≤ 2048 chars; `p256dh` base64url ≤ 200 chars; `auth` base64url ≤ 64 chars. Upsert on `endpoint` (reassign to caller's current device, update keys, clear `disabled_at`/`failure_count`).
`201 { "id": "ps_…", "reactivated": false, "previousDisabledReason": null }`. `reactivated` is true when the stored row had been disabled (e.g. `gone` after a 404/410 from the push service, or `too_many_failures`); `previousDisabledReason` carries that old reason. The client uses `previousDisabledReason === "gone"` as the signal that the browser is still handing out a dead endpoint, and unsubscribes/resubscribes once to get a fresh one (v0.3.13).

### 4.11 `DELETE /push/subscriptions`
Request: `{ "endpoint": "…" }`. Only deletes a subscription belonging to the caller. `204` (also `204` if already gone).

### 4.12 `POST /push/test` (any role)
Sends `{ v: 1, type: "test" }` to all of the caller's non-disabled subscriptions right now (synchronous, 10 s timeout). `200 { "sent": 1, "failed": 0, "errors": [] }`. Errors are short codes (`gone`, `timeout`, `unauthorized`, `server_error`, `network_error`).

### 4.13 `GET /messages`
Query: `after` (integer seq, exclusive, for live sync) · `before` (optional seq, exclusive, for paging older) · `limit` (1–100, default 50). Never combine `after` and `before`. Three modes:

| Query | Returns |
|---|---|
| neither `after` nor `before` | the **newest** `limit` messages (ascending within the page) — used for the first screen load |
| `after=<seq>` | the next `limit` messages with `seq > after` (ascending) — used by the visible-tab sync loop, repeating while `hasMore` |
| `before=<seq>` | the `limit` messages just older than `seq` (ascending) — the "Load older" button |

Scope: **the thread is shared** — both roles see every message from both senders (reciprocal chat). The only role difference is the unread count, which is always computed for the caller.
Response:
```json
{ "messages": [ Message, … ], "hasMore": false, "latestSeq": 42, "unreadCount": 3, "serverTime": "…" }
```
- `messages` ascending by `seq`, newest page last.
- `hasMore` = more rows exist after the last returned row (for `after` paging) / before the first (for `before` paging).
- `unreadCount` = messages from the other person with `readAt === null` for the **caller** (meaningful for both roles).
- Sync loop: start with `after = lastSeq seen`; repeat while `hasMore`.

### 4.14 `POST /messages`
Request:
```json
{ "clientId": "uuid", "kind": "notify", "body": "thinking of you 🙃", "preview": true }
{ "clientId": "uuid", "kind": "picture", "mediaId": "med_…", "body": "look at this dog", "preview": false, "location": { "lat": 48.85, "lon": 2.35, "accuracyM": null, "source": "exif" } }
{ "clientId": "uuid", "kind": "silent", "body": "no rush, just saying hi" }
```
Rules:
- **Any signed-in role** may create any kind; `sender` is taken from the session, never from the payload.
- `kind ∈ silent | notify | picture | drawing`. `drawing` is **enabled** (`GET /me` → `config.drawingEnabled: true`) and follows the same rules as `picture` (the client exports a 1024×1024 PNG, which the media pipeline stores as WebP).
- `silent`/`notify`: `body` required (1–2000 trimmed), `mediaId` forbidden, `preview` forced `false` for `silent`.
- `picture`/`drawing`: `mediaId` required and must be an existing media row, not yet attached to another message, uploaded by the caller (the owner may also attach any unattached upload); `body` optional caption ≤ 500; `preview` default `true`.
- `location` (optional, `null` allowed): **only** on `kind: "picture"`; `{ lat, lon, accuracyM?, source }` with `source ∈ exif | device`, `lat ∈ [-90, 90]`, `lon ∈ [-180, 180]`, `accuracyM` 0…1 000 000 or null. Sending `location` on `silent`, `notify` or `drawing` → `400 validation_error` ("Only pictures can carry a location."). The stored value is returned as `message.location`; omitting it stores `null`. The server never derives a location itself — the client decides (EXIF GPS first, device fallback, or nothing when the toggle is off).
- Transaction: insert message; for non-`silent`, insert `pending` push jobs for every enabled subscription of the **recipient** (the other user: partner → owner, owner → partner — registering an ntfy pseudo-subscription in future goes through the same fan-out); prune old text interactions beyond `MESSAGE_RETENTION_COUNT` (only the newest N `silent`/`notify` rows survive; `picture`/`drawing` rows are never touched); commit. So after sending, the thread simply no longer contains text interactions older than the newest N.
- Response: `201 { "message": Message }`; a replay of a `clientId` whose text row was already pruned (older than the retention window) is treated as a new message. Replay of same `clientId` by same sender → `200` with existing message (including any replay with a different `location` — the original message wins); a `clientId` already used by the other sender → `409`.
- Push failures never affect this response.

### 4.15 `GET /messages/{seq}`
`200 { "message": Message }` for any signed-in member (the thread is shared); `404` if the seq does not exist.

### 4.16 `POST /messages/read` (any role)
Request: `{ "upTo": 42 }`. Sets `read_at = now` where `sender_id != caller AND read_at IS NULL AND seq ≤ upTo`. `200 { "unreadCount": 1 }` (the caller's remaining unread count).
This is a **high-water mark**: opening message 42 also marks any older unread messages from the other person as read, and calling it again with an older `upTo` never un-reads newer ones. Opening your own message is a no-op. Home and History call it with the opened message's `seq`; "Mark all read" calls it with the newest `seq`.

### 4.17 `DELETE /messages/{seq}`
Any signed-in member — the thread is shared by the pair and both people have the same delete control (either of you can delete any message). Deletes the message (cascades queued jobs) and, for media messages, deletes media files + row if unreferenced; also removes it from History. `204`; `404` if not found.

### 4.18 `POST /media`
`multipart/form-data`. Any signed-in role. The kind is sniffed from the `file` bytes, never trusted from the client's content type.

**Images** — one field `file` (≤ 12 MB; the client re-attaches the original file's EXIF to the JPEG it uploads). Pipeline: size check → sniff magic bytes (JPEG `FF D8 FF`, PNG `89 50 4E 47`, WebP `RIFF….WEBP`; **no SVG, no GIF, no HEIC**) → `sharp` decode with `limitInputPixels` (25 MP) → auto-rotate from EXIF → resize long edge ≤ 2560 (`fit: inside`, `withoutEnlargement`) → flatten transparency onto white → **`keepExif()`** → encode **JPEG (quality 85)** as the stored master and a **WebP thumb** (480 px, quality 75, metadata stripped). EXIF is therefore kept on `<key>-full.jpg`: sharp rewrites Orientation to 1 and updates ImageWidth/ImageLength + ExifImageWidth/Height for the resized image, while GPS tags, capture dates, camera make/model, lens and other tags stay. → **duplicate check:** `sha256` of the normalised JPEG **with its APP1 Exif segment stripped** (`stripJpegExifSegments`) is looked up among existing image media (pair-wide); if found → `409 duplicate_media` with `details: { mediaId, uploadedBy: [{ role, displayName }] }` and nothing is written → otherwise write `<key>-full.jpg` + `<key>-thumb.webp` atomically and insert the `media` row (`mime: "image/jpeg"`). The server never parses GPS itself: the photo's metadata (geotag + capture date-time) is read **on the phone** from the original file before conversion (see 05 §7), reported in the UI ("Read on this phone"), and sent to the server as **separate JSON fields** on the message/trip-image request (`location`; plus `takenAt` for trips) — independent of whether EXIF survives inside the uploaded bytes. On iOS the system photo picker can strip GPS before the page receives the file (library picks need Options → Include Location on iOS 17+; in-app camera captures are stripped by iOS); the client then reports "Geotag: not in this file" and sends no EXIF location, while the date-time is still read when present. The uploaded EXIF is stripped when the location switch is OFF (and the JSON location is omitted), and stored on the message/trip row when ON.

**Trip videos** — field `file` (≤ 90 MB) + required field `poster` (a JPEG/PNG/WebP frame ≤ 4 MB generated from the video in the browser). `file` must be MP4 (`ftyp` with a non-audio brand), QuickTime MOV (`ftyp` major brand `qt  `) or WebM (EBML header + `webm` DocType) by magic bytes — M4A audio, Matroska `.mkv`, SVG/HTML and everything else → `415`. The browser compresses every video to the 1080p/FHD box (≤ 1920×1080, bitrate/byte-budget capped, MP4/WebM) before uploading; the server does **not** transcode or re-mux (no ffmpeg): the uploaded (compressed) video bytes are stored untouched (`<key>-full.mp4|mov|webm`, `size_bytes` = video length, `sha256` = hash of the video); the poster is re-encoded with `sharp` to WebP ≤ 1280 px (`<key>-thumb.webp`) and is the tile/pin/poster image. `mime` is `video/mp4` | `video/quicktime` | `video/webm`; `width`/`height` are the poster's. H.264/VP8/VP9/AV1 in those containers plays in all modern browsers; HEVC (iPhone `.mov`) only plays where the browser decodes it (Safari yes, many Chrome/Firefox builds no — the browser rejects undecodable videos with a clear message when generating the poster).

`201 { "media": { "id": "med_…", "width": 2048, "height": 1536, "mime": "image/jpeg", "sizeBytes": 312345, "thumbUrl": "/api/v1/media/med_…?variant=thumb", "fullUrl": "/api/v1/media/med_…", "originalUrl": "/api/v1/media/med_…?variant=original" } }` (for a video: `mime: "video/mp4"`, `sizeBytes` = video bytes, `thumbUrl` = `?variant=thumb` poster, `fullUrl` = the video stream, `originalUrl` = the same stream).
Errors: `400 validation_error` (video without poster / no file), `409 duplicate_media` (same normalised picture already uploaded — `details.uploadedBy` names who uploaded it before), `413 payload_too_large` (image > 12 MB, video > 90 MB, poster > 4 MB), `413 request_too_large` (the multipart body exceeded adapter-node's `BODY_SIZE_LIMIT`; message names the limit and `details.limitBytes` carries it — the same clean 413 is returned by `POST /chat/blobs`, `POST /spicy/items` and `POST /stickers` instead of a misleading 400 multipart error), `415 unsupported_media_type`, `422 image_unprocessable` (corrupt image or poster), `429 rate_limited`.

### 4.19 `GET /media/{id}?variant=full|thumb|original`
Auth: any signed-in member of the pair (owner's pictures appear in the partner's History, so media access is pair-wide); anonymous → `401`, unknown id → `404`. `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, max-age=86400, immutable`, `ETag`, `304` on `If-None-Match`. Default `variant=full`.
- **Pictures, default `variant=full`:** a **WebP derivative** with long edge ≤ `MEDIA_DERIVATIVE_MAX_EDGE` (default 1200 px) built on the fly from the stored JPEG and built with `keepExif()` (so GPS tags, dates and camera info travel with the displayed/served file too) — `Content-Type: image/webp`, `ETag: "<sha256-prefix>-w<edge>"`, `X-Media-Cache: hit|miss`. Cache policy: the first `MEDIA_CACHE_HITS_PER_DAY` hits (default 2) of one UTC day are built on the fly; the next hit (3rd) writes the derivative to `DATA_DIR/cache/media/<storage_key>-w<edge>.webp` and keeps it for `MEDIA_CACHE_TTL_DAYS` (default 5 days); every hit served from the cache resets the expiry to a full TTL (`X-Media-Cache: hit`); after expiry the stale file is dropped and the hit count starts over. `ETag`/`304` are checked before doing any work.
- **Pictures, `variant=original`:** the stored master — `Content-Type: image/jpeg` carrying the EXIF (legacy rows: `image/webp`, no EXIF), used by **Save image** / downloads. Pictures stored on legacy rows (WebP master) also get a WebP derivative from their stored file.
- **Any `variant=thumb`:** the stored 480 px WebP thumbnail (`Content-Type: image/webp`), including the poster frame of a video.
- **Videos (`variant=full` or `variant=original` and `mime` is `video/*`):** `Content-Type` = the video mime; supports a single `Range: bytes=start-end` / `bytes=start-` / `bytes=-suffix` header → `206 Partial Content` with `Content-Range: bytes start-end/size`, `Content-Length`, `Accept-Ranges: bytes`; no range → `200` with the whole file streamed; an unsatisfiable or malformed/multi-range header → `416` with `Content-Range: bytes */size`. Byte-range streaming is required for Safari to play and seek videos. Bytes are streamed from disk (not buffered whole).

### 4.20 `GET /status` (any role)
For either person: `{ "self": PersonStatus (own, unfiltered), "other": PersonStatus (other person, filtered by their sharing settings, see §2), "unreadCount": 2, "serverTime": "…" }`.
`unreadCount` is the caller's own unread count. Both people's Home screens poll this every 30 s while visible (status card + live-map preview for the other person); the live map and Settings read `self` and `other` too. Also returns `429` under abuse.

### 4.21 `PATCH /settings/sharing` (any role — own settings only)
Request (any subset): `{ "locationEnabled": false, "shareBattery": true, "shareHeartRate": false }` (`shareHistory`/`historyHours` no longer exist — only the latest spot is shared on the live map; sending only those is a `400 validation_error`).
`200 SharingSettings` for the **caller**. Both people have their own row in `sharing_settings` and share with each other the same way. Turning `locationEnabled` off stops the server from returning the caller's location/battery/HR to the other person immediately and tells the caller's client (via heartbeat/POST responses) to stop sampling. Samples are **not** deleted by this switch (use `DELETE /telemetry/locations`); the other person's settings and data are never touched.

### 4.22 `DELETE /telemetry/locations` (any role — own history)
Deletes all `location_samples` where `user_id = caller`, increments the caller's `sharing_settings.telemetry_epoch` and bumps `updated_at`. `200 { "sharing": SharingSettings }` — the client stores the new `telemetryEpoch` and clears its unsent outbox immediately. Any upload still carrying the caller's old epoch is dropped whole by the server (see 4.23), so deleted history cannot be resurrected by a stale queue. The other person's samples and epoch are untouched.

### 4.23 `POST /telemetry/locations` (any role — own samples)
Request:
```json
{ "epoch": 0, "samples": [
  { "clientId": "uuid", "recordedAt": "2026-12-25T17:55:00.000Z", "lat": 47.322, "lon": 5.0415,
    "accuracyM": 8.0, "altitudeM": 245.0, "speedMps": null, "headingDeg": null }
] }
```
Both people upload their own samples (rows are keyed by the caller's `user_id` + device, and checked against the **caller's** sharing row / epoch). Validation: `epoch` required integer ≥ 0 (the latest `telemetryEpoch` the client learned from `/status.self.sharing`, a heartbeat response or a sharing PATCH/DELETE response); 1–500 samples; `lat ∈ [-90, 90]`, `lon ∈ [-180, 180]`, optional fields nullable with sane bounds; `recordedAt` more than 5 min in the future is clamped to now, older than 7 days is dropped per-sample; `clientId` non-empty ≤ 64.
If the caller's `locationEnabled = false`: `200 { "accepted": 0, "duplicates": 0, "dropped": <n>, "reason": "location_disabled" }` — the client clears its whole outbox.
If `epoch` ≠ the caller's current `telemetryEpoch`: `200 { "accepted": 0, "duplicates": 0, "dropped": <n>, "reason": "stale_epoch" }` — the client refreshes its epoch from the next heartbeat and clears the stale queue.
Else: `INSERT OR IGNORE` each; `200 { "accepted": 3, "duplicates": 0, "dropped": 0 }` (idempotent on `(device_id, client_id)`; the client removes the whole batch once the response arrives because accepted + duplicates + dropped = batch size).

### 4.24 `GET /telemetry/locations` — **removed** (2026-12-26)
Live-map location history (tracks) was dropped: the live map only shows the latest spot of each person (from `GET /status` → `self.location` / `other.location`). `GET /telemetry/locations` now returns `405 Method Not Allowed`. The `location_samples` table still stores the caller's uploaded samples (the newest one is the spot shown; `sampleCount24h` counts them; older ones are never exposed through the API).

### 4.25 `POST /telemetry/heart-rate` (owner)
Request: `{ "bpm": 68, "recordedAt": "2026-12-25T17:40:00.000Z", "source": "manual" }` (`bpm` integer 20–250; `recordedAt` defaults to now, ≤ 5 min future; `source` only `manual` accepted from clients). `201 { "sample": { "bpm": 68, "recordedAt": "…", "source": "manual" } }`. This is the slot the future COROS importer will also write to.

### 4.26 `POST /devices/self/heartbeat` (any role)
Request: `{ "appState": "foreground", "batteryPct": 78, "charging": false }` (`appState ∈ foreground|background`; battery fields optional and stored for **either** person's device — both share battery with each other).
Response: `200 { "serverTime": "…", "sharing": SharingSettings }` — the caller's **own** sharing settings.
Side effects: updates the caller's device `last_seen_at`, `app_state`, battery fields (if provided). For both people this is how the client notices its own sharing changes, so it doubles as the policy poll (every 60 s while visible). The partner's heartbeat never returns or changes the owner's settings.

### 4.27 `GET /history/photos` (any role)
Query: `before` (optional positive integer seq, exclusive, for older pages) · `limit` (1–200, default 100) · `likedBy=me|other|both` (optional per-person like filter relative to the caller: `me` = liked by the caller, `other` = liked by the other person, `both` = liked by both; legacy `favorite=1` aliases `likedBy=me`). Invalid `before`/`limit`/`likedBy` values → `400 validation_error`.
Returns every **picture and drawing** message from both senders (never `silent`/`notify`), newest first, each a full `Message` (media + `location` + read state + `likes` + caller's `favorite`):
```json
{ "photos": [ Message, … ], "hasMore": true }
```
- `hasMore` = more pictures or drawings exist with `seq < photos[last].seq`; the client pages with `?before=<last seq>` (paging spans both kinds). With `likedBy=…` both the list and `hasMore`/paging cover only items matching that like filter (the amount of that filter's items, not of all photos). `likes` is the same for both viewers; `favorite` is the caller's own like.
- Both roles receive the same list. No location is synthesized: pictures sent with the toggle off or without GPS/device position have `location: null` and appear only in the timeline, not on the map. Drawings (`kind: "drawing"`, media + optional caption) are included in `photos` just like pictures and always have `location: null`, so they show up in the timeline tiles but never on the map.
- The client builds the History timeline (square tiles **grouped by day**, pictures **and** drawings) and the History map from this endpoint. The timeline fetches `limit = timelineWindow` (default 50) first and then `limit = timelineStep` (default 25) per scroll/Show older (keyset `before=<last seq>`); only a window of `timelineWindow` tiles is rendered at a time. The map shows only the newest `Me.config.historyMapLimit` pictures with `location !== null` (pins + photo rail); opening the Map tab tops `photos` up to the newest 100 messages (older `before` pages) like before. Offline, it falls back to the cached `messages_cache` filtered to `kind === 'picture' || kind === 'drawing'`.

### 4.27a `GET /history/trips` (any role)
Query: `limit` (1–200, default **50**) · `before` (optional keyset cursor from a previous page's `nextCursor`, format `<sortMs>:<createdMs>:<timg_id>`; invalid → `400 validation_error`) · `likedBy=me|other|both` (optional per-person like filter relative to the caller: `me` = liked by the caller, `other` = liked by the other person, `both` = liked by both; legacy `favorite=1` aliases `likedBy=me`; any other value → `400 validation_error`). `200 { "items": TripHistoryItem[], "hasMore": boolean, "nextCursor": string | null }` — photos and videos added to any trip (all trips are visible to both people; personal trips included), newest first by `COALESCE(taken_at, created_at) DESC, created_at DESC, id DESC`; `nextCursor` is the cursor of the last returned item when `hasMore` is true, else `null`. Each item is a full `TripImage` (media, `location`, `takenAt`, `createdAt`, `likes`, caller's `favorite`, …) plus `tripTitle` and `tripKind`. Both the list and `hasMore`/`nextCursor` cover only items matching the active `likedBy` filter. The client fetches this when the caller's `Me.config.includeTripMediaInTimeline` is on (**default true**): `limit = timelineWindow` first, then `limit = timelineStep` with `before=cursor` as the user scrolls; each active like filter uses its own `likedBy=…` stream/paging. Items are merged into the History timeline and grouped by day — photos/drawings by send time (`createdAt`), trip items by `takenAt ?? createdAt`. The Map tab is not affected (it still shows located pictures only).

### 4.27b `PATCH /messages/{seq}/favorite` (any role)
Request: `{ "favorite": true }` or `{ "favorite": false }`. Likes / unlikes a **picture or drawing** message **for the signed-in caller only**: either person can like or unlike any picture/drawing (including the other person's), and doing so writes only their own timestamp column (`owner_favorited_at` or `partner_favorited_at`, migration 0010) — the other person's like is never changed. Re-liking an item the caller already likes keeps their original timestamp; unliking clears only the caller's column. `200 { "message": Message }` with `likes: { owner, partner }` (both people's state) and `favorite` = the caller's own like. Quiet notes and notifications cannot be liked → `400 validation_error`; unknown seq → `404 not_found`. Rate limit 600 / hour / user (shared `favorite:` bucket).

### 4.28 `POST /telemetry/request` (any role)
Lets a person ask the other for a fresh location ("Request update!" on the Live map). No request body needed. Pushes the hint `{ v: 1, type: "location_request", title: "Location request", body: "<requester> has requested a location update", tag: "location-request", url: "/" }` synchronously to the **other person's** enabled push subscriptions (not queued). The recipient's app takes a fresh location fix (and heartbeat) as soon as the push arrives while it is open, or when they tap the notification and open it (if their sharing is on; if paused, nothing is sent). Rate limit: 5 / minute / user (429 + `Retry-After`). Response: `200 { "sent": 1, "failed": 0, "errors": [] }` — `sent: 0, failed: 0` means the other person has no notifications on; `400 push_disabled` when VAPID/push is not configured on the server. The response never reveals more than counts/short error codes (`gone`, `timeout`, `unauthorized`, `server_error`, `network_error`).

### 4.29 `POST /admin/reset` (owner only)
Request: `{ "confirm": "RESET" }` (exact string, else `400 validation_error`). Owner guard → `403 forbidden` for the partner, `401` anonymous; rate limit 3 / hour / owner. Behaviour (synchronous, in-process): checkpoint + close the DB handle → create `${BACKUP_DIR}/reset-<timestamp>/` → move the whole `DATA_DIR` (`app.db`, `-wal`, `-shm`, `uploads/`, anything else) to `reset-…/data/` (same-volume rename, copy + delete across volumes) → write `manifest.json` (`counts` of the old DB, `mediaFiles`, `reason: "install-reset"`) → recreate `DATA_DIR` + fresh DB (all migrations) with two unclaimed placeholder accounts (`Me` / `Partner`) and default sharing rows. If the fresh install cannot be created the old data is moved back (rollback). The caller's session cookie is cleared; every existing session stops resolving (new database). `200 { "backupName", "backupPath", "counts", "mediaFiles" }` (`backupPath` relative to the working directory, e.g. `backups/reset-20261226-004942`). `.env` is never modified; reset sets are not pruned by `npm run backup`. On failure `500 reset_failed` with a readable message (data untouched or restored).

---

### 4.30 `GET /trips` (any role)
`200 { "trips": TripSummary[] }` — every trip of the pair, newest first (both people see personal and duo trips). No trip codes/secret data. `canEdit` is computed for the caller.

### 4.31 `POST /trips` (any role)
Request: `{ "title": "Lisbon weekend", "kind": "personal" | "duo", "notes": "…" }` (`title` 1–80 trimmed; `kind` required; `notes` optional string, **no length limit**). Inserts the trip with `created_by = caller` and returns `201 { "trip": TripDetail }` (with `canEdit: true`). Errors: `400 validation_error`. Rate limit 30 / hour / user.

### 4.32 `GET /trips/{id}` (any role)
`200 { "trip": TripDetail }` — full notes, the trip's time window (`firstTakenAt`/`lastTakenAt`) and photos oldest taken first (`takenAt` asc, photos with an unknown date last, ties by upload time). The cover is the latest-taken dated photo (falling back to the photo added last only when no photo has a date). `404 not_found` for unknown ids. Viewing is allowed for both people, whatever the kind.

### 4.33 `PATCH /trips/{id}` (owner(s) only)
Request (any subset, at least one): `{ "title"?: string, "notes"?: string }` — `notes` has **no length limit** and is stored verbatim (line breaks kept). Owner check: `kind = 'duo'` → either signed-in member; `personal` → only `created_by` (`403 forbidden` otherwise — "Only the creator of a personal trip can add photos or edit it."). `200 { "trip": TripDetail }`. Bumps `updated_at`. Errors: `400 validation_error`, `403 forbidden`, `404 not_found`. Rate limit 300 / hour / user.

### 4.34 `DELETE /trips/{id}` (owner(s) only)
Deletes the trip (cascades `trip_images`) and then deletes each photo's media files when nothing else references them. `204`. `403 forbidden` for the non-creator on a personal trip, `404 not_found` if unknown. Rate limit 300 / hour / user.

### 4.35 `POST /trips/{id}/images` (owner(s) only)
Request: `{ "mediaId": "med_…", "location"?: { lat, lon, accuracyM?, source: "exif" } | null, "takenAt"?: ISO-8601 date-time | null }`. **Metadata comes from the image itself:** `location` must have `source: "exif"` (a `"device"` location — the uploader's current position — is rejected with `400 validation_error`), and `takenAt` is when the photo was taken (the client reads the file's EXIF date, falling back to the file date; `null`/omitted = unknown). The media must be the caller's own upload from `POST /media` and not already attached to a message (`409 conflict` "already sent in a message") or to any trip (`409 conflict` "already in a trip"); another user's upload → `400 validation_error`; an unparseable `takenAt` → `400 validation_error`. The media may be a processed image or a trip video (videos never carry a location: `location` is omitted/null and they always count in "N images with no geo-tag"; `takenAt` for a video is the browser-read recording date or `null`). Personal trip → only the creator (`403 forbidden`); duo trip → both people. `201 { "image": TripImage }`; bumps the trip's `updated_at`. Rate limit 300 / hour / user.

Metadata note: `location` (EXIF GPS only) and `takenAt` are sent as separate JSON fields extracted by the phone from the original file before upload (`prepareTripImage`); the server does not re-read the uploaded image's EXIF. The Trips page shows a **"Read on this phone"** report for each added batch (count + per-file geotag coordinates / "no geotag" and date-time, including whether a missing EXIF date fell back to the file date), with an iOS picker tip when geotags are missing.

`PATCH /trips/{id}/images/{imageId}/favorite` (any signed-in member) — request `{ "favorite": true | false }`, response `200 { "image": TripImage }` with `likes: { owner, partner }` and `favorite` = the caller's own like: likes/unlikes one trip photo or video **for the signed-in caller only** (`owner_favorited_at` / `partner_favorited_at`, migration 0010 — the other person's like is never changed; re-liking keeps the caller's first timestamp). Any signed-in member may like/unlike any item of any trip for themselves (including a personal trip they don't own — it does not edit the trip's title, notes or photos). Unknown trip/image → `404 not_found`. Rate limit 600 / hour / user (shared `favorite:` bucket).

### 4.36 `DELETE /trips/{id}/images/{imageId}` (owner(s) only)
Removes the photo from the trip (owner(s): creator on a personal trip, either person on a duo trip), bumps `updated_at`, deletes the media row + files when no message or trip photo references them anymore. `204`. `403 forbidden` / `404 not_found`. Rate limit 300 / hour / user.

### 4.37 `GET / PUT / DELETE /countdown` (any signed-in member)
One shared "until we see each other again" countdown for the pair (migration `0011_countdown.sql`, single-row `countdown` table). Either person can read, set, edit or clear it — there is no per-person copy.

- **`GET /countdown`** → `200 { countdown: Countdown | null, serverTime }`. `countdown` is `null` when none is set. No side effects beyond the usual session touch.
- **`PUT /countdown`** (rate limit 120 / hour / user) — request `{ "targetAt": "2027-01-15T17:30:00.000Z", "label"?: "Next visit" }`. `targetAt` must be a valid ISO-8601 date-time with offset; `label` is optional, trimmed, max 60 characters (omitted or `""` = no label). Validation: invalid date → `400 validation_error` (`targetAt: …`), `targetAt <= now` → `400 validation_error` "Pick a time in the future.", more than 10 years ahead → `400 validation_error` "Pick a time within the next 10 years.". On success the row is upserted (`createdAt` of the first set is kept, `updatedAt = now`, `setBy` = caller's role) → `200 { countdown, serverTime }`.
- **`DELETE /countdown`** (rate limit 120 / hour / user) → `204`, idempotent; removes the row for both people.

The absolute instant is stored (`target_at` ms); the client does the calendar-aware breakdown (`countdownBetween` / `countdownDisplayUnits` in `src/lib/shared/countdown.ts`) and ticks against `serverTime` so both phones agree. The PWA polls `GET /countdown` with its `/status` + `/me` refresh (30 s while visible, on `online`) and caches the last value in IndexedDB (`kv 'countdown'`) for offline ticking.

### 4.38 `GET / PUT /spicy/key` (any signed-in member)
Public key material for the end-to-end encrypted Spicy section (migration `0012_spicy.sql`, single-row `spicy_key`). **No decryption key, master password or 6-digit code ever reaches this endpoint.**

- **`GET /spicy/key`** → `200 { key: SpicyKeyInfo | null }`. `null` when no master password has been set. Fields: `keyId`, `kdf` (`"PBKDF2-SHA-256"`), `iterations`, `salt`, `wrappedCek`, `setBy` role (or `null`), `createdAt`, `updatedAt`. The PWA caches this public object in IndexedDB so an offline device with a saved code still reaches its lock screen.
- **`PUT /spicy/key`** (rate limit 60 / hour / user) — request `{ "kdf"?: "PBKDF2-SHA-256", "iterations": 600000, "salt": "<base64 16–64 bytes>", "wrappedCek": "<base64 44–256 bytes>" }`. The device computed these from the master password (+ the current password when changing it): `iterations` must be an integer 100 000–2 000 000, `kdf` only `PBKDF2-SHA-256`, the base64 fields must be valid and within the byte bounds (`400 validation_error` otherwise). First call inserts the row with a fresh `keyId = sk_…` and `createdAt`; later calls update `kdf/iterations/salt/wrappedCek/setBy/updatedAt` and **keep `keyId` + `createdAt`** (the content key is unchanged — only the wrap changes). Either person can set/change it; server-side there is no way to verify the old password (the client verifies it locally before calling). → `200 { key: SpicyKeyInfo }`.

### 4.39 `GET /spicy/items` (any signed-in member)
List encrypted Spicy pictures newest first. Query: `limit` (integer 1–100, default 50; other values → `400 validation_error`), `before` (the `nextCursor` from the previous page; invalid → `400`), `likedBy=me|other|both` (timeline like filters: liked by the caller, by the other person, or by both people; anything else → `400 validation_error` `likedBy must be "me", "other" or "both".`; the legacy `favorite=1`/`true` is an alias for `me` when `likedBy` is absent). Keyset order `(created_at DESC, id DESC)`, cursor format `<createdAtMs>:<spi_id>`; filtering + cursor paging combine (a filtered page only contains matching pictures and `nextCursor` continues from the last returned one). Response `{ items: SpicyItem[], hasMore, nextCursor }`; each item has `id`, `addedBy` role, `createdAt`, `updatedAt`, `fullBytes`, `thumbBytes`, `metaBytes`, `favorite` (true when the signed-in caller flames it) and `likes: { owner, partner }` (both people's likes — metadata only) — **no captions, content, filenames or dimensions** (they live inside the encrypted `meta` blob). `nextCursor` is `null` when `hasMore` is false.

### 4.40 `POST /spicy/items` (any signed-in member; 240 / hour / user)
Upload one encrypted picture as `multipart/form-data` with three file fields produced on the device: `full` (encrypted full-size JPEG, 28 B–8 MiB), `thumb` (encrypted thumbnail, 28 B–1 MiB), `meta` (encrypted metadata JSON, 28 B–16 KiB). Missing fields → `400 validation_error` ("Send the encrypted fields \"full\", \"thumb\" and \"meta\"."); oversized → `413 payload_too_large`. The server generates `id = spi_…`, writes the three buffers **byte-for-byte** to `DATA_DIR/spicy/<id>-{full,thumb,meta}.bin` (atomic tmp+rename; files removed if the DB insert fails) and inserts the metadata row. It never sniffs magic bytes, decodes, resizes, hashes or logs the bytes. → `201 { item: SpicyItem }`.

### 4.41 `GET /spicy/items/{id}/{part}` and `DELETE /spicy/items/{id}` (any signed-in member)
- **GET** — `part` must be `full`, `thumb` or `meta` (anything else or an unknown/malformed id → `404 not_found`). Returns the stored ciphertext with `Content-Type: application/octet-stream`, `Content-Disposition: attachment`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff` and `Content-Length` (no Range, no ETag, no validator caching). The client fetches it with `fetch(..., { cache: 'no-store' })`, decrypts with the CEK and shows it via a `blob:` URL. Both people can read all Spicy items.
- **DELETE** (600 / hour / user) — deletes the row (404 when unknown) and all three files; either person can delete any item. → `204`.

### 4.42 `GET / POST /spicy/notes` (any signed-in member)
- **GET** → `200 { notes: SpicyNote[] }`, newest first (`created_at DESC, id DESC`), every note's `body` still ciphertext (base64). Fields: `id`, `addedBy` role, `body`, `createdAt`, `updatedAt`.
- **POST** (300 / hour / user) — request `{ "body": "<base64(IV ‖ ciphertext)>" }`, valid base64 decoding to 28 B–128 KiB (else `400 validation_error`). Stores it untouched and returns `201 { note }` with a fresh `id = spn_…` and timestamps. No push jobs or messages are created.

### 4.43 `PATCH / DELETE /spicy/notes/{id}` (any signed-in member; 300 / hour / user each)
- **PATCH** — request `{ "body": "…" }` (same validation as POST). Replaces the ciphertext + `updatedAt`; the original `addedBy` is kept. Either person can edit any note. Unknown/malformed id → `404 not_found`. → `200 { note }`.
- **DELETE** — removes the note (either person; unknown → `404`). → `204`.

### 4.44 `DELETE /spicy` (any signed-in member; 10 / hour / user)
Erases the whole Spicy section for both people after the app's explicit confirm dialog: deletes every `spicy_items` row + `DATA_DIR/spicy/` files, every `spicy_notes` row and the `spicy_key` row. → `200 { "removed": { "items": 2, "notes": 1, "key": true } }` (idempotent — zeros/false when nothing was there). A later setup generates a new `keyId`, which invalidates any device caches from before the reset.

### 4.45 `PATCH /spicy/items/{id}/favorite` (any signed-in member; 600 / hour / user)
Flame / unflame one Spicy picture for the signed-in caller: request `{ "favorite": true | false }` (`FavoritePatchSchema`; anything else → `400 validation_error`). Each person has their own like timestamp (`spicy_items.owner_favorited_at` / `partner_favorited_at`, migration `0014_spicy_likes.sql`), so either of you can like or unlike any Spicy picture without touching the other person's like; re-liking keeps that person's first like time, and `updated_at` + the ciphertext files are never touched. Unknown or malformed id → `404 not_found`. → `200 { item: SpicyItem }` with the updated `favorite` + `likes`. Likes are plaintext metadata (which role liked which opaque item id) — no picture content, caption or note is involved. Either person can like any Spicy picture; likes are deleted with the item or by `DELETE /spicy`.

**Spicy is not part of the sync loop:** the PWA never polls `/spicy/*`; it fetches key info on entering the locked gate / Settings card, fetches items + notes only after unlocking on `/spicy`, and keeps **no** Spicy content in IndexedDB, Cache Storage or the service worker (the service worker skips all `/api/*`). Ciphertext is re-fetched and decrypted on the fly each time the section is unlocked.

---

## 5. Client sync algorithm (normative for the PWA)

```
state: lastSeq (persisted in IndexedDB kv), messages cache (in memory + optional IndexedDB cache)

syncMessages():
  loop:
    r = GET /messages?after=lastSeq&limit=100
    merge r.messages into cache (by seq)
    lastSeq = max(lastSeq, largest seq among r.messages)   // only advance over rows actually returned
    unread = r.unreadCount
    if not r.hasMore: break
  persist lastSeq
  if unread changed: update in-app badge (and navigator.setAppBadge(unread) if available)

triggers: app mount, visibilitychange→visible, window online, SW postMessage({type:'push-received'}),
          timer every 30 s while document.visibilityState === 'visible' (Home for both roles; History syncs
          its picture list the same way), manual refresh
```
- `lastSeq` only advances over messages actually received and merged, so nothing is skipped.
- If a push job is lost, the next trigger still delivers the message (DB is the source of truth).
- Both roles run the same loop on Home: unread is per user (incoming unread messages), and polling refreshes `readAt` on your own messages so the "Sent → Read" receipt updates without a reload.
- History uses `GET /history/photos?limit=100` on mount and every 30 s while visible, keeping older pages already loaded; "Load older" calls `?before=<oldest seq>`.
- Home's 30 s refresh also fetches `GET /countdown` (failures are ignored so status/messages still update) alongside `/status` and `/me`; `serverTime` from `/status` or `/countdown` sets the clock offset the countdown ticks against. The last countdown (or `null`) is cached in IndexedDB so it keeps ticking offline; setting/clearing it from the UI updates the card immediately from the `PUT`/`DELETE` response.

---

## 6. Versioning & compatibility

- Path-versioned (`/api/v1`). Additive fields may appear in responses without a version bump; clients must ignore unknown fields.
- Removing/renaming fields or changing semantics requires `/api/v2`.
- The PWA and API are deployed together from the same build, but a future native client is expected to stay on `/api/v1`.


---

## Addendum — folded API changes v0.2.3–v0.2.21

> Synced from change notes through `6ac8fc0`. Existing endpoints keep their auth/role/CSRF rules (session cookie + same-origin JSON/multipart mutations).

### Spicy

- **`PATCH /api/v1/spicy/items/{id}/rating`** (any signed-in member, rate limit `spicy:rating:<user>` 600/h/user) — body `{ "rating": 0..5 }` (integers only, 400 otherwise) → `200 { item: SpicyItem }` with `rating` (the non-uploader's column). Uploader → `403 forbidden` ("You can't rate a Spicy photo you added — only the other person can."); unknown/bad id → 404. `GET/POST /api/v1/spicy/items` include `rating: number | null` + `storageBytes`.
- **`POST /api/v1/spicy/items`** accepts video-sized opaque parts (full ciphertext ≤ 61 MB, `spicyMaxFullPartBytes`; thumb ≤ 1 MB; meta ≤ 16 KB). Metadata plaintext (client-encrypted) now allows `{ v, kind: 'image' | 'video', mime, width, height, durationSec?, caption }`.
- **`POST /api/v1/spicy/notes` and `POST /api/v1/spicy/items`** enqueue a content-free Spicy push for the other person (unless their `spicyNotifications` is off) in the same transaction. `GET /api/v1/spicy/items` still supports `likedBy=me|other|both`.
- **`DELETE /api/v1/spicy`** now clears Spicy items, notes and ciphertext files only (`clearSpicyContent()`); it keeps the shared vault key (`spicy_key`) and Chat/Chat keys. `GET/PUT /api/v1/spicy/key` unchanged.

### Messages / media / history

- **`POST /api/v1/media`** — new multipart branch `kind=voice` + `durationMs` + `file` (WebM/Opus, MP4/M4A, Ogg; ≤10 MiB → 413, ≤5 min → 400, unsupported container → 415; stores original audio with `width=0,height=0,duration_ms`, no thumbnail). Video uploads (used by Picture messages as well as trips) accept MP4/MOV/WebM ≤90 MB with poster WebP. `MessageMedia` gains `durationMs` and `storageBytes`.
- **`GET /api/v1/media/{id}`** streams audio (and video) with HTTP Range support (`206`/`416`); `variant=thumb` on audio → 404. `?variant=original` unchanged for Save image/video/voice.
- **`POST /api/v1/messages`** accepts `kind: 'voice'` with `mediaId` of audio media (location rejected) and `kind: 'picture'` with image **or** video media (location rejected for video; videos cannot be attached if already in a trip). `MessageKind = silent | notify | picture | drawing | voice`.
- **`GET /api/v1/history/photos`** includes `voice` messages (`kind IN ('picture','drawing','voice')`), newest first; voice rows have no location and appear only in unfiltered/liked-filter streams according to likes. `PATCH /api/v1/messages/{seq}/favorite` now accepts `voice` media messages (per-person like columns on `messages`; text-only notify/silent still 400). `GET /api/v1/history/photos?likedBy=…` works for voice likes too.
- **`GET /api/v1/me` / `PATCH /api/v1/me`** — `Me.config.spicyNotifications: boolean` (`PATCH { spicyNotifications }`, per-user opt-out default true). Existing fields `spicyLockMinutes`, `timelineWindow`, `timelineStep`, `historyMapLimit`, `tripPhotoOrder`, `includeTripMediaInTimeline`, `accentColor` unchanged.

### Storage usage

- **`GET /api/v1/storage/usage`** (signed-in) → `{ usage: StorageUsage }` with `totalBytes`, buckets `uploadsBytes`, `spicyBytes`, `chatBytes`, `cacheBytes`, `databaseBytes`, `otherBytes`, `computedAt`. Returns the cached row; scans + caches on first request if none exists.
- **`POST /api/v1/storage/usage/recompute`** (signed-in, 30/h/user) → fresh recursive scan of `DATA_DIR`, upserts the singleton row, returns `{ usage }`. Concurrent callers share one in-flight scan.

### Chat relay (all signed-in pair members; opaque payloads; 7-day TTL / 24 h orphan blobs)

- **`POST /api/v1/chat/blobs`** (multipart `file`; rate limit `chat:blob:<user>` 300/h/user) — stores opaque ciphertext bytes (28 B–61 MB; 413 if larger) in `DATA_DIR/chat/<chb_id>.bin`; returns `201 { blob: { id, sizeBytes } }`.
- **`GET /api/v1/chat/blobs/{id}`** — returns the opaque bytes as `application/octet-stream` with `Content-Disposition: attachment`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`; 404 for unknown/malformed ids.
- **`POST /api/v1/chat/envelopes`** (rate limit `chat:envelope:<user>` 1200/h/user) — body `{ id (8–64 URL-safe chars), ciphertext (base64, 28 B–64 KiB), blobIds?: string[] (≤4, unique, owned by caller, unlinked), preview?: base64 encrypted notification line (≤1024 bytes; optional) }` → `201 { id, createdAt, replayed }`; idempotent on retry by same sender/device (no duplicate push), 409 for reused id by the other person or a blob linked elsewhere, 400 on bad sizes/ids/blobs/preview. Sender device gets an immediate receipt; enqueues a Chat push with the opaque preview unless the recipient has Chat open+visible; runs delivery sweep.
- **`GET /api/v1/chat/envelopes?limit=&afterSeq=`** (rate-limited with ack, 1200/h/user) — oldest-first list of envelopes not yet acknowledged by the calling device: `{ envelopes: [{ seq, id, createdAt, sender, senderDeviceId, ciphertext (base64), blobIds }], hasMore }`; limit default 50, max 100.
- **`POST /api/v1/chat/envelopes/ack`** — body `{ ids: string[] }` (1–200 valid envelope ids) → `{ acked }`; records this device's receipt and deletes envelopes (plus unreferenced blobs) once every active device of both people has a receipt.
- **`POST /api/v1/chat/presence`** — body `{ active: boolean }` (rate limit `chat:presence:<user>` 7200/h/user); sets this device's ephemeral Chat-open presence (20 s TTL, in-memory), cancels pending Chat push jobs for the user when `active: true`; returns `{ active, cancelled }`.

### Mini-games (v0.3.14+; one active game between the two people; switching needs a vote from v0.3.15)

- Game registry: `src/lib/shared/games/index.ts` (`GAME_LIST` / `GAME_MODULES`); ids `tic-tac-toe`, `checkers`, `battleship`, `power-4`. Every state carries the **required `last_move` field** (null before the first move; never omitted), every move returns a non-null `last_move` mirrored on `state.last_move`, and every module implements the **required `display_last_move(state)`** function returning the cells to highlight + description. `applyGameMove()` checks the turn and enforces `last_move` at runtime. Adding a game = a new `GameModule` file + id in `GAME_IDS` + registry entry + one board branch.
- Every game endpoint returns the same shape: `{ game: MiniGameSnapshot | null, vote: GameVote | null }` (v0.3.15). `game` is the active game, or the most recently finished game when none is active (so an open sheet on the other device can show the result). Snapshot: `{ id, gameId, status: 'active' | 'finished', state, last_move, turn, winner, createdBy, createdAt, updatedAt, finishedAt }`; `state`/`last_move` are redacted for the caller (Battleship: opponent unsunk ships have `cells: []`, opponent placement last move cells are `[]`). `last_move` is always present (`null` before the first move). `vote` (when a game is active) is `{ id, gameId, proposer: 'owner' | 'partner', targetGameId, targetTitle, createdAt }`.
- **`GET /api/v1/games/current`** (signed-in) → `{ game, vote }`.
- **`POST /api/v1/games`** (rate limit 120/h/user) — body `{ gameId }` → `201 { game, vote: null }`: starts a new active game **only when no game is active**; if one is running → `409 vote_required` ("A game is already running — offer a switch vote first."). Enqueues the game-challenge push for the other person ("{name} has challenged you to a game of {title}") and publishes live hint `game`.
- **`POST /api/v1/games/{id}/vote`** (rate limit 240/h/user) — body `{ gameId }` → `200 { game, vote }`: offer to stop the active game and start `gameId` (also allowed for a restart of the same game). Only one vote may be pending; a new offer replaces any existing one; repeating the exact same offer by the same proposer is idempotent. Enqueues the game-vote push for the other person ("{name} has offered to switch game to {title}") and publishes live hint `game`. Errors: `404 not_found` (unknown game), `409 game_over` (game not active), `400 validation_error` (unknown target game).
- **`POST /api/v1/games/{id}/vote/accept`** (rate limit 240/h/user, no body) → `200 { game, vote: null }`: **only the other person** (proposer → `400 invalid_vote`). In one transaction marks the vote `accepted`, the running game `abandoned` (+ `finished_at`), inserts the target game as the new active game (created by the accepter, initial turn/state), enqueues the challenge push to the proposer ("{accepter} has challenged you to a game of {title}"), publishes live hint `game`. No open vote → `404 not_found`.
- **`POST /api/v1/games/{id}/vote/decline`** (rate limit 240/h/user, no body) → `200 { game, vote: null }`: the other person declines (`declined`) or the proposer cancels (`cancelled`); the active game keeps running untouched; publishes live hint `game` (no push). No open vote → `404 not_found`.
- **`POST /api/v1/games/{id}/move`** (rate limit 1800/h/user) — body `{ move }` → `200 { game, vote }`: move shape depends on the game (`tic-tac-toe { cell }`, `power-4 { column }`, `checkers { from, to }`, `battleship { type: 'place', ships }` or `{ type: 'fire', cell }`). Illegal move / wrong turn / wrong phase → `400 invalid_move` with a friendly message; unknown id → `404 not_found`; finished/abandoned → `409 game_over`. Winning/drawing moves finish the game (`status: 'finished'`, `winner`, `finishedAt`) and cancel any open vote. Publishes live hint `game`.
- **`POST /api/v1/games/{id}/resign`** (rate limit 120/h/user) → `200 { game, vote: null }`: ends the active game early — the other person wins; cancels any open vote; `409 game_over` if already over. Publishes live hint `game`.
- **Chat link cards (v0.3.16+, no API change):** game clients also queue an encrypted Chat `message` envelope with the normal `POST /api/v1/chat/envelopes` endpoint, carrying an optional metadata-only `game` link in the E2E payload (`{ action: 'challenge' | 'vote' | 'move', gameType, gameTitle, targetGameType?, targetTitle?, moveKind?, moveSummary?, moveRole? }`) and a fallback `text`; `preview` is omitted so no Chat push is enqueued. Challenge/vote messages are queued on start/vote/accept; move messages are queued after every successful `POST /games/{id}/move` using only the public `last_move` kind + description (`moveKind`/`moveSummary`, e.g. `B2`, `Fleet ready`, `D4 — hit!`) plus the mover's role (`moveRole`, used so reminders resent by the other person still name the right mover), never board arrays or fleets. The Home mini-game widget header also has a send-to-chat icon (`data-mini-game-send-move`) that resends the latest active move card as a reminder (client-side only; same public fields, no extra API call or push). Opening the card calls `GET /api/v1/games/current`, which applies the per-caller redaction described above. The server never sees the card fields (the payload is ciphertext) and stores no additional game data.

### Flights (v0.3.19; free adsbdb route + adsb.lol live ADS-B)

- Shared types/helpers: `src/lib/shared/flights.ts` (`Flight`, `FlightDetail`, `FlightMapEntry`, `FlightLookup`, `FlightLive`, `FlightTrackPoint`, `MAX_TRACKED_FLIGHTS = 4`, `normalizeFlightNumber`, `flightCallsignCandidates`, `greatCirclePath`, `simplifyFlightTrack`, `flightStatusLabel`, `formatFlightDuration`). A `Flight` carries the flight number + callsigns, airline, origin/destination airport snapshot (canonicalized against the bundled OurAirports dataset on create/read so map endpoints and markers always share coordinates), `departureAt` (ISO), `status: 'scheduled' | 'active' | 'landed'`, `addedBy: 'owner' | 'partner'`, `takeoffAt`, `landedAt`, latest `live` telemetry (`lat`, `lon`, `altitudeFt`, `groundSpeedKt`, `headingDeg`, `verticalRateFpm`, `onGround`, `icao24`, `registration`, `aircraftType`, `seenAt`) and `lastPolledAt`.
- **`GET /api/v1/flights`** (signed-in) → `{ flights: Flight[] }`, tracked first (`active` → `scheduled` by departure asc) then `landed` history newest first. No tracks.
- **`GET /api/v1/flights/map`** (signed-in) → `{ flights: FlightMapEntry[] }` — every flight plus its track thinned to ≤160 points (for the all-flights map).
- **`GET /api/v1/flights/{id}`** (signed-in) → `{ flight: FlightDetail }` (full ≤1000-point track); 404 `not_found`.
- **`GET /api/v1/flights/lookup?number=BA117`** (rate limit 120/h/user; `flight` accepted as alias) → `{ lookup: FlightLookup }`: adsbdb.com route (airline + origin/destination airports) + optional current adsb.lol live state; `404 flight_not_found` when no route is known, `429 flight_upstream_rate_limited` / `502 flight_upstream_unavailable` for provider problems. Normalizes `"ba 117"` → `BA117`; invalid → `400 validation_error`.
- **`GET /api/v1/flights/airports?q=…`** (rate limit 600/h/user, signed-in) → `{ airports: FlightAirport[] }` (max 8): search the bundled OurAirports public-domain dataset by IATA/ICAO code, airport name or city (exact/prefix code matches first) for manual origin/destination overrides.
- **`POST /api/v1/flights`** (rate limit 120/h/user) — body `{ flightNumber?, departureAt?, alreadyLanded?, origin?, destination? }` (`departureAt` ISO, defaults to now; `origin`/`destination` are IATA/ICAO codes or picker labels resolved against the bundled airport dataset). Either a flight number or both manual airports are required. A flight number triggers the adsbdb route + adsb.lol live lookup (history-only `alreadyLanded: true` skips the live feed); entered `origin`/`destination` override the queried route, and with both overrides a wrong/unknown route lookup (404/upstream failure) no longer blocks adding the flight. No flight number → manual history-only row (`status: 'landed'`, empty `flightNumber`, no airline/callsigns, **no external API calls**). Enforces at most 4 `scheduled`/`active` flights (`409 flight_limit`); tracked flights set `active`/takeoff if already airborne, store the first track point, and publish live hint `flight`. Returns `201 { flight: FlightDetail }`.
- **`POST /api/v1/flights/refresh`** (rate limit 120/h/user, no body) → `{ polled, updated, flights, polledAt }`: forces a batched live poll when the server-side 20 s manual-refresh throttle allows (and eligible tracked flights exist); `429 flight_upstream_rate_limited` on adsb.lol quota/backoff. Also publishes live hint `flight` when anything changed.
- **`PATCH /api/v1/flights/{id}`** (rate limit 120/h/user) — body `{ departureAt?, status?: 'scheduled' | 'active' | 'landed', origin?, destination? }` → `{ flight: FlightDetail }`; `origin`/`destination` replace the stored airport snapshot (manual correction when a queried route was wrong; resolved from the bundled airport dataset), manual landing sets `landedAt` (existing value kept if already set), activating sets `takeoffAt`, scheduling clears both; publishes live hint `flight`.
- **`DELETE /api/v1/flights/{id}`** (rate limit 120/h/user) → `204`; deletes the flight + cascaded positions; publishes live hint `flight`; 404 `not_found`.
- **Live tracking** runs server-side (no client-to-provider calls): jobs tick every 30 s, `pollTrackedFlights()` polls active flights or scheduled ones within `[departure − 30 min, departure + 24 h]`, batches every tracked callsign (ICAO/IATA/user number) into one `GET {FLIGHT_LIVE_API_BASE}/callsign/...` request, honors the configured poll interval (`FLIGHT_POLL_INTERVAL_MS`, default 180 s), and backs off on HTTP 429 using `Retry-After`/`x-rate-limit-retry-after-seconds` (default 10 min). Live updates publish `{ v:1, type:'flight' }`.

### Live doorbell stream (SSE)

- **`GET /api/v1/events`** (signed-in, `text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-store, no-transform`, `X-Accel-Buffering: no`) — content-free live hint stream for the calling device (v0.3.11). Default `message` events carry `data: {"v":1,"type":"message","seq":n}`, `{"v":1,"type":"chat"}`, `{"v":1,"type":"spicy"}`, `{"v":1,"type":"game"}` or `{"v":1,"type":"flight"}` when a Send message, Chat envelope, new Spicy item/note, mini-game (created / moved / resigned) or flight (added / live poll update / edited / deleted) is committed by the other person or by another device of the same person (server-side flight polls have no source device, so they notify every connected device); the device that made the change never receives its own echo for its own API mutation. Nothing except the latest fresh Chat typing signal (short TTL) is replayed and nothing is stored (in-memory listeners; single-process like Chat typing/presence; at most 16 streams per user, the oldest evicted on overflow); the same connection also carries Chat's ephemeral encrypted typing signal as a named `typing` event (`data: {"version":n,"ciphertext":"..."}`); a `retry: 3000` line + 10 s `: ping` comment heartbeat keep proxies from closing the idle stream, and clients refresh on reconnect. Events never contain message text, media, ciphertext, ids or names — clients still fetch/decrypt/ack through the normal endpoints. Invalid event shapes are dropped. The `GET /api/v1/chat/typing` SSE stream still exists but the current client no longer opens it (typing arrives on `/api/v1/events`); `POST /api/v1/chat/typing` is unchanged.

### Notifications / health / versions

- No new push subscription endpoint; existing `/api/v1/push/*` and `/api/v1/health`, `/api/v1/version` unchanged. `/api/v1/health` still reports build info used by the update banner.

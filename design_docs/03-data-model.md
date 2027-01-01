# 03 — Data Model

Storage is **SQLite** (built into Node 26 as `node:sqlite`, `DatabaseSync`) at `${DATA_DIR}/app.db`, plus media files under `${DATA_DIR}/uploads/`. The dataset is tiny: with a 30-day retention window and the theoretical maximum of 288 samples/day (only reachable with a future native tracker), location history is ≤ 8 640 rows. SQLite is far more than enough and keeps backup/restore to two paths.

---

## 1. Entity–relationship overview

```mermaid
erDiagram
    USERS ||--o{ DEVICES : owns
    USERS ||--o{ SESSIONS : authenticates
    DEVICES ||--o{ SESSIONS : "issued for"
    USERS ||--o{ INVITES : creates
    USERS ||--o{ MESSAGES : sends
    USERS ||--o| SHARING_SETTINGS : configures
    USERS ||--o{ MEDIA : uploads
    USERS ||--o{ LOCATION_SAMPLES : records
    USERS ||--o{ HEART_RATE_SAMPLES : records
    DEVICES ||--o{ PUSH_SUBSCRIPTIONS : registers
    DEVICES ||--o{ LOCATION_SAMPLES : collects
    MEDIA |o--o| MESSAGES : "referenced by"
    MESSAGES ||--o{ PUSH_JOBS : enqueues
    PUSH_SUBSCRIPTIONS ||--o{ PUSH_JOBS : targets
```

A deployment has exactly **two users**: `usr_owner` and `usr_partner` (enforced by `UNIQUE(role)`), created by the setup script. There is no pair/tenant table.

---

## 2. Conventions

| Topic | Rule |
|---|---|
| Primary keys | Text IDs are prefixed random values: `usr_…`, `dev_…`, `med_…`, `ps_…`, `inv_…` (`med_`/`ps_`/`inv_` use ≥ 128 bits of `crypto.randomBytes`, base64url). Sessions use the SHA-256 hex of the raw token; invites use the SHA-256 hex of the raw code. `messages.seq` is an `INTEGER PRIMARY KEY AUTOINCREMENT` sync cursor. |
| Time | `INTEGER` epoch milliseconds UTC everywhere in SQLite; ISO-8601 UTC strings in JSON. Device-supplied timestamps (`recorded_at`) are untrusted: clamped to `now` if in the future, and `received_at` is always stored. |
| Booleans | `INTEGER` 0/1 with `CHECK (col IN (0,1))`. |
| Enumerations | `TEXT` with `CHECK (col IN (...))` (SQLite has no enum type). |
| JSON | API payloads are built in repo/service code (camelCase); DB columns are snake_case. No JSON columns needed in v1. |
| Deletes | Hard deletes. Dependent rows use `ON DELETE CASCADE`; media rows/files are cleaned when unreferenced (see §6). |
| Migrations | Forward-only numbered SQL files in `src/lib/server/db/migrations/` (`0001_init.sql`, `0002_photo_location.sql`, `0003_pair_lock.sql`, `0004_symmetric_sharing.sql`, `0005_history_map_limit.sql`, `0006_trips.sql`, `0007_trip_metadata.sql`, `0008_favorites_timeline_trips.sql`, `0009_media_timeline_colors.sql`, `0010_per_person_likes.sql`, `0011_countdown.sql`, `0012_spicy.sql`, `0013_spicy_lock_timeout.sql`, `0014_spicy_likes.sql`), applied in a transaction at boot and in tests, recorded in `schema_migrations`. Never edit an applied migration. |

**Migration `0002_photo_location.sql`** (reciprocal messaging + picture history): adds the nullable `photo_lat`, `photo_lon`, `photo_accuracy_m`, `photo_location_source` columns to `messages` and the composite index `messages_kind_seq` on `messages(kind, seq)` (History queries: `WHERE kind = 'picture' AND seq < ? ORDER BY seq DESC`). No existing column changes — `sender_id`/`read_at` already supported both senders and one recipient per message.

**Migration `0003_pair_lock.sql`** (pair lock + never-expiring logins): adds `users.claimed_at` (backfilled from the earliest device/session of each user that already had one) and `invites.kind` (`person` | `device`, default `person` for existing rows), and sets `sessions.expires_at = 0` for every existing session (`0` = never expires). Forward-only and additive.

**Migration `0004_symmetric_sharing.sql`** (symmetric sharing): gives the partner their own `sharing_settings` row (same defaults as the owner's; `INSERT OR IGNORE ... SELECT id FROM users WHERE role = 'partner'`, so it is a no-op on a fresh DB before setup seeds users — the telemetry service also creates the row lazily via `ensureSharingRow(userId)`). No schema change: `sharing_settings`, `location_samples`, `heart_rate_samples` and `devices.battery_pct` already supported both users. The setup script seeds both rows.

**Migration `0005_history_map_limit.sql`** (History map limit, 2026-12-26): adds `users.history_map_limit INTEGER NOT NULL DEFAULT 30 CHECK (history_map_limit BETWEEN 1 AND 100)` — how many of the newest located pictures the caller's History map shows (configurable in Settings → History; exposed as `Me.config.historyMapLimit`). No data migration needed.

**Migration `0006_trips.sql`** (Trips, 2026-12-27): adds `trips` (title, kind `personal`|`duo`, `created_by`, free-form `notes`, timestamps) and `trip_images` (a trip's photos: `trip_id`, `media_id`, `added_by`, optional location `lat`/`lon`/`accuracy_m`/`location_source`, `created_at`). Photos still go through the normal `media` pipeline (normalised JPEG master + WebP thumbnail + WebP derivative on read, EXIF stripped from the stored file; videos keep their original bytes + WebP poster); `trip_images` links them to a trip. Additive only — existing data untouched.

**Migration `0007_trip_metadata.sql`** (trip photo metadata, 2026-12-27): adds `trip_images.taken_at INTEGER` — when the photo was taken, in ms, read from the image's own EXIF date (DateTimeOriginal → CreateDate → DateTimeDigitized → ModifyDate) or the file date, `NULL` = unknown; legacy rows are backfilled with `created_at` because older rows never stored a capture date. Clears any trip photo saved through the old `device` fallback (`lat`/`lon`/`accuracy_m`/`location_source` set to `NULL` where `location_source = 'device'`), so trip photos only ever keep the image's own GPS tags. Adds `users.trip_photo_order TEXT NOT NULL DEFAULT 'oldest' CHECK (trip_photo_order IN ('oldest','newest'))` — the per-user order of the trip photo wall (`Me.config.tripPhotoOrder`, edited in Settings → History).

**Migration `0008_favorites_timeline_trips.sql`** (favorites + include trip media in the timeline, 2026-12-27): adds `messages.favorited_at INTEGER` and `trip_images.favorited_at INTEGER` (NULL = not a favorite; ms timestamp of the first heart — re-hearting keeps it; favorites are shared pair state, either person can heart/unheart) and `users.include_trip_media INTEGER NOT NULL DEFAULT 0 CHECK (include_trip_media IN (0, 1))` (per-user setting: also list trip photos & videos in the History timeline; `Me.config.includeTripMediaInTimeline`; the table-level default stayed 0 but **migration 0009 backfills every row to 1** and fresh installs insert 1, so the effective default is ON). Additive only — existing data untouched.

**Migration `0009_media_timeline_colors.sql`** (timeline window, media cache, dedup index, accent colours, 2026-12-27): creates `media_cache` (§3.15) and the `media_sha256` index on `media(sha256)`; adds `users.timeline_window` (INTEGER NOT NULL DEFAULT 50 CHECK 10–200), `users.timeline_step` (INTEGER NOT NULL DEFAULT 25 CHECK 5–100) and `users.accent_color` (TEXT NULL); sets `users.include_trip_media = 1` for every existing user. Additive — existing pictures keep their WebP files and still get WebP derivatives; new uploads are stored as JPEG (`-full.jpg`).

**Migration `0010_per_person_likes.sql`** (per-person likes, 2026-12-27): likes used to be one shared flag per item (`favorited_at`: either person toggled it for both). Adds `owner_favorited_at INTEGER` and `partner_favorited_at INTEGER` to both `messages` and `trip_images` (NULL = that person does not like the item; ms timestamp of their first like — re-liking keeps it). Backfills **both** columns from the legacy `favorited_at` wherever it is set, so everything hearted before the change stays in every like filter as **liked by both**. The old `favorited_at` columns are kept untouched for history and are no longer read or written by the app. Additive only.

**Migration `0011_countdown.sql`** (shared countdown, 2026-12-27): creates the single-row `countdown` table (§3.16) — the pair's "until we see each other again" countdown (`label`, `target_at` UTC ms, `set_by` → `users(id)` `ON DELETE SET NULL`, `created_at`, `updated_at`). Both people read and can set, edit or clear the same row; the `id = 1` check keeps it to one countdown per pair. Additive only — existing data untouched.

**Migration `0012_spicy.sql`** (Spicy, end-to-end encrypted section, 2026-12-27): adds `spicy_key` (§3.17, one row per pair with the public KDF parameters + the wrapped content key), `spicy_items` (§3.18, one encrypted picture per row; ciphertext files in `DATA_DIR/spicy`), and `spicy_notes` (§3.19, shared notes stored as base64 ciphertext). No plaintext, master password, 6-digit code or unwrapped key ever reaches these tables; the server treats every value as opaque ciphertext. Additive only — existing data untouched.

**Migration `0013_spicy_lock_timeout.sql`** (Spicy auto-lock grace period, 2026-12-27, v0.2.1): adds `users.spicy_lock_minutes INTEGER NOT NULL DEFAULT 3 CHECK (spicy_lock_minutes BETWEEN 0 AND 60)` — per-user number of minutes the unlocked Spicy key survives after leaving `/spicy` or hiding the app before the 6-digit code is required again (`Me.config.spicyLockMinutes`, edited in Settings → Spicy via `PATCH /me { spicyLockMinutes }`; `0` = lock immediately; closing/reloading the app or tapping Lock always locks at once). Additive only.

**Migration `0014_spicy_likes.sql`** (Spicy likes / "flames", 2026-12-27, v0.2.2): adds `owner_favorited_at INTEGER` and `partner_favorited_at INTEGER` to `spicy_items` (NULL = not liked, ms of that person's first like) — the same per-person like columns as `messages` and `trip_images` (0010), so either person can flame/unflame a Spicy picture for themselves and the timeline can filter by "Liked by you", "Liked by <name>" or both (`likedBy=me|other|both`). Likes are metadata only (who liked which opaque item id); content, captions and notes stay ciphertext. Additive only; existing items default to no likes.

Connection pragmas (set on open):

```sql
PRAGMA journal_mode = WAL;       -- concurrent reads while the job runner writes
PRAGMA synchronous = NORMAL;     -- good durability/WAL performance trade-off
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA trusted_schema = OFF;
```

---

## 3. Tables

### 3.1 `users`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | TEXT | PK | `usr_owner`, `usr_partner` |
| `role` | TEXT | NOT NULL UNIQUE CHECK IN (`owner`,`partner`) | Single pair per deployment |
| `display_name` | TEXT | NOT NULL, length 1–40 (app-enforced) | Shown on status card / notifications |
| `created_at` | INTEGER | NOT NULL | |
| `claimed_at` | INTEGER | NULL (added by 0003) | When this person first joined (first redeemed person invite). `NULL` = never joined yet. Once set it is never cleared: **person invites for this role are refused** (`409 already_claimed`); later links can only be `device` links, which never modify `display_name`. Existing users were backfilled from their earliest device/session. |
| `history_map_limit` | INTEGER | NOT NULL DEFAULT 30 CHECK BETWEEN 1 AND 100 (added by 0005) | How many of the newest located pictures this person's History map shows (pins + photo rail); edited in Settings → History (`PATCH /me`). |
| `trip_photo_order` | TEXT | NOT NULL DEFAULT `oldest` CHECK IN (`oldest`,`newest`) (added by 0007) | Per-user order of days and photos on the trip photo wall; edited in Settings → History (`PATCH /me { tripPhotoOrder }`). |
| `include_trip_media` | INTEGER | NOT NULL DEFAULT 0 CHECK IN (0,1) at table level (added by 0008); migration 0009 backfills every row to **1**, and fresh installs insert 1 | Per-user setting: also list trip photos & videos in the History timeline, grouped by the day they were taken (**default ON**; an explicit opt-out is 0); edited in Settings → History (`PATCH /me { includeTripMediaInTimeline }`). |
| `timeline_window` | INTEGER | NOT NULL DEFAULT 50 CHECK BETWEEN 10 AND 200 (added by 0009) | Max tiles rendered at once in the History timeline and on trip walls (default **50**); edited in Settings → History (`PATCH /me { timelineWindow }`). |
| `timeline_step` | INTEGER | NOT NULL DEFAULT 25 CHECK BETWEEN 5 AND 100 (added by 0009) | Tiles loaded at the bottom and unloaded at the top per scroll (default **25**); edited in Settings → History (`PATCH /me { timelineStep }`). |
| `spicy_lock_minutes` | INTEGER | NOT NULL DEFAULT 3 CHECK BETWEEN 0 AND 60 (added by 0013) | Per-user Spicy auto-lock grace period in minutes: how long the unlocked key stays in memory after leaving `/spicy` or switching away from the app before the 6-digit code is required again (default **3**; 0 = lock immediately). Closing/reloading the app or tapping Lock always locks right away. Exposed as `Me.config.spicyLockMinutes`; edited in Settings → Spicy (`PATCH /me { spicyLockMinutes }`). |
| `accent_color` | TEXT | NULL (added by 0009); app stores `#rrggbb` lowercase | This person's chosen colour; NULL = role default (owner sky `#6b9bff`, partner coral `#ff6b5c`). Exposed as `User.accentColor` / `Me.partner.accentColor`, set with `PATCH /me { accentColor }`. |

### 3.2 `devices`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | TEXT | PK | `dev_` + 16 b64url chars |
| `user_id` | TEXT | NOT NULL REFERENCES `users`(id) ON DELETE CASCADE | |
| `name` | TEXT | NOT NULL, 1–60 chars | e.g. "Her iPhone", "Pixel" |
| `platform` | TEXT | NOT NULL CHECK IN (`ios`,`android`,`other`) | From UA or redeem payload |
| `user_agent` | TEXT | NULL | Truncated to 300 chars |
| `created_at` | INTEGER | NOT NULL | |
| `last_seen_at` | INTEGER | NULL | Updated by heartbeat and any authenticated request |
| `app_state` | TEXT | CHECK IN (`foreground`,`background`) NULL | Last heartbeat state |
| `battery_pct` | INTEGER | CHECK BETWEEN 0 AND 100, NULL | Latest battery for this device (either person; shared with the other person per `share_battery`) |
| `charging` | INTEGER | CHECK IN (0,1) NULL | |
| `battery_updated_at` | INTEGER | NULL | Staleness displayed as "—" after 30 min |

Index: `devices(user_id)`.

### 3.3 `sessions`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | TEXT | PK | SHA-256 hex of the raw cookie token (raw token never stored) |
| `user_id` | TEXT | NOT NULL REFERENCES `users`(id) ON DELETE CASCADE | |
| `device_id` | TEXT | NOT NULL REFERENCES `devices`(id) ON DELETE CASCADE | |
| `created_at` | INTEGER | NOT NULL | |
| `last_used_at` | INTEGER | NOT NULL | Touched when the session is used again after ≥ 1 day (the hook then re-issues the cookie) |
| `expires_at` | INTEGER | NOT NULL | **`0` = never expires** (all new sessions, and existing rows from migration 0003). `resolveSession` does not check it; kept for schema compatibility |
| `revoked_at` | INTEGER | NULL | Set on logout / device revoke. The **only** way a session stops working (besides the device being deleted, which cascades) |

Indexes: `sessions(user_id)`, `sessions(device_id)`, `sessions(expires_at)`.

### 3.4 `invites`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | TEXT | PK | `inv_…` |
| `code_hash` | TEXT | NOT NULL UNIQUE | SHA-256 hex of the raw URL code (shown once, never stored) |
| `role` | TEXT | NOT NULL CHECK IN (`owner`,`partner`) | Which account the link is for |
| `kind` | TEXT | NOT NULL DEFAULT `person` CHECK IN (`person`,`device`) (added by 0003) | `person` = join for the first time and claim the account (allowed only while `users.claimed_at IS NULL`; only one unused person invite per role — creating a new one deletes older unused ones); `device` = add one device to an existing account (never changes `display_name`). Existing rows default to `person` |
| `created_by` | TEXT | REFERENCES `users`(id) ON DELETE SET NULL | NULL for CLI/server-admin links |
| `created_at` | INTEGER | NOT NULL | |
| `expires_at` | INTEGER | NOT NULL | Default 24 h; max 7 days |
| `used_at` | INTEGER | NULL | Single use |
| `used_by_device_id` | TEXT | REFERENCES `devices`(id) ON DELETE SET NULL | |

Index: `invites(expires_at)`.

### 3.5 `push_subscriptions`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | TEXT | PK | `ps_…` |
| `device_id` | TEXT | NOT NULL REFERENCES `devices`(id) ON DELETE CASCADE | |
| `user_id` | TEXT | NOT NULL REFERENCES `users`(id) ON DELETE CASCADE | Denormalised for fast fan-out |
| `endpoint` | TEXT | NOT NULL UNIQUE | Push service URL (≤ 2048 chars, must be `https:`) |
| `p256dh` | TEXT | NOT NULL | Client public key (base64url) |
| `auth` | TEXT | NOT NULL | Client auth secret (base64url) |
| `user_agent` | TEXT | NULL | |
| `created_at` | INTEGER | NOT NULL | |
| `updated_at` | INTEGER | NOT NULL | |
| `last_success_at` | INTEGER | NULL | |
| `last_failure_at` | INTEGER | NULL | |
| `failure_count` | INTEGER | NOT NULL DEFAULT 0 | Reset on success/upsert |
| `disabled_at` | INTEGER | NULL | Set on 404/410 or after permanent failure |
| `disabled_reason` | TEXT | NULL | e.g. `gone`, `too_many_failures` |

Index: `push_subscriptions(user_id, disabled_at)`.

### 3.6 `messages`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `seq` | INTEGER | PK AUTOINCREMENT | Public ID and sync cursor |
| `client_id` | TEXT | NOT NULL UNIQUE | UUID generated by the sender; idempotency key |
| `sender_id` | TEXT | NOT NULL REFERENCES `users`(id) | Either user — the thread is reciprocal (both send every kind) |
| `kind` | TEXT | NOT NULL CHECK IN (`silent`,`notify`,`picture`,`drawing`) | `silent` never pushes; the others push to the recipient |
| `body` | TEXT | NULL | `silent`/`notify`: required, 1–2000 chars after trim. `picture`/`drawing`: optional caption ≤ 500 chars |
| `media_id` | TEXT | REFERENCES `media`(id) ON DELETE SET NULL | Required for `picture`/`drawing`, forbidden otherwise |
| `preview` | INTEGER | NOT NULL DEFAULT 1 CHECK IN (0,1) | Only meaningful for non-silent kinds; forced 0 for `silent` |
| `created_at` | INTEGER | NOT NULL | Server time |
| `read_at` | INTEGER | NULL | Set when the **recipient** has read it (each message has exactly one recipient: the other user) |
| `favorited_at` | INTEGER | NULL (added by 0008) | **Legacy shared heart** timestamp from the old pair-wide favorites feature. Kept untouched for history; no longer read or written (migration 0010 backfilled it into both per-person columns below) |
| `owner_favorited_at` | INTEGER | NULL (added by 0010) | When the **owner** liked this picture/drawing, in ms — NULL = the owner does not like it. Only `picture`/`drawing` rows can be liked (`400 validation_error` otherwise); each person's like is independent and changing one never changes the other; re-liking keeps the first timestamp. Exposed in `Message.likes.owner` |
| `partner_favorited_at` | INTEGER | NULL (added by 0010) | When the **partner** liked this picture/drawing, in ms — NULL = the partner does not like it. Exposed in `Message.likes.partner`; `Message.favorite` is the **caller's own** like (`true` for the owner when `owner_favorited_at` is set, for the partner when `partner_favorited_at` is set) |
| `photo_lat` | REAL | NULL (added by 0002) | Picture location latitude (−90…90, validated in the service); NULL when the picture was sent without a location |
| `photo_lon` | REAL | NULL (added by 0002) | Picture location longitude (−180…180) |
| `photo_accuracy_m` | REAL | NULL (added by 0002) | Horizontal accuracy in metres — only for `device` locations; `NULL` for `exif` |
| `photo_location_source` | TEXT | NULL (added by 0002) | `exif` (read from the photo's GPS tags) or `device` (current location at send time); NULL when `photo_lat`/`photo_lon` are NULL |

Indexes: `messages(created_at)`, `messages(sender_id, seq)`, partial `messages(seq) WHERE read_at IS NULL`, `messages(kind, seq)` (0002 — photo history paging).

**Location rule:** only `kind = 'picture'` may carry a location; the service rejects `location` on `silent`/`notify`/`drawing` with `400 validation_error`. With the composer toggle OFF the client sends no `location` at all.

**Unread count (per user)** = `SELECT COUNT(*) FROM messages WHERE sender_id != ? AND read_at IS NULL` (messages from the other person that this user has not read). `read_at` is written by `markRead` as a high-water mark over the caller's incoming messages (`sender_id != me AND read_at IS NULL AND seq <= upTo`); marking your own messages is a no-op. **Photo history** = `WHERE kind = 'picture' [AND seq < before] ORDER BY seq DESC LIMIT ?`. Follows the single-pair model, so `sender_id` and `read_at` need no extra columns.

### 3.7 `media`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | TEXT | PK | `med_` + 22 b64url chars (132 bits random, non-enumerable) |
| `sender_id` | TEXT | NOT NULL REFERENCES `users`(id) | Who uploaded |
| `mime` | TEXT | NOT NULL | **`image/jpeg`** for new photos/drawings (the normalised JPEG master); legacy rows keep `image/webp`; `video/mp4` \| `video/quicktime` \| `video/webm` for trip videos |
| `width` | INTEGER | NOT NULL | Image: stored JPEG long edge ≤ 2560 (legacy WebP same limit). Video: poster width (≤ 1280) |
| `height` | INTEGER | NOT NULL | |
| `size_bytes` | INTEGER | NOT NULL | Image: stored JPEG size (legacy WebP size). Video: original video bytes size |
| `sha256` | TEXT | NOT NULL, indexed (`media_sha256`, migration 0009) | Image: SHA-256 of the **canonical normalised JPEG with its APP1 EXIF segment stripped** (the dedup key — same pixels hash identically regardless of metadata; legacy rows hold the old WebP hash). Video: the original video bytes |
| `storage_key` | TEXT | NOT NULL UNIQUE | Relative key `YYYY/MM/<id>` → files `<key>-full.<ext>`, `<key>-thumb.webp` (`jpg` for new images, `webp` for legacy image rows; `mp4` \| `mov` \| `webm` for videos — the original video bytes; `thumb.webp` is the 480 px thumbnail / poster frame) |
| `created_at` | INTEGER | NOT NULL | |

For images `thumb` is the 480 px WebP thumbnail (dimensions derived); for videos `thumb` is the client-captured poster frame (WebP, long edge ≤ 1280) and `full` is the untouched video file. No schema change was needed for videos — `mime` tells them apart; no migration.

**Dedup + EXIF:** before writing files, `createMediaFromUpload` normalises the upload to JPEG (rotate, resize ≤ 2560, flatten white, q85) **keeping EXIF** (`keepExif()`; sharp resets Orientation to 1 and updates the EXIF pixel dimensions) and hashes the bytes after stripping the APP1 Exif segment (`stripJpegExifSegments`, shared `src/lib/shared/exif.ts`). `findDuplicateImage(sha256)` looks up `media WHERE sha256 = ? AND mime LIKE 'image/%' ORDER BY created_at ASC` (index `media_sha256`); if any row exists the upload is skipped with `409 duplicate_media` and `details = { mediaId, uploadedBy: [{ role, displayName }] }` (distinct uploaders, so a historical duplicate uploaded by both names both). Nothing is written for a skipped upload. Only new-format JPEG masters participate (legacy WebP hashes differ).

**Derivatives:** the stored `full` JPEG is never sent to the app for inline display; `GET /media/{id}` builds a WebP derivative (long edge ≤ `MEDIA_DERIVATIVE_MAX_EDGE`, default 1200) and caches it per the policy in §3.15.

### 3.8 `location_samples`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | INTEGER | PK AUTOINCREMENT | |
| `user_id` | TEXT | NOT NULL REFERENCES `users`(id) ON DELETE CASCADE | Either person — both share their own samples with each other |
| `device_id` | TEXT | NOT NULL REFERENCES `devices`(id) ON DELETE CASCADE | |
| `client_id` | TEXT | NOT NULL | UUID from the sampling client (outbox item) |
| `recorded_at` | INTEGER | NOT NULL | Device time, clamped to ≤ server now |
| `received_at` | INTEGER | NOT NULL | Server time |
| `lat` | REAL | NOT NULL CHECK BETWEEN -90 AND 90 | |
| `lon` | REAL | NOT NULL CHECK BETWEEN -180 AND 180 | |
| `accuracy_m` | REAL | NULL, ≥ 0 | Horizontal accuracy from Geolocation API |
| `altitude_m` | REAL | NULL | |
| `speed_mps` | REAL | NULL, ≥ 0 | |
| `heading_deg` | REAL | NULL, 0–360 | |
| `source` | TEXT | NOT NULL DEFAULT `pwa` | `pwa` now; `native` later |

**Uniqueness:** `UNIQUE(device_id, client_id)` → `INSERT OR IGNORE`, batch upload returns `{accepted, duplicates}`.
**Indexes:** `location_samples(user_id, recorded_at)`, `location_samples(device_id, recorded_at)`.

### 3.9 `heart_rate_samples`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | INTEGER | PK AUTOINCREMENT | |
| `user_id` | TEXT | NOT NULL REFERENCES `users`(id) ON DELETE CASCADE | Owner |
| `bpm` | INTEGER | NOT NULL CHECK BETWEEN 20 AND 250 | |
| `recorded_at` | INTEGER | NOT NULL | |
| `source` | TEXT | NOT NULL CHECK IN (`manual`,`coros`) | |
| `created_at` | INTEGER | NOT NULL | |

Index: `heart_rate_samples(user_id, recorded_at DESC)`. Latest row = heart-rate slot in the status card.

### 3.10 `sharing_settings`

One row per user — **both rows are active** (symmetric sharing: each person controls their own switches and shares with the other; created at setup, lazily by the service if missing). The legacy `share_history` / `history_hours` columns from 0001 are **no longer read or written** since live-map tracks were dropped on 2026-12-26 (they remain in the table; no destructive migration).

| Column | Type | Constraints | Default | Meaning |
|---|---|---|---|---|
| `user_id` | TEXT | PK REFERENCES `users`(id) ON DELETE CASCADE | | |
| `location_enabled` | INTEGER | NOT NULL CHECK IN (0,1) | 1 | Master switch: collect + share location. Off ⇒ no sampling, no location shown to partner |
| `share_history` | INTEGER | NOT NULL CHECK IN (0,1) | 1 | Partner may load the recorded track within `history_hours` |
| `history_hours` | INTEGER | NOT NULL CHECK BETWEEN 1 AND 168 | 24 | Track window |
| `share_battery` | INTEGER | NOT NULL CHECK IN (0,1) | 1 | Show battery % on her card |
| `share_heart_rate` | INTEGER | NOT NULL CHECK IN (0,1) | 1 | Show latest HR when a sample exists |
| `telemetry_epoch` | INTEGER | NOT NULL DEFAULT 0 | 0 | Incremented by "delete location history"; uploads must carry the current epoch or the whole batch is dropped (prevents outbox resurrection — [13 DR-03](./13-design-review.md)) |
| `updated_at` | INTEGER | NOT NULL | | Bumped on PATCH and on "delete location history" |

### 3.11 `push_jobs`

Queue + delivery log for message notifications. Written in the same transaction as the message; drained by the worker.

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | INTEGER | PK AUTOINCREMENT | |
| `message_seq` | INTEGER | NOT NULL REFERENCES `messages`(seq) ON DELETE CASCADE | |
| `subscription_id` | TEXT | NOT NULL REFERENCES `push_subscriptions`(id) ON DELETE CASCADE | |
| `provider` | TEXT | NOT NULL DEFAULT `webpush` | `webpush` or (future) `ntfy` |
| `status` | TEXT | NOT NULL DEFAULT `pending` CHECK IN (`pending`,`sent`,`failed`,`cancelled`) | |
| `attempts` | INTEGER | NOT NULL DEFAULT 0 | |
| `next_attempt_at` | INTEGER | NOT NULL | |
| `last_error` | TEXT | NULL | Short, sanitised (no endpoints/tokens) |
| `created_at` | INTEGER | NOT NULL | |
| `sent_at` | INTEGER | NULL | |

**Uniqueness:** `UNIQUE(message_seq, subscription_id, provider)`.
**Index:** `push_jobs(status, next_attempt_at)`.

Enqueue rule: for each non-`silent` message, insert one `pending` job per subscription of the **recipient** — the other user — that is not disabled: partner → owner's subscriptions, owner → partner's subscriptions. Every kind is pushable to either side, but pushes exist only when the recipient has at least one push subscription. Test notifications are sent synchronously and are not stored here.

### 3.12 `schema_migrations`

| Column | Type | Notes |
|---|---|---|
| `version` | INTEGER PK | 1, 2, … |
| `name` | TEXT | File name (`0001_init.sql`, `0002_photo_location.sql`) |
| `applied_at` | INTEGER | |

---

### 3.13 `trips`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | TEXT | PK | `trip_` + 16 b64url chars (random, non-enumerable) |
| `title` | TEXT | NOT NULL, 1–80 chars after trim (validated in the service) | Trip name |
| `kind` | TEXT | NOT NULL CHECK IN (`personal`,`duo`) | `personal` → only the creator owns it; `duo` → both people own it |
| `created_by` | TEXT | NOT NULL REFERENCES `users`(id) ON DELETE CASCADE | Creator (always the owner of a personal trip) |
| `notes` | TEXT | NOT NULL DEFAULT '' | Free-form "What happened" text — **no length limit** (SQLite TEXT; only the HTTP request limit applies) |
| `created_at` | INTEGER | NOT NULL | Server time; the trips list is ordered by this (newest first) |
| `updated_at` | INTEGER | NOT NULL | Bumped on name/notes edits and when photos are added/removed |

### 3.14 `trip_images`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | TEXT | PK | `timg_` + 16 b64url chars |
| `trip_id` | TEXT | NOT NULL REFERENCES `trips`(id) ON DELETE CASCADE | Deleting a trip removes its image rows |
| `media_id` | TEXT | NOT NULL REFERENCES `media`(id) ON DELETE CASCADE | One media row per trip photo; a media row can be used by at most one message **or** one trip photo (enforced in the services) |
| `added_by` | TEXT | NOT NULL REFERENCES `users`(id) ON DELETE CASCADE | Who added the photo (on a personal trip always the creator) |
| `lat` / `lon` | REAL | NULL, CHECK ranges | Location from the photo's own EXIF GPS tags only, NULL when the file has no geo-tag or location saving was off. The uploader's current (device) location is never stored |
| `accuracy_m` | REAL | NULL, ≥ 0 | Reserved: EXIF GPS has no accuracy — always NULL for new rows |
| `location_source` | TEXT | NULL or CHECK IN (`exif`,`device`) | `exif` for every new row (the API rejects `device`); `device` only on legacy rows, cleared by migration 0007 |
| `taken_at` | INTEGER | NULL (added by 0007) | When the photo was taken, in ms — from its EXIF date or file date; NULL = unknown. Photos are ordered by it (oldest first, unknown last); the newest dated photo is the cover |
| `created_at` | INTEGER | NOT NULL | Server time when the photo was added to the trip; never used as the photo's date when `taken_at` exists (cover/order fallback only if no photo has a date) |
| `favorited_at` | INTEGER | NULL (added by 0008) | **Legacy shared heart** timestamp from pair-wide favorites. Kept untouched; no longer read or written (migration 0010 backfilled it into both per-person columns below) |
| `owner_favorited_at` | INTEGER | NULL (added by 0010) | When the **owner** liked this trip photo/video, in ms — NULL = not liked by the owner. Any signed-in member can like/unlike any trip item for themselves (personal trips included; it does not edit the trip content); re-liking keeps the first timestamp. Exposed in `TripImage.likes.owner` |
| `partner_favorited_at` | INTEGER | NULL (added by 0010) | When the **partner** liked this trip photo/video, in ms — NULL = not liked by the partner. Exposed in `TripImage.likes.partner`; `TripImage.favorite` is the **caller's own** like |

Indexes: `trips_created(created_at DESC)`, `trip_images_trip(trip_id, created_at)`, `trip_images_media(media_id)`.

### 3.15 `media_cache`

Per-picture derivative cache bookkeeping (migration `0009_media_timeline_colors.sql`); one row per picture that has been requested.

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `media_id` | TEXT | PK, REFERENCES `media`(id) ON DELETE CASCADE | Deleting the media row removes its cache bookkeeping |
| `day` | TEXT | NOT NULL | UTC day key `YYYY-MM-DD` the hit counter belongs to; resets `hits_today` on a new UTC day without dropping a live cache entry |
| `hits_today` | INTEGER | NOT NULL DEFAULT 0 | Requests for this picture on `day` (any variant of the full derivative) |
| `cached_until` | INTEGER | NOT NULL DEFAULT 0 | Epoch ms until which the cached derivative is valid; `0`/past = not cached. Set to `now + MEDIA_CACHE_TTL_DAYS` when the hit count exceeds `MEDIA_CACHE_HITS_PER_DAY` and pushed forward on every cache hit |
| `cache_key` | TEXT | NULL | Which derivative is cached, e.g. `w1200` (`w` + `MEDIA_DERIVATIVE_MAX_EDGE`); NULL when nothing is cached |
| `last_hit_at` | INTEGER | NULL | Last request time |
| `updated_at` | INTEGER | NOT NULL | Last change |

Index: `media_cache_until(cached_until)` (hourly sweep). Cache files live outside `uploads/`: `DATA_DIR/cache/media/<storage_key>-<cache_key>.webp`. Policy (pure helper `decideMediaCacheHit` in `src/lib/shared/media-cache.ts`): hits 1–2 of a day are built on the fly and not stored; hit 3 (more than 2 by default) writes the file and sets `cached_until = now + 5 days`; every hit while valid serves the file and resets the TTL to a full 5 days; when expired the next hits start the count over (3 hits that day re-cache) and the stale file is removed. `MEDIA_CACHE_TTL_DAYS=0` disables caching.

### 3.16 `countdown`

The pair's shared countdown until they see each other again (migration `0011_countdown.sql`): at most one row, `id = 1`.

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | INTEGER | PK, `CHECK (id = 1)` | Single shared row for the pair |
| `label` | TEXT | NOT NULL DEFAULT `''` | Optional short label ("Next visit"), max 60 characters (trimmed; `''` = none) |
| `target_at` | INTEGER | NOT NULL | The moment they'll see each other again, UTC epoch ms. Must be in the future and at most 10 years ahead when saved. Shown in each device's local time |
| `set_by` | TEXT | NULL, REFERENCES `users`(id) ON DELETE SET NULL | Who last set or edited the countdown (`setBy: 'owner' \| 'partner' \| null` via the users join) |
| `created_at` | INTEGER | NOT NULL | When a countdown was first set for the current target (kept on later edits) |
| `updated_at` | INTEGER | NOT NULL | When the countdown (target or label) was last changed |

No indexes beyond the PK. `PUT /api/v1/countdown` upserts the row (keeps `created_at`, updates `label`, `target_at`, `set_by`, `updated_at`); `DELETE` removes it (idempotent); `GET` returns `null` when absent. Clearing or replacing the target is never blocked by the other person — both share one state.

### 3.17 `spicy_key`

Public Spicy key material — at most one row for the pair (`id = 1`, migration `0012_spicy.sql`). Everything here is either public or ciphertext; the master password, the KEK and the plaintext CEK are never stored on the server.

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | INTEGER | PK, `CHECK (id = 1)` | Single row for the pair |
| `key_id` | TEXT | NOT NULL | Random vault id (`sk_…`). Stays the same when the master password changes; a new setup after reset creates a new one so stale device caches are discarded |
| `kdf` | TEXT | NOT NULL DEFAULT `'PBKDF2-SHA-256'` | Key-derivation function used to turn the master password into the wrapping key |
| `iterations` | INTEGER | NOT NULL | PBKDF2 work factor (100 000–2 000 000; the app uses 600 000) |
| `salt` | TEXT | NOT NULL | base64 of the 16-byte random KDF salt (not secret) |
| `wrapped_cek` | TEXT | NOT NULL | base64(`12-byte IV ‖ AES-GCM(KEK, CEK) ‖ 16-byte tag`) — the random 256-bit content key encrypted with the master-password key. Only devices can unwrap it |
| `set_by` | TEXT | NULL, REFERENCES `users`(id) ON DELETE SET NULL | Who set (or last changed) the master password |
| `created_at` | INTEGER | NOT NULL | First setup time (kept on password change) |
| `updated_at` | INTEGER | NOT NULL | Last password change |

No extra indexes. `PUT /api/v1/spicy/key` inserts the row or updates `kdf`/`iterations`/`salt`/`wrapped_cek`/`set_by`/`updated_at` while keeping `key_id` + `created_at`; `DELETE /api/v1/spicy` removes it (along with everything else in Spicy).

### 3.18 `spicy_items`

Encrypted Spicy pictures (migration `0012_spicy.sql`). The actual ciphertext lives in `DATA_DIR/spicy/<id>-{full,thumb,meta}.bin`; this table only holds what the server needs to list, authorize and delete them.

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | TEXT | PK | `spi_` + 16 random bytes (base64url) |
| `added_by` | TEXT | NOT NULL REFERENCES `users`(id) ON DELETE CASCADE | Who added it (exposed as `addedBy` role) |
| `created_at` | INTEGER | NOT NULL | Server time when added — used for display order, day grouping and keyset paging (`(created_at DESC, id DESC)`) |
| `updated_at` | INTEGER | NOT NULL | Same as `created_at` (items are immutable; captions live inside the encrypted `meta` blob) |
| `full_bytes` / `thumb_bytes` / `meta_bytes` | INTEGER | NOT NULL | Ciphertext byte sizes (all the server knows about the content) |
| `owner_favorited_at` | INTEGER | NULL (added by 0014) | When the owner liked ("flamed") this picture; NULL = not liked. Exposed as `likes.owner` / caller's `favorite` |
| `partner_favorited_at` | INTEGER | NULL (added by 0014) | When the partner liked this picture; NULL = not liked. Exposed as `likes.partner` / caller's `favorite` |

Index: `spicy_items_created(created_at DESC, id DESC)`. No caption, MIME type, dimensions, filename or location columns exist — those are inside the encrypted `meta` blob (client-side: `{ v: 1, caption, width, height }`). Likes (`owner_favorited_at` / `partner_favorited_at`, `PATCH /spicy/items/{id}/favorite`, filtered list via `likedBy`) are per-person metadata only — they never touch the ciphertext files and reveal only which role liked which opaque item id. Deleting the row also removes the three files; either person can delete any item.

### 3.19 `spicy_notes`

Shared Spicy notes (migration `0012_spicy.sql`), stored encrypted.

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `id` | TEXT | PK | `spn_` + 16 random bytes |
| `added_by` | TEXT | NOT NULL REFERENCES `users`(id) ON DELETE CASCADE | Original author (kept when the other person edits the note) |
| `body` | TEXT | NOT NULL | base64(`12-byte IV ‖ AES-GCM(CEK, UTF-8 note) ‖ tag`), max 128 KiB ciphertext. The server never sees the plaintext or transforms the body |
| `created_at` | INTEGER | NOT NULL | Created time — notes are listed newest first |
| `updated_at` | INTEGER | NOT NULL | Last edit time (a fresh IV/ciphertext is sent on every edit) |

Index: `spicy_notes_created(created_at DESC, id DESC)`. Either person can create, edit or delete any note.

---

## 4. Derived read models (no extra tables)

### 4.1 Status cards (`GET /api/v1/status` — symmetric)

`getPersonStatus(targetRole, viewerIsSelf)` builds the same `PersonStatus` shape for either person. `GET /status` returns `{ self: getPersonStatus(callerRole, true), other: getPersonStatus(otherRole, false), unreadCount, serverTime }`.

| Field | Query (for the target person `T`) |
|---|---|
| `displayName` | `users.display_name` where role = `T.role` |
| `lastSeenAt`, `appState` | latest device row for `T` (max `last_seen_at`) |
| `batteryPct`, `charging` | same row, if allowed and `battery_updated_at` within 30 min, else `null` |
| `heartRate` | latest `heart_rate_samples` row for `T` if allowed, else `null` |
| `location` | latest `location_samples` row for `T` if allowed, else `null` |
| `sharing` | `T`'s row of `sharing_settings` (always returned so the UI can explain "paused") |
| `sampleCount24h` | count of `T`'s samples in the last 24 h — `0` when the other person views a paused `T` |

**`self` = raw** (own data is never filtered: allowed flags all true). **`other` = filtered by `T`'s sharing settings**, regardless of who is viewing: **paused = everything hidden** (`location_enabled = 0` forces `location`, `batteryPct`, `charging`, `heartRate` and `sampleCount24h` to `null`/`0`), otherwise `share_battery` / `share_history`-independent location / `share_heart_rate` apply to their fields. Both people's Home screens show the `other` card; the live map and Settings read both.

Presence label is computed client-side: `now − lastSeenAt ≤ 90 s && appState === 'foreground'` ⇒ "Active now", else "Last seen …". An expired heartbeat is **never** shown as "offline".

### 4.2 Latest spots + location requests (no live-map tracks)

Live-map location **history** was dropped on 2026-12-26: the live map shows only each person's **latest** spot, taken from `GET /status` (`self.location` and `other.location`, the latter filtered by the other person's `location_enabled`). `GET /telemetry/locations` (the old track endpoint) no longer exists (405). `location_samples` still stores uploaded samples, but the API exposes only: the latest row per user (in `/status`), the 24 h count (`sampleCount24h`), and delete-own-history. Samples older than the latest are never returned. The optional push hint `type: "location_request"` (from `POST /telemetry/request`) asks the other person's app to take a fresh fix — it is not stored in the database.

### 4.3 Picture history (`GET /api/v1/history/photos`)

Both people get the same data (the pair's pictures are shared):

```
before = query.before (optional seq, exclusive)
SELECT ... FROM messages m JOIN users u ON u.id = m.sender_id
 WHERE m.kind = 'picture' [AND m.seq < before]
 ORDER BY m.seq DESC LIMIT limit + 1        -- limit default 100, max 200
hasMore = rows.length > limit; photos = rows.slice(0, limit) mapped like Message
```

Each `Message` carries its `location` (`{lat, lon, accuracyM, source}` or `null`) and `media`. `unreadCount` in `GET /status` and `GET /messages` is the caller's own unread count for **both** roles (`sender_id != caller AND read_at IS NULL`).

### 3.19 `games` (migration `0022_mini_games.sql`)

One row per mini-game started from the Home library; **at most one row with `status = 'active'`** (partial unique index `games_single_active` on `status WHERE status = 'active'`). Columns: `id` (PK `gam_…`), `game_type` (`tic-tac-toe | checkers | battleship | power-4`), `status` (`active | finished | abandoned`), `state_json` (complete module state; every state carries the required `last_move` property), `last_move_json` (`NOT NULL` copy of `state.last_move`, JSON `null` before the first move), `turn_role`, `winner_role`, `created_by` (role), `created_at`, `updated_at`, `finished_at`. Starting a new game marks any existing active row `abandoned` (and sets `finished_at`) in the same transaction before inserting the new active row; finished/abandoned rows stay as history (no retention job removes them). Battleship snapshots are redacted per viewer by the game module before leaving the server (opponent unsunk ship cells hidden, placement last-move coordinates stripped). Mini-game Chat link cards (v0.3.16) add no server table or column: they travel only inside the opaque encrypted Chat message payload (`game`: action, game titles and for moves the public last-move description plus the mover's role) and resolve the live game through the same redacted `/games/current` response.

### 3.20 `game_votes` (migration `0023_game_votes.sql`)

Open offers to stop the active game and start another one (one row per vote): `id` (`gvt_…`), `game_id` → `games(id)` (`ON DELETE CASCADE`), `proposer` (role), `target_game_type`, `status` (`pending | accepted | declined | cancelled`), `created_at`, `resolved_at`, `resolved_by` (role). **Partial unique index `game_votes_single_pending` on `status WHERE status = 'pending'`** enforces at most one open vote globally (a new offer cancels/replaces the previous pending one; the proposer repeating the same offer is idempotent). Accepting (only by the other person) marks the vote `accepted`, the old game `abandoned` with `finished_at`, and inserts the new active game in one transaction; declining/cancelling leaves the active game untouched. An open vote is also cancelled when the active game finishes, is resigned, or is replaced. Votes have no retention job (install reset clears them with the DB).

### 3.21 `flights` and `flight_positions` (migration `0024_flights.sql`)

One row per flight added by either person: `id` (`flt_…`), `flight_number` (normalized IATA/ICAO e.g. `BA117`/`BAW117`, or **empty string** for a manual entry without a flight number), `callsign_icao`, `callsign_iata`, airline (`airline_name`, `airline_iata`, `airline_icao`), origin/destination airport snapshot (`*_iata`, `*_icao`, `*_name`, `*_city`, `*_country`, `*_lat`, `*_lon`; manual overrides are resolved from the bundled OurAirports dataset `src/lib/server/data/airports.json` and replace the queried route values; snapshots are also canonicalized against OurAirports on create and on every API read, so legacy/adsbdb coordinates for the same IATA/ICAO code always resolve to one consistent point), `departure_at` (UTC ms of the user-chosen date/time), `status` (`scheduled | active | landed`), `added_by` (role that added it — the client paints the route with that person's accent colour), `created_at`, `updated_at`, `takeoff_at`, `landed_at`, latest live telemetry (`last_seen_at`, `live_lat`, `live_lon`, `altitude_ft`, `ground_speed_kt`, `heading_deg`, `vertical_rate_fpm`, `on_ground`, `icao24`, `registration`, `aircraft_type`) and `last_polled_at`. Rows with an empty `flight_number` are always `landed`/history-only and are skipped by the live poller; `PATCH /flights/{id}` can correct origin, destination and departure date/time on any existing row. At most **4** rows may be `scheduled`/`active` at once (enforced in the create transaction; `landed` history-only rows don't count). A server-side poller moves `scheduled → active` when the aircraft is airborne (sets `takeoff_at`), `active → landed` when it is on the ground within 25 km of the destination (sets `landed_at`), and can also land a scheduled flight seen on the ground at the destination after departure; `PATCH /flights/{id}` allows manual `landed`/`active`/`scheduled` and departure edits. Flights are never auto-pruned (history stays until deleted; deleting a flight cascades its positions).

`flight_positions` stores sampled public ADS-B points (`flight_id` → `flights(id)` `ON DELETE CASCADE`, `recorded_at`, `lat`, `lon`, `alt_ft`, `ground_speed_kt`, `heading_deg`, `on_ground`), appended when the aircraft moves ≥1.5 km, changes ground state, or ≥5 min passed; max 1000 points per flight (oldest pruned). The map endpoint thins tracks to 160 points per flight. Flight data is public ADS-B/route data fetched from free adsbdb.com + adsb.lol; no user identifiers or locations are stored or sent upstream.

### 4.4 Pair state (no extra table)

`Me.partner.claimed` = `users.claimed_at IS NOT NULL` for the other role. `Me.partner.invite` = `{ id, expiresAt }` of the newest unused, unexpired `person` invite for that role while the account is unclaimed (computed in `getMe` from `invites`; never the code/hash) — `null` once they join or when no live link exists. **Fresh install** = `users.claimed_at IS NULL` for both rows; `getInstallState()` returns `{ firstAccountAvailable: true }` for that state only (rows are seeded with neutral placeholders `Me` / `Partner` by `ensureInstallRows`, so an empty migrated DB works without `npm run setup`). `POST /auth/first-account` claims `usr_owner` and sets its display name in the same transaction that mints the partner's 24-hour `person` invite, so after the first account exists `firstAccountAvailable` is `false` forever. `Me.partner.claimed` drives the Home "Invite your person" card and the Settings → Devices invite block for either person while the other has never joined; once both claimed, the only in-app links are own-account `device` links. A reset empties every table and restores the same fresh state (both rows unclaimed, placeholder names, default sharing rows).

---

## 5. Retention & cleanup

| Job | Frequency | Statement / action |
|---|---|---|
| Location retention | hourly + at boot | `DELETE FROM location_samples WHERE recorded_at < now − LOCATION_RETENTION_DAYS × 86 400 000` (default 30 days) |
| Interaction retention | on every new message + hourly + at boot | `DELETE FROM messages WHERE kind IN ('silent','notify') AND seq NOT IN (SELECT seq FROM messages WHERE kind IN ('silent','notify') ORDER BY seq DESC LIMIT ?)` with `MESSAGE_RETENTION_COUNT` (default **200**, `0` = off). Pictures and drawings (`kind IN ('picture','drawing')`) are never pruned and never counted. Deleting old text rows cascades their `push_jobs` (FK `ON DELETE CASCADE`); no files are involved |
| Push log pruning | hourly | `DELETE FROM push_jobs WHERE status IN ('sent','failed','cancelled') AND created_at < now − 30 days` |
| Orphan media | hourly | Media rows with no referencing message **and no referencing trip photo** (`NOT EXISTS` in `messages` and `trip_images`) and `created_at < now − 24 h`: delete files, then row |
| Expired derivative cache | hourly (+ on read) | Rows in `media_cache` with `cached_until > 0 AND cached_until <= now`: delete the cached file in `DATA_DIR/cache/media` and the row. A request that finds its cached entry expired also drops the stale file immediately. Deleting a media row removes its cache file + row (FK cascade) |
| Expired invites | daily | `DELETE FROM invites WHERE expires_at < now − 7 days` |
| Revoked sessions | hourly | `DELETE FROM sessions WHERE revoked_at IS NOT NULL AND revoked_at < now − 30 days` — sessions are **never** deleted or rejected for age (`expires_at` is ignored; 0 = never) |
| Dead subscriptions | on error | `disabled_at` set by worker (row kept for the owner's Devices screen, removable with the device) |
| Spicy items / notes (not pruned) | on demand | Not touched by retention or media-orphan jobs. `DELETE /spicy/items/{id}` removes the row + its 3 ciphertext files; `DELETE /spicy/notes/{id}` removes the note; `DELETE /spicy` erases all rows, the key row and `DATA_DIR/spicy/`. Backups copy the encrypted files (`spicyFiles`), install reset moves the whole data dir |

"Delete location history" (either person, in-app) runs `DELETE FROM location_samples WHERE user_id = <caller>` immediately and bumps that person's sharing epoch; location never persists beyond in-memory state + the IndexedDB outbox, which is cleared for that person.

**Install reset** (`POST /api/v1/admin/reset` or `npm run reset -- --yes`) is not a retention job: the whole `DATA_DIR` (DB incl. WAL/SHM + `uploads/`) is moved into `${BACKUP_DIR}/reset-<stamp>/data` (never auto-pruned), and the database is recreated from the migrations with the two unclaimed placeholder accounts and default sharing rows. `.env` is untouched.

---

## 6. Media deletion rules

- Deleting a message (`DELETE /api/v1/messages/:seq`) sets `media_id` to NULL via FK; the service then checks whether any message still references that media. If none: delete `<key>-full.jpg` (legacy `.webp`), `<key>-thumb.webp`, any cached derivative in `DATA_DIR/cache/media` and the `media` row (which cascades `media_cache`). Deleting a picture message also removes it from History (timeline and map). Either person may delete any message.
- Deleting a trip photo (`DELETE /api/v1/trips/{id}/images/{imageId}`) deletes the `trip_images` row, then deletes the media row + files when no message or trip photo references the media anymore (`deleteMediaIfUnreferenced` checks both). Deleting a trip cascades its `trip_images` rows and runs the same cleanup for every photo. Deleting a message or a trip never removes media still used elsewhere.
- Uploaded media that is never attached to a message or a trip is removed by the orphan job after 24 h.
- Filesystem writes are atomic: write to `<file>.tmp`, `fs.rename()` into place, then insert the DB row; if the DB insert fails, unlink the files.
- `sha256` of the canonical EXIF-free normalised JPEG is the **dedup key** for new picture uploads (pair-wide): a repeat upload is skipped with `409 duplicate_media` and never stores files or rows; videos are not deduplicated. **EXIF is kept** in the stored JPEG (`<key>-full.jpg`) and in the full-size WebP derivative: GPS tags, capture dates, camera make/model, lens… with Orientation reset to 1 and pixel dimensions updated. The 480 px thumbnail is metadata-free. The client re-attaches the original file's EXIF to the JPEG it uploads (raw APP1 copy for JPEG originals; piexifjs rebuild of GPS/date/make/model for HEIC/PNG/WebP) and removes the GPS IFD when the location switch is OFF (other EXIF tags stay). Location still lives on the message/trip row as before.

---

## 7. Backup & restore

- **Backup:** `scripts/backup.mjs` uses `node:sqlite`'s `backup()` (online, consistent even with WAL active) to write `${BACKUP_DIR}/backup-YYYYMMDD-HHmmss/app.db`, copies `DATA_DIR/uploads/` and adds `manifest.json` (row counts, mediaFiles); it keeps the newest 14 `backup-*` sets. **Reset sets** (`reset-<stamp>/data/app.db` + `data/uploads/` + `manifest.json`) are written by the in-app owner reset (move of the whole data dir) and `npm run reset`; they are intentionally **not** pruned by `npm run backup`.
- **Restore:** stop the service → copy the chosen `app.db` (from `backup-…/app.db` or `reset-…/data/app.db`) to `DATA_DIR/app.db` (remove stale `-wal`/`-shm`) → copy its `uploads/` to `DATA_DIR/uploads/` → start → `GET /api/v1/health` and spot-check a message with media. (A reset backup restores the install as it was just before the reset, including sessions.)
- Backups live outside `DATA_DIR` (e.g. `/var/backups/annoy`), ideally copied off-box. The restore drill is part of M7 acceptance.

---

## 8. Capacity & performance notes

| Data | Growth | 30-day size (est.) |
|---|---|---|
| Location samples | ≤ 288/day (theoretical max; v1 foreground-only is far lower) | ~8 640 rows, < 1 MB |
| Messages | tens per day | < 10 000 rows |
| Media | ~2–5 MB JPEG master + ~50 KB thumb per picture; optional cached WebP derivative (≤ 1200 px, tens of KB–hundreds of KB) only for images hit > 2×/day | dominated by pictures; cache lives in `DATA_DIR/cache/media` (excluded from the uploads count); disk usage shown in Settings → Data |
| Push jobs | ≤ messages × subscriptions (1–2) | pruned at 30 days |

All queries are indexed lookups against a single-user dataset; the synchronous `DatabaseSync` API is appropriate and avoids async transaction pitfalls. Write transactions are short (`BEGIN IMMEDIATE` for multi-statement writes such as message + jobs).


---

## Addendum — folded migrations 0015–0019 (v0.2.3–v0.2.21)

> Synced from change notes through `6ac8fc0`. Migration 0014 (`spicy_likes`) was already part of the v0.2.2 baseline. Current schema version: **19 migrations** (`tests/install.test.ts`).

### 0015_spicy_ratings.sql (v0.2.3)

- `spicy_items` gains `owner_rating INTEGER CHECK (owner_rating IS NULL OR owner_rating BETWEEN 0 AND 5)` and `partner_rating` (same check). `NULL` = ungraded; 0–5 = grade. Only the non-uploader writes their column (server-enforced 403 for the uploader), so one effective grade exists per picture; additive metadata only (ciphertext untouched).

### 0016_voice_messages.sql (v0.2.4)

- Rebuilds `messages` to add `'voice'` to the `kind` CHECK (existing rows, AUTOINCREMENT sequence intact); `push_jobs` rows are copied to a temporary table before the drop and restored afterwards (pending pushes survive; indexes recreated; `ON DELETE CASCADE` preserved).
- `media.duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms > 0)` — voice recording length in ms; `NULL` for pictures/videos/drawings.
- No new tables for voice; audio files are stored under `DATA_DIR/uploads` via the existing media pipeline (original bytes + Range streaming, no thumbnail).

### 0017_spicy_notifications.sql (v0.2.7)

- Rebuilds `push_jobs` with nullable `message_seq` (keeps `ON DELETE CASCADE` for message jobs), plus `hint_json TEXT` and `UNIQUE (message_seq, subscription_id, provider)`; existing message jobs copied with `hint_json = NULL`; `push_jobs_due` recreated. Non-message jobs (Spicy/Chat) store `message_seq = NULL` + `hint_json`.
- `users.spicy_notifications INTEGER NOT NULL DEFAULT 1 CHECK (spicy_notifications IN (0, 1))`.

### 0018_storage_usage.sql (v0.2.9)

- `media.thumb_size_bytes INTEGER CHECK (thumb_size_bytes IS NULL OR thumb_size_bytes >= 0)` — exact stored WebP thumbnail/poster length (voice = 0; legacy NULL rows are backfilled once at boot by the `2027-01-01-media-thumb-sizes` data migration, with a lazy disk-read fallback kept as a safety net).
- New singleton cache table `storage_usage (id INTEGER PRIMARY KEY CHECK (id = 1), total_bytes, uploads_bytes, spicy_bytes, cache_bytes, database_bytes, other_bytes, computed_at)`.

### 0019_chat_relay.sql (v0.2.11)

- `chat_blobs (id TEXT PRIMARY KEY, sender_id REFERENCES users ON DELETE CASCADE, size_bytes CHECK >=0, created_at)` + `chat_blobs_created`.
- `chat_envelopes (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, sender_id REFERENCES users ON DELETE CASCADE, sender_device_id REFERENCES devices ON DELETE SET NULL, created_at, ciphertext BLOB NOT NULL)` + `chat_envelopes_created`.
- `chat_envelope_blobs (envelope_id REFERENCES chat_envelopes ON DELETE CASCADE, blob_id REFERENCES chat_blobs ON DELETE CASCADE, PRIMARY KEY(envelope_id, blob_id))` + `chat_envelope_blobs_blob`.
- `chat_receipts (envelope_id REFERENCES chat_envelopes ON DELETE CASCADE, device_id REFERENCES devices ON DELETE CASCADE, acked_at, PRIMARY KEY(envelope_id, device_id))` + `chat_receipts_device`.
- `storage_usage.chat_bytes INTEGER NOT NULL DEFAULT 0` — new Chat bucket for `DATA_DIR/chat`.
- Server DB stores **only** opaque encrypted envelopes/blobs and routing/ack metadata (ids, sender, sender device, sizes, timestamps). Plaintext messages, media, reactions, receipts, reply snapshots, MIME types and previews are never stored server-side.

### Device-side IndexedDB (not server schema)

- `annoy-me` DB v2: `chat_messages` (keyPath `id`, index `by_order = [createdAt, id]`) stores decrypted `ChatLocalMessage` (including reactions, status, and the `replyTo` snapshot — regular replies, legacy `sent` refs, and rich `sentItem` snapshots for "Answer in chat" from a sent message or trip photo/video; the snapshot's inline media is fetched from the existing authenticated `/api/v1/media/...` URLs and the card opens as an in-Chat Sheet) and `chat_blobs` (keyed `<messageId>:full` / `<messageId>:thumb`) stores plaintext decrypted Chat media blobs. No server schema change for rich answer quotes. `kv` on the same DB holds `chatKey { keyId, key: CryptoKey }` (Chat key, non-extractable) and `chatLocked` (manual lock flag) in addition to existing Spicy keys (`spicyKeyInfo`, `spicyDevice`, …).
- `annoy-me-notify` DB v1 (`keys` store, key `chatNotifyKey`) holds the raw 32-byte notification preview subkey for the service worker.
- Retention: Chat history is never synced to the server and is cleared by `clearLocalData()` on sign-out/session expiry/install reset; the server relay sweeps delivered envelopes (once every active device of both people acks) and expires envelopes after 7 days, orphan blobs after 24 hours.

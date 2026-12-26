# 09 — Roadmap, Phases & Test Strategy

Milestones are ordered so that something usable exists early (she can send you a notification before any telemetry work starts) and the riskiest platform pieces (Web Push in an installed PWA, image upload from iOS, foreground geolocation) are validated on real phones before polish.

Effort is a rough solo-dev estimate in focused days; total v1 (M0–M7) ≈ **10–11 days**, plus 0.5–1 day if the drawing stretch (M5b) is kept.

| Milestone | Theme | Effort | Ships |
|---|---|---|---|
| M0 | Foundations | 0.5 d | Repo, scaffold, config, DB, health, test harness |
| M1 | Identity & pairing | 1 d | Setup/invite scripts, redeem, sessions, devices, role guards, `/join` |
| M2 | PWA shell & install | 1 d | Manifest, icons, service worker, nav shell, install/help UX |
| M3 | Messages + Web Push | 2 d | Silent/notify messages, inbox, composer, push pipeline, real notification |
| M4 | Media | 1 d | Picture messages, private media pipeline, viewer |
| M5 | Telemetry, status card, map | 2 d | Sharing controls, heartbeat, foreground location, status card, map, retention |
| M5b | Drawing canvas *(stretch)* | 0.5–1 d | Draw → PNG → drawing message |
| M6 | Hardening & polish | 1 d | Security headers, rate limits, offline, a11y, settings completeness |
| M7 | Deploy & launch | 1 d | Production deploy, backups, Cloudflare, device checklist, launch |

---

## Implementation snapshot (2026-12-25)

Built in this workspace; see [13-design-review.md](./13-design-review.md) for the holes found along the way.

| Milestone | Status | Notes |
|---|---|---|
| M0 Foundations | **Done** | SvelteKit 3.7 scaffold (`sv create`), `vite.config.ts` (adapter-node, CSP, prod-only SW), `#lib/*` imports, config/logger/ids/http/guards/rate-limit, DB + `0001_init.sql`, health endpoint, vitest harness. `git init` still pending. |
| M1 Identity & pairing | **Done** | `setup.mjs` (seeds two unclaimed placeholder accounts), `invite.mjs`, invites/sessions/devices services, all auth/me/invites/devices endpoints, hooks (session, sliding cookie, CSRF origin check, headers), `/join` (first-account setup on a fresh install / paste link) + `/join/[code]` with optional display name, **first-run onboarding** (`/auth/state`, `/auth/first-account`: first account = user one + 24 h invite for user two), **install reset** (`/admin/reset` + `npm run reset`), `(app)` shell. |
| M2 PWA shell & install | **Done (Lighthouse runs pending)** | Manifest + 6 icons + favicon, offline page, hand-written SW (prod only, `$app/manifest`, `VAPID` key define), "Sticker & Ink" tokens + components, Pip/Icon sets, install card + `/help`, SPA shell (`ssr=false`), safe areas, dark/light. |
| M3 Messages + Web Push | **Done (provider logic tested; real-device push pending)** | Messages API (all kinds/validation/idempotency/paging/high-water read state), push hint builder + job queue + retries/disable + test endpoint + subscription upsert, SW push/click handlers, inbox + detail sheet + unread badge + deep link, composer (quiet/notify), sent history. |
| M4 Media | **Done** | `POST/GET /media` (sharp → WebP full 2560 + thumb 480, EXIF stripped, 415/413/422), client canvas downscale (HEIC-capable), picture composer, viewer, delete + orphan cleanup. |
| M5 Telemetry, status card, map | **Done** | Sharing API + `telemetryEpoch`, heartbeat + battery, batch upload with dedupe/clamp/drop reasons, partner-clipped track, status redaction, HR manual log, retention purge, client sampler + IndexedDB outbox, status card, map for both roles (Leaflet at the time; MapLibre + OpenFreeMap since DR-47), sharing settings UI, device/invite/data/settings screens. |
| M5b Drawing canvas | **Done** | `drawingEnabled: true`; `DrawingCanvas.svelte` (pointer drawing, Paper/Night backgrounds, 7-colour palette, eraser, undo, clear, 1024 px PNG export) in the composer's **Draw** tab; partner home tiles are now a 2×2 grid (Quiet note / Notify / Picture / Draw); `kind:'drawing'` uses the picture media pipeline; notifications "✏️ Sent you a drawing" or caption. Verified on a LAN-http origin (insecure context) end to end. |
| M6 Hardening & polish | **Partly done** | Done: production CSP + security headers, rate limits, logs, offline banner/cached read-only lists, role guards, delete confirmations, empty/error states, a11y basics (focus, labels, contrast, reduced motion), dev LAN origin rule (same-host origins accepted only outside production; `0.0.0.0` ORIGIN normalised), secure-context UUID fallback, push readiness notices, heart-rate UI hidden per request, **`controllerchange` update prompt** (build-id check via the worker's `get-version` message, foreground update check), **invite-link invalidation popup** on Home. Remaining: Playwright E2E + axe/Lighthouse runs, light-theme device pass, broader keyboard/screen-reader spot checks, `npm audit` in CI. **Deferred (not done, later):** data-export command — for now zip `data/` or run `npm run backup`. |
| **Reciprocal + History update** (post-v1 request) | **Done** | Messaging is reciprocal: both roles send/receive every kind; Inbox + Sent merged into one shared **Home** (`/`, `/?m=<seq>`), legacy `/inbox` `/sent` redirect; `read_at` = read by recipient, unread per user, `markRead` any role (high-water mark), delete = owner any / partner own; push jobs fan out to the recipient's subscriptions, payload URL `/?m=<seq>`, `PushNotice` + `PushControls` for both roles; **picture location toggle** (EXIF via `exifr` → device geolocation fallback → none; off = stripped) stored in `messages.photo_*` (migration `0002_photo_location.sql`); **History** (`/history`, `GET /api/v1/history/photos`) with day-grouped picture timeline + `PhotoMap` thumbnail pins → selected card → detail sheet. See [13 DR-28…DR-33](./13-design-review.md). |
| **Pair lock, never-expiring logins, Latest, Locket-style History, 3-tab nav** (post-v1 request) | **Done** | Invites carry a `kind`: `person` (first join, once ever — `users.claimed_at`, migration `0003_pair_lock.sql`) or `device` (adds a device to an existing account, never renames); after both people join, in-app person invites → `409 already_claimed` and device links for the other account → `403 forbidden`; either role can create a device link for **their own** account, see their own devices and delete their own devices (owner sees/deletes all); CLI `npm run invite` defaults to person while unclaimed / device afterwards and refuses `--kind person` on a claimed account; join page previews the link kind (`GET /api/v1/auth/invite`) and shows "Add this device." with no name field for device links; sessions never expire (`expires_at = 0`, no expiry check, cookie re-issued for 400 days once a day on use); Home gained a **Latest** strip (3 newest messages) and an owner "Your live map" card; History Timeline is a grid of square tiles grouped by month ("December 2026"); History Map has a horizontal photo rail; bottom nav reduced to Home · History · Settings and `/map` became a "Live map" page with a Home back link; fixed body-less DELETE requests from the PWA failing the JSON content-type CSRF guard. See [13 DR-34…DR-39](./13-design-review.md). |
| **Symmetric experience + gender-neutral copy** (post-v1 request) | **Done** | Both people now get the **same** experience: the other person's status card ("how they're doing") + live-map preview on Home for both; both share location/battery with each other (`sharing_settings` row per user — migration `0004_symmetric_sharing.sql`; sample/outbox/heartbeat/battery run for both; `GET /status` → `{ self, other, unreadCount }`, `other` always filtered by that person's own switches; `PATCH /settings/sharing`, `POST/DELETE /telemetry/locations` act on the caller; `GET /telemetry/locations?who=self|other`); Live map shows You (sky) + the other person (coral; markers only after DR-44) with the same sharing card / "Share now" for both; one unified Settings layout (Sharing · Notifications · Devices · History · Your name · Data & backups · Help & about); either person can delete any message/picture; all he/she/his/her/him copy replaced with they/them/their (status card, map, settings, composer, canvas, help, errors). See [13 DR-40…DR-43](./13-design-review.md). |
| **Live map: latest spots only + Request update! · History map limit · map copy review** (post-v1 request) | **Done** | Live-map **tracks/history dropped**: `GET /telemetry/locations` removed (405), `shareHistory`/`historyHours` removed from `SharingSettings`/Settings/API, `MapView` draws marker-only layers (You sky / the other person coral + accuracy circles). New **Request update!** button on the Live map (`POST /telemetry/request`, 5/min) sends the push hint `{ type: "location_request", title: "Location request", body: "<name> has requested a location update", tag: "location-request", url: "/" }` to the other person's subscriptions synchronously (reuses the test-notification sender; no push job rows); the SW shows it, posts `location-request` to windows and focuses/opens `/` on click; the recipient's app calls `telemetry.refreshNow()` (heartbeat + immediate `getCurrentPosition` sample if visible & sharing on, deferred until visible if backgrounded; boot sampler handles the cold-open case). **History map limit:** the History Map tab (pins, rail, badge, footer) shows only the newest `historyMapLimit` located pictures — default 30, per-user 1–100 in a new Settings → History card ("Photos on the map", `PATCH /me { historyMapLimit }`, `Me.config.historyMapLimit`, migration `0005_history_map_limit.sql` adds `users.history_map_limit`); the timeline stays unlimited. **Copy reviewed/shortened on the Live map** (eyebrow "live location", "{name}'s last spot: …", "{name} isn't sharing their location.", compact legend, "Sends {name} a notification to share a fresh spot.", "Sharing is on" card with "Updates every 5 min while this app is open. {name} can see your location." / "Your location is off", short footer). See [13 DR-44…DR-46](./13-design-review.md). |
| **Vector map reskin (MapLibre + OpenFreeMap) · precise pins + 15 % framing · interaction retention** (post-v1 request) | **Done** | **Maps:** Leaflet replaced by **MapLibre GL JS 6.23** + **OpenFreeMap vector tiles/glyphs** (`https://tiles.openfreemap.org`, OpenMapTiles schema, no API key). The app's own "Sticker & Ink" styles (`src/lib/client/map/style-light.json` / `style-dark.json`, 91 layers each, no POI icons/sprites/3D/hatches) are generated by `scripts/build-map-style.mjs` (`npm run map:style`) from OpenFreeMap Liberty and recoloured to the app tokens; the style follows `prefers-color-scheme` via `setStyle`. MapLibre loads dynamically through `#lib/client/map/mapkit.ts` (worker emitted by Vite as a same-origin asset → `setWorkerUrl`); CSP `connect-src https://tiles.openfreemap.org`, `worker-src 'self'`; attribution + zoom controls restyled. **Precise pins:** live spots are 44×56 teardrop SVG pins (`Marker anchor: 'bottom'`) whose tip lands on an 11 px ground dot at the exact coordinate, with accuracy circles drawn as GeoJSON polygons (re-added after each style load); History photos are 52×64 teardrop pins (circular thumb in the head) anchored by their tip. **Framing:** `fitMapPadded` calls `fitBounds` with **15 % padding on every side** (+ top headroom for the pin head) and `maxZoom` 15 (live) / 14 (photos); refits when a new pin appears; a single pin is centred. **Retention:** only the newest `MESSAGE_RETENTION_COUNT` (default **200**, `.env`; 0 = keep all) text interactions (`silent`/`notify`) are kept — enforced in `createMessage` + hourly maintenance via `pruneOldInteractions`; pictures and drawings are saved forever and never count; pruned text rows cascade their push jobs. See [13 DR-47…DR-49](./13-design-review.md), [ADR-0008](./adr/0008-vector-map-openfreemap.md). |
| **First-run onboarding + install reset** (post-v1 request) | **Done** | **Onboarding:** a fresh install needs no terminal — `/join` calls `GET /auth/state` and shows "You're first. This is your account." (`POST /auth/first-account`): the first account created is user one (`owner`) and in the same transaction gets a 24-hour single-use `person` invite link for user two; the link is kept in `freshInvites` and shown on Home's "Invite your person" card (Copy / Share; "New invite link" replaces it) and in Settings → Devices, which now shows the invite block to either role while the other is unclaimed. Home re-reads `/me` while waiting, removes the card and toasts "{name} joined! 🎉". Second call → `409 already_claimed`. Placeholders are neutral (`Me`/`Partner`, no more "Her"). **Reset:** `resetInstall()` behind owner-only `POST /api/v1/admin/reset { confirm: "RESET" }` (Settings → Data & backups → "Reset install…" sheet; type RESET) and `scripts/reset.mjs` (`npm run reset -- --yes`, interactive prompt otherwise): checkpoint + close the DB, move the whole `DATA_DIR` into `${BACKUP_DIR}/reset-<stamp>/data` with `manifest.json`, roll back on failure, bootstrap a fresh install (migrations + 2 unclaimed placeholders + sharing rows), clear cookie/rate limits; reset sets are never auto-pruned; `BACKUP_DIR` added to config. Client stops telemetry, clears local data, lands on `/join`; `(app)` layout now expires the session on any `am:unauthorized`. See [13 DR-50…DR-52](./13-design-review.md), [ADR-0009](./adr/0009-first-run-onboarding-and-install-reset.md). |
| **Update prompt + invite-link invalidation popup** (post-v1 request) | **Done** | **Update prompt:** root layout listens for `controllerchange` (ignores the first worker that claims a fresh visit). After a replacement it asks the new worker for its build id (`get-version` message → `MessageChannel`, handled in `service-worker.ts`) and only shows **"A new version is ready"** (`UpdatePrompt.svelte`, butter banner above the bottom nav, **Reload** + dismiss) when the page is still running an older build — a plain reload that already loaded the new bundle shows nothing. While visible, the layout also calls `registration.update()` when the app returns to the foreground (at most every 30 min, prod only) so a long-lived open PWA notices a deploy. **Invite-link popup:** `Me.partner.invite` now carries `{ id, expiresAt }` of the live person invite (never the code); Home reconciles it with the held `freshInvites` link on every `/me` refresh while user two hasn't joined and pops a `Sheet` — **"Your invite link expired"** or **"Your invite link was replaced"** — with **Create a new 24-hour link** / **Not now** (once per dead link, deduped by id). Replacing a link on purpose from the card/Settings marks the old one superseded (no popup). When the URL is no longer in memory but a link is live, the card says "A link is already active — it expires in …". **Not done (deferred):** a data-export command (`npm run export`) — for now exporting is just copying/zipping `data/` or `npm run backup`; docs corrected. See [13 DR-53…DR-54](./13-design-review.md). |
| M7 Deploy & launch | **Not started** | `deploy/` files (systemd, Docker, tunnel example), Cloudflare config, backup restore drill, real iPhone/Android checklist, launch. |

**Test count today:** 70 passing in 7 files (`npm test`): `push-hints` (message matrix + `buildLocationRequestHint` + `push_disabled` guard), `rate-limit`, `auth` (pair lock, invite kinds/preview, device links, scoped device lists, never-expiring sessions, per-user `historyMapLimit` config/clamping, **first-account onboarding** — first account = owner + 24 h invite link for user two, older unused invites replaced, `409` once either account joined, link single-use, **`partner.invite`** exposes only the live person invite id + expiry to the other side), `messages` (reciprocal thread, per-user unread + high-water read state for both roles, picture location validation/storage, photo history from both senders + paging, either person can delete any message, media cleanup, interaction retention — newest N text interactions kept, pictures/drawings untouched, auto-prune on insert, 0 = off), `telemetry` (per-person sharing rows, heartbeat battery for either person, batches per person/epoch, symmetric status cards, per-person history deletion and retention), `media` (drawing-kind creation + `drawingEnabled` in `/me`), `install` (**reset** — whole data dir moved into `reset-*/data` + manifest, old DB intact in the backup, fresh DB with two unclaimed placeholders and zero rows / 5 migrations, old sessions dead, onboarding works again, a second reset never overwrites the first backup). `npm run check`: 0 errors / 0 warnings. Production build verified. Latest live pass (temporary production server `:5185`, temp `DATA_DIR`/`BACKUP_DIR`, `PUSH_ENABLED=false`): **onboarding + reset** — fresh DB → `GET /auth/state` → `{ firstAccountAvailable: true }` → `/` redirected to `/join` showing "You're first. This is your account."; creating "Alex" / "Test phone" landed on Home with the "Invite your person" card and a 24 h invite URL (`preview` → `{ kind: "person", role: "partner" }`); the join page showed "You've got an invite."; redeeming it as "Sam" / "Sam iPhone" made Home drop the card within one poll, show "annoy Sam" and toast "Sam joined! 🎉"; a second `POST /auth/first-account` → `409 already_claimed`, state `false`, reusing the invite → `410 invite_used`, `POST /admin/reset` as Sam → `403 forbidden`; owner Settings showed "Sam has joined — both accounts are locked" and the "Start over" block; the reset sheet (type RESET) → toast with the backup path and `/join` back on the first-account form; backup `reset-…/data/app.db` kept Alex/Sam + 2 devices + 2 sessions + 1 used invite while the fresh DB had 0 devices/sessions/invites/messages, both placeholders unclaimed, 5 migrations and 2 sharing rows; `/me` without cookie → `401`, state → `true`; CLI `npm run reset` refused without `--yes` in a non-TTY and `--yes` wrote a second reset set and bootstrapped a fresh install. Earlier live pass (`:5184`, `MESSAGE_RETENTION_COUNT=5`): **maps** — production build with CSP loaded MapLibre + OpenFreeMap TileJSON, vector tiles and Noto Sans glyphs (200s, zero console/CSP errors); Live map rendered the reskinned basemap in dark and light, 2 teardrop pins (sky You / coral Sam) at 15.1 % from each side in a 517×342 map, History Map framed 3 photo pins with selection + rail card; **retention** — 8 text interactions with `MESSAGE_RETENTION_COUNT=5` left the newest 5 while all 4 pictures stayed. Earlier passes: symmetry + gender-neutral copy; pair lock/sessions; Latest/History tiles; reciprocal thread + picture location/History; live-map latest spots + Request update! + History map limit.

**Deferred / not done (later):** a data-export command (`npm run export`, e.g. a zip of the DB dump + media). For now an export is just copying/zipping the `data/` directory (`app.db` + `uploads/`) or running `npm run backup`; the earlier claim in 08 §9 that `scripts/export.mjs` exists was wrong and has been corrected.

**Earlier count (previous round):** 65 passing in 6 files (`npm test`): `push-hints` (message matrix + `buildLocationRequestHint` + `push_disabled` guard), `rate-limit`, `auth` (pair lock, invite kinds/preview, device links, scoped device lists, never-expiring sessions, per-user `historyMapLimit` config/clamping), `messages` (reciprocal thread, per-user unread + high-water read state for both roles, picture location validation/storage, photo history from both senders + paging, either person can delete any message, media cleanup, **interaction retention** — newest N text interactions kept, pictures/drawings untouched, auto-prune on insert with the configured limit, 0 = off), `telemetry` (per-person sharing rows, heartbeat battery for either person, batches per person/epoch, symmetric status cards — `self` raw / `other` filtered by their own switches, per-person history deletion and retention), `media` (includes drawing-kind creation through the media pipeline and `drawingEnabled` in `/me`). `npm run check`: 0 errors / 0 warnings. Production build verified. Latest live pass (temporary production server `:5184`, temp `DATA_DIR`, `MESSAGE_RETENTION_COUNT=5`): **maps** — production build with CSP loaded MapLibre + OpenFreeMap TileJSON, vector tiles and Noto Sans glyphs (200s, zero console/CSP errors in the current document); Live map rendered the reskinned vector basemap in dark mode (checked) and light mode (browser forced to light), with 2 teardrop pins (sky You / coral Sam) + ground dots + accuracy circles (coral ring around Sam, sky ring around You); in a 517×342 px container the coordinates sat at x = 78 / 439 px (15.1 % from each side) and the pin boxes were 56 px from the left/right edges; History Map tab framed 3 photo pins (Paris ×2, London) with the pin tip on the coordinate, top pin head 10 px below the edge (coordinate 74 px ≈ 17 % from top), selected London pin got the coral outline and its rail card `photo-card-3` got the selected border; attribution control read "OpenFreeMap © OpenMapTiles Data from OpenStreetMap", zoom buttons restyled (+/−), footer "Map data © OpenStreetMap contributors · Tiles by OpenFreeMap · 3 of 4 pictures have a location". **Retention** — with `MESSAGE_RETENTION_COUNT=5`, 8 API-created text interactions (alternating quiet/notify) left the newest 5 (seqs 8–12, "interaction 4"…"interaction 8") while all 4 pictures (3 located + 1 plain) stayed in the DB. Earlier live pass (temporary production server `:5183`, temp `DATA_DIR`): `/me` → `config.historyMapLimit` 30; `PATCH /me { historyMapLimit: 2 }` → config 2, display name untouched, partner still 30; 0/101/1.5/empty → 400; `PATCH /settings/sharing { shareHistory: true }` → 400 (unknown-only); sharing keys = `locationEnabled, shareBattery, shareHeartRate, telemetryEpoch, updatedAt`; `GET /telemetry/locations` → 405; `POST /telemetry/request` with push disabled → `400 push_disabled` ("Notifications are not set up on this server.") and rate limit → `429 rate_limited` after 5/min; seeded 4 located + 1 unlocated pictures → History Map tab with owner limit 2 showed **2** pins/rail cards, badge "Map 2", footer "newest 2 of 4 located pictures (change the limit in Settings)"; Settings → History input 2 → changed to 3 → "Saved" → History map showed 3 pins/rail cards and "newest 3 of 4 …"; Live map showed 2 markers (sky You / coral Sam), no polylines (2 accuracy-circle paths only), legend "You · 2 min ago / Sam · 1 min ago", concise sentence "Sam's last spot: 51.5000, -0.1200 · 1 min ago", "Sends Sam a notification to share a fresh spot." + **Request update!** button → click → toast "Notifications are not set up on this server." (button returned to "Request update!"). Migration 0005 applied to the real `data/app.db` (column added; data untouched). Earlier passes: symmetry + gender-neutral copy; pair lock/sessions; Latest/History tiles; reciprocal thread + picture location/History. Latest live pass (temporary production server `:5182` with its own `DATA_DIR` + API script + in-app browser): both heartbeats with battery (owner 78%, partner 54% + charging) → each `/status` shows `self` raw and `other` with the other's battery; partner `PATCH shareBattery=false` hides only her battery from the owner (owner's own stays 78; partner's own stays 54); both upload their own location batches → owner sees partner's spot/track (`51.51,-0.13`, `who=other` 2 points) and vice versa (`48.86,2.36`); `who=self` returns own raw track; partner pauses → owner's `other` is fully paused (location/battery/count null/0, track empty) while partner's `self` still has her data; partner deletes her history → only her samples go and only her epoch bumps; partner deletes an owner message → 204; browser: partner Home shows "HOW THEY'RE DOING / Alex / 48.8600, 2.3600 / 78%" + "Open the live map", owner Home shows "HOW THEY'RE DOING / Sam / No location yet / battery 61%" — no pronoun hits; partner Settings and owner Settings show the same six cards (Sharing · Notifications · Devices · Your name · Data & backups · Help & about) with role-appropriate scoping; Live map renders the other person's coral pin + track and legend ("You · no spot yet / Alex · updated 20 min ago") for the partner and the owner's sky pin + "Sam · no spot yet" for the owner; migration 0004 applied to the real `data/app.db` (partner sharing row added; messages/media/devices untouched). Earlier passes: pair lock + never-expiring sessions + Latest + History tiles/rail; reciprocal thread + EXIF/device/no-location pictures + History; LAN-http insecure-context pass; prod CSRF strictness.

---

## M0 — Foundations

**Goal:** a booting SvelteKit app on Node with a working SQLite layer and test harness.

Tasks
- [ ] `git init`; add `.gitignore` (`node_modules/`, `.svelte-kit/`, `build/`, `.env`, `data/`, `test-results/`, `playwright-report/`), `.gitattributes` (LF), `.node-version` (`26`), README (run instructions).
- [ ] Note the Node PATH gotcha: `C:\Program Files\nodejs` must be on `PATH` for `npm` scripts (or invoke `npm.cmd` by full path).
- [x] Scaffold: `npx sv create . --template minimal --types ts --no-add-ons --install npm` → add `@sveltejs/adapter-node`, Tailwind 4, Fredoka. **Verified against installed SvelteKit 3.7 / Vite 8.4 / Svelte 5.63 / TS 6.0:** config lives in `vite.config.ts`; service worker is `src/service-worker.ts` importing `$app/manifest`; server/shared imports use `#lib/*.ts` subpath imports (not `$lib`); hooks are `src/hooks.server.ts` with `Handle` from `@sveltejs/kit/hooks`; CSP via `sveltekit({ csp })`. Findings recorded in [13 §3](./13-design-review.md#3-implementation-notes-that-changed-the-plan).
- [x] Dependencies actually installed (latest): runtime `@sveltejs/adapter-node zod web-push sharp maplibre-gl idb @fontsource-variable/fredoka` (Leaflet was removed when the vector maps landed); dev `tailwindcss @tailwindcss/vite vitest @types/node @types/web-push` (no `pino`, no ESLint/Prettier, Playwright deferred to M6). `sharp` prebuilt binary confirmed working on Windows + Node 26.
- [x] `src/lib/server/config.ts`: Zod-validated env (`NODE_ENV` defaults to production, `PORT`, `ORIGIN`, `DATA_DIR`, `BACKUP_DIR`, `VAPID_*`, `PUSH_ENABLED`, `LOCATION_RETENTION_DAYS`, `MESSAGE_RETENTION_COUNT`, `SESSION_TTL_DAYS`, `LOG_LEVEL`); simple `.env` loader that never overrides existing env; fails fast with readable errors.
- [x] `src/lib/server/logger.ts`: built-in JSON logger (level filter; callers pass safe fields only).
- [x] `src/lib/server/db/index.ts`: open `DatabaseSync`, pragmas, migrations from `migrations/*.sql` via `import.meta.glob(..., '?raw')` applied in a transaction and recorded in `schema_migrations`; `tx()` helper. `0001_init.sql` matches [03](./03-data-model.md) including `sharing_settings.telemetry_epoch`.
- [x] `src/lib/server/http.ts` + `guards.ts`: `json()`, `noContent()`, `ApiError`, `api()` wrapper, `parseJson()`, `requireAuth()`, `requireOwner()`, `clientIp()`, `parseSeq()`.
- [x] `GET /api/v1/health`; `hooks.server.ts` (workers start, CSRF/origin check, session + sliding cookie, security headers); `+layout.ts` `ssr = false`.
- [x] Test harness: `vitest.config.ts` (node env, `tests/setup.ts` creates a temp `DATA_DIR` + `BACKUP_DIR` per test file, isolate), `tests/helpers.ts` (seed pair, fake devices/auth contexts); scripts: `dev`, `build`, `preview`, `start`, `check`, `test`, `setup`, `invite`, `backup`, `reset`, `push:reset`, `map:style`.

**Deliverable:** `npm run dev` serves a placeholder PWA shell; `curl /api/v1/health` → `200`; `npm run build && npm start` works; `.env.example` complete.
**Acceptance:** migrations apply cleanly to a fresh file; unit test + one health integration test pass; no secrets required for health.

---

## M1 — Identity & pairing

**Goal:** two people can each get a device session through one-time links; roles are enforced server-side.

Tasks
- [x] `scripts/setup.mjs`: generates `.env` if missing (VAPID keys via `web-push`), creates DB, seeds the two unclaimed accounts (neutral placeholders `Me` / `Partner`) + default `sharing_settings`; `scripts/reset.mjs` (`npm run reset -- --yes`) moves the data dir into `reset-<stamp>/` and bootstraps a fresh install.
- [x] First-run onboarding: `GET /auth/state`, `POST /auth/first-account` (first account = `owner`, auto 24 h `person` invite for the partner), `/join` setup screen, Home "Invite your person" card, invite block for either role in Settings.
- [x] Install reset: `resetInstall()` + `POST /admin/reset` (owner, `confirm: "RESET"`) + Settings sheet + `npm run reset`; backup set `reset-<stamp>/{data/, manifest.json}` under `BACKUP_DIR`.
- [ ] `scripts/invite.mjs --role owner|partner [--name …]`: mints an invite, prints `https://<ORIGIN>/join/<code>` (and the code), optionally starts nothing else.
- [ ] Auth service + repos: invites (hash, TTL, single-use transaction), sessions (hash, sliding expiry), devices.
- [ ] Endpoints: `POST /auth/redeem`, `POST /auth/logout`, `GET /me`, `PATCH /me`, `GET/POST /invites`, `GET /devices`, `DELETE /devices/{id}`.
- [ ] `hooks.server.ts`: parse `__Host-session`, load session/device/user into `locals`, reject stale/revoked; attach `securityHeaders`; origin check for `/api/*` mutations.
- [ ] `/join/[code]` page (form → redeem → onboarding card placeholder); authenticated shell `(app)/+layout` with role-based redirect; minimal `/settings` showing "Devices" list.
- [ ] Tests: invite redeem happy path, reuse → 410, expired → 410, unknown → 400, rate limit 429; role guard matrix for M1 endpoints; logout/revoke invalidates cookie immediately.

**Acceptance:** owner invite URL from CLI opens on Android Chrome, redeems, lands in shell; partner invite opens in an iOS Safari profile (or WebKit emulation), redeems; removing a device logs it out on next request; partner calling `/invites` or `/devices` gets `403`.

---

## M2 — PWA shell & install

**Goal:** installable PWA with navigation, theme, offline fallback, and install guidance for both platforms.

Tasks
- [x] `static/manifest.webmanifest` + icons (192/512/maskable/apple-touch/badge) via `scripts/make-icons.mjs`; `app.html` iOS meta + theme colors; `viewport-fit=cover`.
- [x] `src/service-worker.ts`: precache `immutable` + `assets` from `$app/manifest`, cache-first for precached files, network-first navigations with `/offline.html` fallback, old-cache cleanup on `activate`, `skipWaiting` + `clients.claim`, `get-version` message for the update prompt. Registered in production only (`serviceWorker.register` in `vite.config.ts`; guarded fallback in root layout).
- [ ] Design tokens (CSS custom properties, light/dark), base components (Button, Card, Sheet, Toast, Switch, BottomNav, TopBar, OfflineBanner, Spinner, EmptyState).
- [ ] Routes/skeletons: `(app)/+layout.svelte` bottom nav per role, `/` role router placeholders, `/inbox`, `/sent`, `/map`, `/settings`, `/help`; `/offline.html`.
- [ ] Install UX: `beforeinstallprompt` capture (Android), iOS standalone detection (`navigator.standalone`), install card + onboarding card, `/help` content ([05 §2.8](./05-pwa-client.md#28-help--install--notification-troubleshooting)).
- [ ] Viewport/safe-area polish; `prefers-color-scheme`, `prefers-reduced-motion`; root `+layout.svelte` loads session client-side (`GET /me`) and handles 401 → `/join`.

**Acceptance:** Lighthouse (via in-app browser or Chrome DevTools) reports installable PWA; app opens in standalone on both phones; airplane-mode reload shows offline page/banner; bottom nav reflects role; no console errors.

---

## M3 — Messages + Web Push (core annoyance loop)

**Goal:** she can send a silent note or a real notification; he gets it with the PWA closed and reads it in the inbox.

Tasks
- [ ] Message service + repos; `POST /messages` (silent/notify first, picture/drawing rejected until M4/M5b), `GET /messages` (after/before/limit, role scoping, `unreadCount`), `GET /messages/{seq}`, `POST /messages/read`, `DELETE /messages/{seq}`; idempotent `clientId`.
- [ ] Push: `PushProvider` interface, `webpush.ts`, payload builder, error classifier, `push_jobs` enqueue in the message transaction, worker loop (5 s tick, retries 30 s/2 min/10 min, disable on 404/410), `POST /push/test`.
- [ ] Subscription endpoints: `POST/DELETE /push/subscriptions`.
- [ ] Service worker: `push`, `notificationclick`, `pushsubscriptionchange`, `message` handling; badge helper.
- [ ] Client: `lib/client/api.ts`, `push.ts` (subscribe flow, harden for iOS standalone gate + key mismatch resubscribe), `db.ts` (kv, messages_cache), `sync.ts` (triggers + visibility polling), stores.
- [ ] Partner home: real `StatusCard` skeleton (shows "Sharing not set up yet" until M5), composer sheet (Quiet / Notify with preview toggle), recent sent; `/sent` with read state and delete.
- [ ] Owner `/inbox` list + detail sheet + `?m=` deep link + mark read + unread badge (`setAppBadge`), "Turn on notifications" card, `/settings` Notifications section (status, Send test, help links).
- [ ] Tests: message idempotency, role scoping, sync pagination, payload builder matrix, job enqueue rules, fake push service retries/disable, service worker unit-tested helpers where practical.

**Acceptance (real phones):** She sends a notify from iPhone PWA → his Android PWA (closed, screen locked) shows the notification; tapping opens `/inbox?m=<seq>` and marks read. Preview OFF → generic body. Silent note → no notification, appears on next open. Test notification from Settings arrives. Invalid/expired session gives clean redirect to `/join`.

---

## M4 — Media (pictures)

**Goal:** she can send a photo from her iPhone; it arrives private and compact.

Tasks
- [ ] Media service: magic-byte sniffing, `sharp` pipeline (auto-rotate, strip metadata, ≤ 2560 px WebP full, 480 px thumb, 25 MP limit), atomic file writes, `media` repo, orphan cleanup job.
- [ ] `POST /media` (multipart), `GET /media/{id}?variant=full|thumb` with auth + ETag/304; media info embedded in `Message.media`.
- [ ] `POST /messages` accepts `kind: picture` with `mediaId`; caption/preview rules; delete message cleans unreferenced media.
- [ ] Client: image picker + camera, downscale via canvas, upload with states, caption + preview toggle in composer, media viewer (full image, save, delete).
- [ ] Tests: rejects SVG/text/oversize/corrupt; strips EXIF (fixture with GPS); unauthorized media → 404; orphan cleanup; message-media lifecycle.

**Acceptance:** photo from iPhone library (including a HEIC original) and from camera arrives; rendered from `/media/{id}` only when signed in; EXIF GPS absent from the stored file; deletion removes files; list uses thumbnails.

---

## M5 — Telemetry, status card & map

**Goal:** each person sees where the other is and how they're doing while their app is open and sharing; each controls their own sharing switches.

Tasks
- [ ] Sharing settings endpoints (`PATCH /settings/sharing`, delete history); heartbeat endpoint; `POST/GET /telemetry/locations` (dedupe, drop when disabled, policy clipping); `POST /telemetry/heart-rate`; `GET /status` (role-filtered); retention job.
- [ ] Client telemetry module: sampler state machine, outbox (`telemetry_outbox`), flush/backoff, heartbeat + battery, visibility handling; sharing change reaction from heartbeat responses; permission/error UX.
- [x] Partner: final StatusCard wired to `/status`; `/map` with dynamic map import (Leaflet originally, now MapLibre via `#lib/client/map/mapkit.ts`), markers/accuracy/latest spot, 30 s refresh, empty/paused/offline states.
- [x] `/map` own latest spot (sky) + the other person's (coral) + Share now + Request update!; Settings Sharing UI (own switches, delete history confirm); onboarding prompt for location permission on a tap. *(Tracks/history window were later dropped — DR-44.)*
- [ ] Tests: dedupe/uniqueness, disabled → dropped, per-person sharing, latest spot filtered by the other person's switches (paused → null), own raw self view, retention purge, status nullability matrix, sampler unit tests (fake timers, visibility, outbox retries). *(Live-map tracks were later dropped — DR-44.)*

**Acceptance:** With his PWA visible and Sharing ON: her card shows Active now, battery, last-known position + age; map shows marker + the last 24 h track; pausing hides everything within ≤ 30 s on her screen and stops sampling; Delete history empties the track; rows older than retention are purged (test clock); UI clearly states foreground-only behaviour.

---

## M5b — Drawing canvas (stretch)

- [ ] Feature flag `drawing` (client config + server validation).
- [ ] `DrawingCanvas.svelte`: pointer events, colour swatches, eraser, undo stack, clear, black/white background, DPR-aware, export PNG.
- [ ] Composer "Draw" tab → media upload → `kind: 'drawing'`.
- [ ] Notification copy for drawings; inbox/sent rendering (same viewer).
- **Acceptance:** draw with a finger on iPhone, send, receive; PNG has transparent/selected background as designed; undo/eraser behave; no stray scroll/zoom while drawing (`touch-action: none`).

---

## M6 — Hardening & polish

- [ ] Security headers + production CSP verified (no console violations); rate limits wired and tested; `Origin`/`Sec-Fetch-Site` enforcement tests.
- [ ] Logs: redaction test; request-id logging; 500s never leak internals.
- [ ] Settings completeness: Devices & notifications (health, test, remove), Invite partner (create/copy/share, list), Data (retention info, storage, backup note), display name edit, sign out + cache clear; partner Settings.
- [ ] Offline behaviour end-to-end (cached Home read-only, banner), empty/error/loading states everywhere, toasts, confirm dialogs. *(Update prompt: done — "A new version is ready" banner via `controllerchange` + `get-version`.)*
- [ ] Accessibility pass (axe/Playwright checks + manual keyboard/VoiceOver/TalkBack spot checks), contrast in both themes, reduced motion, focus management in sheets.
- [ ] Performance pass: map library only on `/map` + History Map (MapLibre chunk + worker, lazily loaded; originally Leaflet); bundle check; throttled 4G load; image sizes.
- [ ] `npm audit --omit=dev`; lockfile committed; `.env.example` reviewed; README run/deploy docs.
- **Acceptance:** security checklist in [08 §11](./08-security-privacy.md#11-pre-launch-security-checklist-signed-off-in-m7) partially verified locally; axe shows no serious issues; Lighthouse a11y/best-practices ≥ 95 on shell screens.

---

## M7 — Deploy & launch

- [ ] Deploy artifacts: `Dockerfile` + `docker-compose.yml` (volume `/var/lib/annoy`) **or** systemd unit + `cloudflared`/Caddy example; documented in [10](./10-operations-deployment.md).
- [ ] Production `.env`, persistent `DATA_DIR`, Cloudflare DNS/proxy/TLS/cache-bypass for `/api/*`, HSTS.
- [ ] Backup script + timer + **restore drill** (restore into a scratch dir and verify a media message + login).
- [ ] Real-device manual checklist (below) on her iPhone and his Android over cellular and Wi-Fi, including PWA closed push, HEIC photo, map, pause/delete.
- [ ] Full security checklist signed off; `npm run build`, unit/integration/e2e green.
- [ ] Launch: setup script on prod → owner invite on his phone → generate partner invite → send link to her → walk through onboarding once.
- **Acceptance:** all v1 success criteria in [01 §8](./01-product-scope.md#8-success-criteria-for-v1) demonstrated; backup restorable; tag `v1.0`.

---

## 4. Test strategy

### 4.1 Unit & service tests (Vitest) — implemented today

Real modules against a temp SQLite file per test file (`tests/setup.ts`), no mocks of the database:

- `tests/push-hints.test.ts` — payload builder matrix (kind × preview, clipping, test hint, `url: "/?m=<seq>"`).
- `tests/rate-limit.test.ts` — fixed window, 429 + `Retry-After`, independent buckets, window reset.
- `tests/auth.test.ts` — invite hashing/TTL/single-use/expiry/unknown/preview, redeem → device + session, UA platform inference, display-name update, **pair lock** (person invite once ever; `409 already_claimed` for in-app, CLI and hand-crafted invites; own-role person invite → `400`; own-account device links only; other account's device link → `403`; device links never rename; a newer person invite replaces the older unused one; CLI default person→device), session resolve/revoke/**never-expires** (past `expires_at` still resolves; sliding-cookie flag when ≥ 1 day old; 400-day cookie), device cascade, `getDeviceOwner`, `getMe` (`partner` = the other user for both roles + `partner.claimed`), device list scoping (owner all, partner own).
- `tests/messages.test.ts` — silent trimming/preview rule, idempotent replay, cross-sender conflict, validations (text, empty, too long, drawing disabled, picture media rules, one-attachment conflict), **reciprocal shared thread** (both roles see every message), after/before/limit paging, per-user unread, high-water mark read state for both roles (marking your own is a no-op), delete rule (**either person can delete any message**; already-gone → 404), media cleanup, **picture location** (accepted on `picture` with `exif`/`device`, rejected on `notify`/`silent`, `null` when omitted) and **`listPhotoHistory`** (both senders, newest first, only pictures, location carried, `before` paging).
- `tests/telemetry.test.ts` — **per-person sharing rows** (both default the same; patching one leaves the other untouched; no `shareHistory`/`historyHours` fields), heartbeat + battery for **either** person (each gets their own sharing back), location batches per user (dedupe/clamp/stale/disabled/stale-epoch; one person's pause doesn't drop the other's), **symmetric status cards** (`self` raw / `other` filtered by the subject's switches: battery, heart rate, paused location; stale battery hidden), **per-person history deletion** (only caller's samples + epoch; stale upload dropped), retention purge for both.
- `tests/media.test.ts` — magic-byte sniffing (JPEG/PNG/WebP; rejects SVG/HTML), WebP re-encode + thumbnail + EXIF strip, no upscaling, 415/413/422, orphan cleanup + referenced-media retention.

Still planned for M6 (needs Playwright + fake push service): provider-level retries/backoff against a fake push endpoint, envelope AES-256-GCM round-trip/tamper tests when ntfy is built, sampler state-machine tests with fake timers, relative-time formatter tests, browser E2E. GPS JPEG fixtures for browser/API verification are generated with `piexifjs` (devDependency only — `sharp` cannot write GPS rationals).

### 4.2 Integration (planned: Vitest against a real HTTP server, temp `DATA_DIR`)

> Today the service tests above cover the business logic; HTTP-level behaviour (cookies, CSRF origin check, role guards, rate-limit headers, media bytes, CSP headers) was verified manually against the dev server and the production build. Automating it is an M6 task.
A `globalSetup` builds/starts the app on a random port with a temp SQLite file and test env (`PUSH_ENABLED` with a **fake push endpoint server**), then tests use `fetch` with cookie jars:
- Auth: redeem/expiry/reuse/rate-limit; session sliding; revoke kills access.
- Authorization matrix from [08 §5](./08-security-privacy.md#5-authorization-matrix) — especially partner vs owner on every endpoint.
- Messages: idempotent replay, pagination (`after`/`before`), unread/read monotonicity, delete + media cleanup.
- Push: job creation only for non-silent kinds; fake push server returns 201/410/429/500 → states, retries, disable; test endpoint.
- Media: fixture JPEG with EXIF GPS → stored WebP has no EXIF; rejects SVG/oversize; private GET.
- Telemetry: dedupe, disabled drop, partner clipping, retention with injected clock, delete-all.
- Health & security headers.

### 4.3 E2E (Playwright: `android-chrome` Chromium + `iphone-webkit` WebKit projects, mobile descriptors)
- Join via invite → onboarding → install card visibility (per-platform branches).
- Partner sends silent/notify/picture (with a generated test image) → owner sees them after sync; read state reflects on partner's side.
- Owner sharing toggle → status card/map states on partner page in a second browser context; geolocation mocked via `context.grantPermissions(['geolocation'])` + `setGeolocation`, fake clock optional.
- Offline reload → banner + cached list.
- Service worker: on Chromium, deliver a push via CDP (`ServiceWorker.deliverPushMessage`) and assert the notification/`push-received` flow where Playwright exposes it; WebKit relies on the manual checklist.

### 4.4 Manual device checklist (real phones)
**iPhone (Safari, iOS 16.4+):** Add to Home Screen · open standalone · join with the one-time partner invite (picks her own name) · Settings → Add a device → link → open on a second device → "Add this device." (no name field) → name unchanged · first person invite locked afterwards · Home shows **Latest** (3 newest) + "Turn on notifications" (or "Add to Home Screen" in a Safari tab) · enable notifications + Send test · receive a push from the owner (title = his name, tap opens `/?m=<seq>`) · send silent/notify (preview on/off) · pick photo from library (HEIC) with EXIF GPS on → location box shows "From the photo's own GPS tags" · take photo (no EXIF) with toggle on → allow location → "From the sender's device location" · toggle off → no location · deny location → sent without + toast · draw (stretch) · Home thread shows both senders with Read/Sent receipts · History timeline is a grid of square tiles grouped by month with unread dot/pin badge; Map tab shows pins + photo rail → detail sheet + "Map ↗" · Live map opens from the Home map preview (back link to Home) · airplane-mode banner · deleting the icon signs her out → re-enrol with a device link from another signed-in device (or from the server).
**Android (Chrome):** install app · join with the owner invite (claims the owner account once) · Home shows Latest, composer, the shared thread, the partner's status card ("how they're doing") and "Open the live map" · open the Live map page (Home back link; You sky / partner coral, legend, "Sharing is on" card + Share now) · Settings shows the same six cards (Sharing, Notifications, Devices, Your name, Data & backups, Help & about); Devices shows "<partner> has joined — the partner account is locked." and only own-account device links · enable notifications from tap · tap "Send test" · send notify/picture/draw to the partner and receive them back · receive notify with PWA closed and screen locked · tap notification → `/?m=` opens and marks read · silent note gives no notification · picture viewer + save + location box (Delete available on every message) · History timeline tiles by month + map pins/rail · allow location → your status card shows Active now/battery → partner sees it on their Home · pause sharing → their status card shows "Sharing is paused" within 30 s · Share now adds a sample · battery optimiser off/on behaviour · remove a device in Settings → it is signed out on the next request · sign out clears local data.

### 4.5 CI order (local or GitHub Actions)
`npm run check` (svelte-check) → `npm run lint` → `npm run test:unit` → `npm run build` → `npm run test:integration` → `npm run test:e2e` → `npm audit --omit=dev`.

---

## 5. Definition of Done (every milestone)

- Code reviewed against the invariants in [02 §6](./02-architecture.md#6-architectural-rules-invariants-to-review-against) (thin handlers, role checks, idempotency, no PII logs, media private, no long-lived connections).
- Unit + integration tests for new behaviour pass; E2E updated where a user flow changed.
- `svelte-check`, lint, build clean.
- Docs updated if reality diverged (API/data model/this roadmap) — the docs are living.
- The milestone's acceptance criteria demonstrated on the target device or clearly marked as "to verify on real device" for M7.

---

## 6. Cut lines & sequencing notes

- **Can ship without:** ntfy provider, COROS anything, native companion, self-hosted tiles, reactions. (Two-way messaging, picture location and History shipped in the Reciprocal + History update.)
- **Do not start M5 telemetry before M3 push is proven on the real Android phone** — push is the riskiest platform dependency and everything she sends depends on it.
- **M4 before M5:** pictures are a core message class and exercise media storage before telemetry adds more moving parts.
- **If time is tight:** reduce M6 polish and M5 history visuals (show only last-known marker), but never cut backups (M7), role tests (M1/M3), or the real-device push check.
- **Explicitly parked:** home-screen widgets (dropped for now), native Android companion, ntfy channel. Revisit after v1 is in daily use.

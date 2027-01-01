# 14 - Feature Reference & Project Map

> **Moved from the GitHub README (2027-01-01, v0.3.30).** The README is now the landing page; this document keeps the detailed feature tour, command reference and project map that used to live there. For the design rationale see [01](./01-product-scope.md)/[12](./12-visual-design.md)/[13](./13-design-review.md); for endpoints see [04](./04-api-specification.md); for deployment and troubleshooting see [10](./10-operations-deployment.md).

Annoy Me is a private, self-hosted PWA for exactly two people. Both phones open the same installable app; one small Node.js server (SQLite + local files) holds everything; Web Push wakes the other phone. The bottom dock is **Home · Chat · Send · History · Spicy**, with Settings reached from the Pip button in the Home header.

---

## 1. Home

A single shared dashboard for both people (each person sees the other person's card and name):

- **Last photo** — newest picture/video/drawing from either person, with its caption, sender and quick "Open details" / "History" actions.
- **Mini-game** — the running game's title, whose turn it is (turn dot) and quick open; see [§4](#4-mini-games).
- **Flights** — next tracked flight (number, status, route) and quick access to the Flights page; see [§5](#5-flights).
- **Other person's status card** — presence ("Active now" / last seen), last known spot coordinates, battery percentage + charging, the straight-line distance between your latest spots ("397 km apart") and the **Open the live map** preview card.
- **Next visit countdown** — the shared "until we see each other again" countdown: set a target with minutes/hours/days/weeks/months or an exact date & time, optional label ("Next visit"). It ticks every second against the server clock (offline it keeps counting from a local cache), adapts its units to the remaining time, shows "It's time! 🎉" at zero, and either person can edit or clear it.
- **Messages** — the shared thread (unread count, "new" pill, mark all read, load older, deep link `/?m=<seq>`); the thread is reciprocal — both people send and receive every kind. Legacy `/inbox?m=` and `/sent` links redirect.
- **Notices** — push/HTTPS/install guidance as contextual cards; the install prompt only shows when the browser offers one.

Widgets are collapsible cards; the layout is the same for both people.

## 2. Send

The **Send** tab is a hub of dedicated pages (no composer popup):

| Kind | What it does |
|---|---|
| **Notify** | A buzzy message: text + optional preview in the push notification (`preview` flag). |
| **Picture** | Photo from the library, a camera snap, or a video: client-side downscale to JPEG (Send's compact preset fits 1080p + ≤ 512 KB), EXIF kept, optional caption, "Save location with this picture" (default ON; EXIF GPS first, else device position; OFF strips GPS), duplicate detection by canonical JPEG hash, location read-out on the phone. |
| **Draw** | Full-height drawing studio: Paper/Night backgrounds, **Pen · Paint bucket · Eraser · Undo · Clear**, 8 palette colours plus an **Advanced** picker (native colour well, hex, recent custom colours). Flood fill works inside hand-drawn outlines. Exports PNG/JPEG. |
| **Voice** | Record a voice note (up to 5 minutes, ≤ 10 MB; WebM/MP4/Ogg) and send it with a Range-streamed player. |

- **Videos** (up to 90 MB, MP4/MOV/WebM) are compressed on-device to the 1080p/FHD box, uploaded with a browser-captured poster frame; the server stores the original bytes (no transcode) and serves them with HTTP Range.
- **Offline outbox** — Send items are prepared locally, queued in IndexedDB and delivered automatically when the connection returns (see the Send queue; failed items can be retried/cancelled).
- **Upload pre-flight** — the app knows the server's `BODY_SIZE_LIMIT` and offers "compress more / ignore and upload / cancel" before sending something too large.

## 3. Chat (end-to-end encrypted)

**Chat** is a separate E2E-encrypted conversation, not the same store as Home messages:

- **Keys stay on devices.** Chat uses a one-way derived key from the E2E vault; the server only relays opaque ciphertext envelopes/blobs until every active device of both people acknowledges them (or a 7-day TTL expires). Message history lives on the device (IndexedDB). Chat auto-unlocks while the vault is unlocked and can be locked manually.
- **Messages & media** — text, photos, videos, voice messages, stickers (per-person library with cropper, up to 200 stickers each), multi-attachment **albums** (up to 10 per batch), captions; media is encrypted on-device before upload.
- **Conversation tools** — swipe-right to **reply** (quoted snippet), double-tap/heart for ❤️ reactions (6 emoji picker), edit and delete own messages (tombstones so both devices converge), read + delivery receipts, "typing…" indicator (ephemeral encrypted SSE), presence, pending/queued/failed/sent/read status dots, offline queue with ordered delivery, queued edit/delete actions.
- **Notifications** — optional Chat push with encrypted preview lines: the service worker decrypts them with a notification subkey and appends them to one notification; the server never sees previews. Chat pushes are skipped while the recipient has Chat open and visible.
- **Stickers, quotes and old items** — "Answer in chat" lets you reply to a Home message, drawing, voice or trip item with a quote card that opens the original inside Chat.
- **Mini-game cards** — starting a game or offering a switch posts a small link card in Chat (titles only, never board state).

## 4. Mini-games

Four games share one turn-based framework, one active game at a time:

| Game | Tagline | Notes |
|---|---|---|
| **Tic-Tac-Toe** | Three in a row wins | 3×3, owner moves first |
| **Power 4** | Drop four in a row | 7×6 connect-four grid |
| **Checkers** | Jump and crown a king | 8×8, forced captures, kings, 80-ply draw |
| **Battleship** | Hide your fleet, sink theirs | 10×10 grid, 5 ships (5/4/3/3/2), redacted fleet view per player |

- The server is the referee: moves are validated against each game module's rules (`src/lib/shared/games/`), hidden information is redacted per viewer, and illegal moves return a friendly `400 invalid_move`.
- **Switch vote** — while a game is active, either person can offer to switch to another game; the other accepts or declines. Resigning ends the game.
- **Notifications** — push "… has challenged you to a game of …" / "… has offered to switch game to …"; Home's Mini-game widget shows whose turn it is; SSE `game` hints refresh immediately with a 5-minute fallback poll.
- Game results and finished games are kept in game history.

## 5. Flights

- **Add by flight number** — e.g. `BA117` / `BAW117`: the server resolves the route via adsbdb.com (airline + origin/destination airports), stores it, optionally reads the current ADS-B position. **Manual override** — pick origin + destination airports (bundled OurAirports dataset, incl. exact IATA/ICAO auto-resolve) and a departure date/time; with a flight number the entered airports override the looked-up route and rescue upstream lookup failures; without a number it is a history-only manual flight.
- **Up to 4 live-tracked flights** (`scheduled` / `active`) at once; status moves scheduled → active (takeoff detected) → landed (on ground near destination), or can be set manually (Mark landed / edit / delete).
- **Live tracking** runs server-side: a 30 s tick calls `pollTrackedFlights()` when the configured interval elapsed (default 180 s), batches every tracked callsign into one batched live request to adsb.lol, stores capped position samples, backs off on HTTP 429, and pushes content-free `flight` hints to open apps. Manual refresh is throttled (20 s).
- **Flights page** (`/flights`): tracked cards (live position/altitude/speed/heading, track on the detail map, Refresh live), history cards, edit sheet, delete.
- **All flights map** — every route you two added, colour-coded by who added it, one shared airport-coordinate map so lines meet markers exactly; map data © OpenStreetMap contributors / OpenFreeMap.
- Free, no-key providers by default (`FLIGHT_ROUTE_API_BASE`, `FLIGHT_LIVE_API_BASE`, optional `ADSB_LOL_API_KEY`); only the flight number/callsign ever leaves the server to those APIs.

## 6. History & trips

- **Timeline** — every picture, drawing, video and voice message from both people, square tiles grouped by **day** ("Today", "Yesterday", "Sat, Dec 5"), with upload-owner dots in each person's accent colour, heart badges per liker, location-pin / doodle markers. Sliding window: 50 tiles at a time, loading/unloading 25 per scroll (per-person settings 10–200 / 5–100). Click a tile for the detail sheet (caption, both people's likes, Save image/video/voice, Delete).
- **Hearts** — per-person likes on pictures/drawings/videos/voice; thumbnail badges show each liker's heart in their colour; filters **Liked by you** / **Liked by {name}** (both pressed = liked by both).
- **Include trips in the timeline** is ON by default: photos/videos added to trips appear merged by the day they were taken.
- **Map tab** — newest `historyMapLimit` located photos (default 30, 1–100 per person) as thumbnail pins + a snap-scroll photo rail; each detail has the saved location + OpenStreetMap link.
- **Trips tab / trip page** (`/trips/<id>`) — personal (creator-only edits) or duo (both) trips; free-form notes ("What happened", capped at 20,000 chars); photos and videos added from the library or camera, grouped by the day they were taken (EXIF date / video date / file date), with a per-trip map of geolocated items (pins within ~40 m cluster with a count badge); chronological trip list with time window (`MM/YY – MM/YY` or `MM/YY`) and cover.

## 7. Live map & status

- **Live map** (`/map`) shows only each person's **latest spot** — no tracks, no history samples returned by the API: precise teardrop pins (You sky, the other person coral) with accuracy circles, a metric **"{distance} apart"** card, legend, recenter and auto-refresh while visible (plus SSE/poll fallback). Request update! sends a push so the other app takes a fresh fix; Share now samples immediately.
- **Sharing controls are per person** (Settings → Sharing): location on/off (paused = hidden from the other person: `null` location/battery), share battery, share heart rate (field kept, UI hidden for now), delete own history (epoch-protected so stale queued samples cannot resurrect it).
- **Telemetry is foreground-only**: location every ~5 minutes while the app is open and sharing is on, presence + battery heartbeat (~60 s), samples older than `LOCATION_RETENTION_DAYS` are purged. No background tracking in a PWA.

## 8. Spicy (end-to-end encrypted)

A private, encrypted section behind a round-button keypad:

- **Master password** (set/changed in Settings → E2E Encryption; any length, never leaves your devices) derives the vault key with PBKDF2; each device then picks a **6-digit code** (keypad only, no keyboard, no password-manager prompts) that wraps a cached key locally. Forgetting a device/changing the password keeps the content key, so other devices keep working; **Reset Spicy** erases everything.
- **Lock** — locks immediately on closing/reloading the app, signing out or tapping Lock, and after an **away grace period** (default 3 minutes, 0–60, per person) when leaving `/spicy` or switching apps (so the camera picker does not lock you out); returning in time keeps it unlocked. 5 wrong codes → 30 s cool-down; "Forgot code?" recovers with the master password.
- **Timeline** — encrypted photos/videos (re-encoded on-device, captions encrypted), add up to 12 at once, decrypt on demand, **ratings 0–5** (only the other person rates), **flame likes** per person + "Liked by you / {name}" filters (both = liked by both), Save, Delete, Load older.
- **Notes** — shared encrypted notes, editable by either person (≤ 20,000 chars), "edited" marker.
- **No plaintext on the server** — `DATA_DIR/spicy/` holds ciphertext; the database stores only ids, sizes, timestamps, likes/ratings and the wrapped key material. Backups therefore contain only ciphertext. Optional content-free push "Something spicy happened 🔥" (Settings → Spicy → notifications toggle, default ON); no captions, media or names ever go into push.
- Needs HTTPS (or localhost) for Web Crypto. Losing the master password makes Spicy content unrecoverable by design.

## 9. Settings

Reached from the Pip button in the Home header (`/settings`):

- **Sharing** — own location/battery/heart-rate switches, pause, delete own history, open the live map.
- **Notifications / push** — state explanation, enable, send test, troubleshooting per platform.
- **Devices & invites** — owner sees all devices and can remove any; each person sees their own devices, adds a device link for their own account, manages the 24-hour person invite while the other person hasn't joined.
- **History** — photos on the map (1–100), trip photo order (oldest/newest), include trips in the timeline, images loaded at once (10–200), load/unload per scroll (5–100).
- **Your name**, **Your color** (presets + custom hex; used for your dots, pins, hearts and bubbles everywhere).
- **E2E Encryption** — vault master password, per-device unlock code, Chat key, forget this device.
- **Spicy** — master password, 6-digit code, auto-lock minutes, notifications toggle, Forget this device, Reset Spicy.
- **Data & backups** — storage usage breakdown (uploads, trip files, Spicy ciphertext, Chat relay, stickers, cache, database, other), recompute, backup notes, **Reset install** (owner only, types RESET; moves the whole data dir into a backup then bootstraps a fresh install).
- **Version** — this app's build (version · commit · subject) vs the server's build, update status and **Reload to update**; `GET /api/v1/health` / `/api/v1/version` expose the same info.
- **Help & about** — install/notification help, privacy links.

## 10. Notifications, PWA & offline

- **Web Push (VAPID)** to the other person's subscriptions, payloads are hints only (`seq`/kind/short preview/url or content-free tags). Push types: new message (quiet notes never push), Chat (encrypted preview lines decrypted by the service worker), Spicy (content-free), mini-game challenge/vote, location request, test. The app fetches everything with its session cookie.
- **Declarative Web Push** envelope for Safari 18.4+/iOS 18.4+ alongside classic payloads; the service worker handles `push`, `notificationclick`, `pushsubscriptionchange` and notification tags.
- **Installable PWA** — manifest, generated icons (192/512/maskable/apple/badge), install prompt UI, update prompt ("A new version is ready" → Reload) when a new build's worker takes over, offline shell/fallback page, cached media bucket, and background-safe app shell caching. `npm run dev` runs without a service worker on purpose.
- **Offline** — an outbox for Send and Chat (messages queue and send in order), offline view of cached Home/History data, foreground-only telemetry queued for later upload, and a "you're offline" banner. The server's live doorbell is one SSE stream per tab (`/api/v1/events`) carrying content-free hints and Chat's ephemeral typing signal; the app falls back to polling if it drops.
- **Platform notes** — iOS needs Add to Home Screen for push/notifications; HEIC/EXIF photo input works in Safari, the system picker can strip GPS (use Options → Include Location); maps need WebGL2 + network (OpenFreeMap tiles, no API key).

## 11. Security & privacy summary

- **Two accounts, ever.** The first account created on a fresh install becomes user one and gets a 24-hour invite link for user two; afterwards each person can only create device links for their own account (never renaming/settings). Invite codes and session tokens are 256-bit random, stored hashed; sessions never expire and end only on sign-out/device removal/admin revoke (`__Host-session`, HttpOnly, SameSite=Lax, sliding 400-day cookie).
- **Hardening** — same-origin + JSON/multipart checks on API mutations, CSP with hashes (no inline/unsafe-eval scripts), strict security headers, per-route rate limits, magic-byte validation + sharp limits for media, safe path handling (`SAFE_SEGMENT`), SSRF allowlist for Web Push endpoints, `trusted_schema = OFF`, parameterised SQL everywhere, Zod-validated input, body-size pre-checks on uploads.
- **E2E** — Chat and Spicy are end-to-end encrypted with Web Crypto (AES-256-GCM); PBKDF2-wrapped content key; the server stores only ciphertext.
- **Private media** — `/api/v1/media/*` requires a session; pictures are normalised to JPEG (EXIF kept, GPS stripped when the location toggle is OFF) with metadata-free thumbnails; derivative cache is private/rebuildable. No analytics, no third-party accounts, no tracking.

---

## 12. Command reference

| Command | What it does |
|---|---|
| `./install.sh [--origin https://…]` · `npm run install:app -- …` | Production install: Node check, `npm ci`, `.env` from `.env.example` (VAPID keys, `ORIGIN`, `PORT`/`HOST`, `BODY_SIZE_LIMIT=100M`), database, build, service registration + start (systemd system/user or launchd). Options: `--port`, `--host`, `--service`, `--name`, `--skip-install`, `--skip-build`. |
| `./update.sh` · `sudo ./update.sh` · `npm run update:app -- …` | Update after `git pull`: stop service → `npm ci` if the lockfile changed → rebuild → hand runtime files back on sudo runs → start → `/api/v1/health` check. `.env`, `data/`, `backups/` kept. |
| `npm run dev` | Vite dev server on `http://localhost:5173` (no service worker). |
| `npm run build` / `npm start` | Build with adapter-node → `build/`; `npm start` runs `node --env-file-if-exists=.env build`. |
| `npm run check` | `svelte-kit sync` + `svelte-check` (expects 0 errors / 0 warnings). |
| `npm run lint` / `npm run lint:fix` | Biome lint (TS/MJS sources, scripts, tests, configs; CI runs this). |
| `npm test` / `npm run test:watch` | Vitest (491 tests in 50 files: services, API routes/hook, client IDB, shared helpers, installer/updater). |
| `npm run setup` | Create `.env` (+ VAPID keys), data dir, DB, two unclaimed placeholder accounts + default sharing. Safe to re-run. |
| `npm run invite -- --role owner\|partner [--hours 24] [--kind person\|device]` | Print a one-time invite URL (person while unclaimed, device link afterwards). |
| `npm run backup` | Consistent SQLite backup + uploads/trips/spicy/chat copies + manifest into `backups/backup-<stamp>/` (keeps 14). |
| `npm run reset -- --yes` | Move `DATA_DIR` into `${BACKUP_DIR}/reset-<stamp>/` then bootstrap a fresh install. Stop the server first. `.env` untouched. |
| `npm run push:reset` | Clear push subscriptions after rotating VAPID keys. |
| `npm run map:style` | Regenerate bundled MapLibre styles from OpenFreeMap Liberty with the app palette. |
| `npm run hooks:install` | Point git at `.githooks` so commits bump the patch version (also done by `npm install`). |
| `npm run version:bump` | Bump the patch version in `package.json` + lockfile manually. |
| `node scripts/make-icons.mjs` | Regenerate `static/icons/*` from the inline Pip SVG. |

The full deployment runbook (tunnel, backups, restore, upgrades, logs, troubleshooting) is [10-operations-deployment.md](./10-operations-deployment.md).

## 13. Project layout & stack

```
src/lib/server/       config, http/guards/rate-limit, db + SQL migrations + data migrations, jobs
  services/           auth, messages, media, chat, chat-typing/presence, games, flights, flight-provider,
                      flight-airports, spicy, stickers, trips, telemetry, push, countdown, storage, install, live-events
  data/airports.json  bundled OurAirports dataset (9,941 airports)
src/lib/client/       api wrapper, IndexedDB stores, outbox, cache manager, live events, session / telemetry /
                      toast / install / update / push stores, chat-window/upload/gesture logic, confirm dialog, maps
src/lib/components/   Home widgets (Countdown, LastMedia, Messages, StatusMap), MiniGameSection + boards, FlightMap,
                      AirportPicker, ChatPanel, Spicy*, History/Map/Trip views, Send tools (DrawingCanvas, VoiceSend,
                      PictureSend), Sheet, ConfirmHost, ToastHost, BottomNav, Pip, Icon, …
src/lib/shared/       types, constants, Zod schemas, games modules, crypto helpers, offline policy, upload limits
src/routes/           (app): / (Home), /chat, /send (+ /draw, /notify, /picture, /quiet, /voice), /history, /map,
                      /flights, /spicy, /trips/[id], /settings, /help; /join; /api/v1/*
src/service-worker.ts precache + offline shell + media cache + push handlers
scripts/              install / update (+ -lib), setup, invite, backup, reset, reset-push, make-icons,
                      build-map-style, build-info, bump-version, install-hooks  ·  .githooks/pre-commit
deploy/               cloudflared-config.yml.example
docs/screenshots/     README screenshots (demo data)
tests/                50 Vitest files (491 tests)
design_docs/          00–14 + adr/ (10 ADRs) + changes/ (dated change notes) + security/
```

**Stack:** Node 26 · SvelteKit 3 (adapter-node) · Svelte 5 (runes) · TypeScript · Tailwind CSS 4 · `node:sqlite` · `web-push` (VAPID) · `sharp` · `exifr` + `piexifjs` · Web Crypto API · MapLibre GL + OpenFreeMap vector tiles · `idb` · Zod · Vitest + Biome.

## 14. Dev environment notes (also moved from the README)

- **PowerShell 5.1 + UTF-8:** `Get-Content`/`Set-Content` default to ANSI on Windows and can corrupt em dashes/emoji — edit with UTF-8-aware tools.
- **Node not on PATH:** on the original Windows dev box Node lives at `C:\Program Files\nodejs`; prepend it (`$env:Path = "C:\Program Files\nodejs;$env:Path"`) if `npm` is not recognized.
- **Dev has no service worker:** use `npm run build && npm start` to test install/offline/push/CSP. `NODE_ENV` defaults to production when unset, so the built app uses the `__Host-session` cookie and HSTS. With `ORIGIN=http://localhost:3000` and `PORT=3000` this runs on plain `http://localhost` (a secure context in browsers).
- **`ORIGIN` must match exactly** what the browser uses (scheme + host + port) or API mutations return `403`; only development accepts same-host LAN origins. `http://0.0.0.0:5173` is normalized to localhost in dev and rejected in production.
- **LAN phone testing** is documented in [10 §2](./10-operations-deployment.md#2-local-development-quickstart): plain HTTP works for messaging/drawings/EXIF locations, but push, geolocation, Web Crypto and the service worker need HTTPS.
- **Troubleshooting table** (push, maps, uploads, installer, updates, invites, retention,…): [10 §10](./10-operations-deployment.md#10-runbook-common-problems).

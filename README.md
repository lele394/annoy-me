# Annoy Me

A tiny, private, **self-hosted progressive web app** for two people.

## Quick start

**Requirements:** Node.js **26+** and npm. Installing the app on a phone (PWA), push notifications and device location also need an **HTTPS** address — put a Cloudflare Tunnel in front of the app ([sample config](./deploy/cloudflared-config.yml.example)).

**Production (Linux server behind a tunnel — one command):**

```bash
git clone https://github.com/lele394/annoy-me.git && cd annoy-me
./install.sh --origin https://annoy.example.com
```

`install.sh` checks Node, installs dependencies, writes `.env` from `.env.example` (fresh VAPID keys, `ORIGIN`, `PORT`, `HOST`, `BODY_SIZE_LIMIT=100M`), creates the database, builds the app, registers it as a service and starts it:

- **Linux:** systemd — a system unit (`/etc/systemd/system/annoy-me.service`, when run with `sudo`; runs as the checkout owner) or a per-user unit (`~/.config/systemd/user/annoy-me.service`, the default without root, with lingering enabled so it starts at boot).
- **macOS:** launchd LaunchAgent (`~/Library/LaunchAgents/com.annoyme.annoy-me.plist`, logs in `logs/`).
- **Node older than 26 with nvm installed?** `./install.sh` runs `nvm install --lts`, switches to it and sets `nvm alias default 'lts/*'` automatically — including under `sudo`, where it uses the invoking user's nvm (installing as that user) so the service runs a Node it can execute. If even the latest LTS is still below 26 it stops and tells you to install Node 26 explicitly.
- **Windows:** no automatic service — `node scripts/install.mjs --origin https://… --no-service` does everything else; start with `npm start`.

Then point your Cloudflare Tunnel at `http://127.0.0.1:3000`, open the origin, create the first account ("You're first. This is your account.") and copy the 24-hour invite link for your person.

| Installer option | What it does |
|---|---|
| `--origin https://…` | Public HTTPS address people open (your tunnel hostname); saved as `ORIGIN`. Re-run with a new value to update `.env` and restart the service |
| `--port 3000` · `--host 127.0.0.1` | Local listener (loopback behind the tunnel by default) |
| `--service <kind>` · `--no-service` | Choose `systemd`, `systemd-user`, `launchd` or `none` (default: auto for the OS / user) |
| `--name annoy-me` | Service name |
| `--skip-install` · `--skip-build` | Skip `npm ci` / `npm run build` (quick config-only re-runs) |

- **Updating later:** `git pull && ./update.sh` — stops the service, installs dependencies when `package-lock.json` changed, rebuilds, hands runtime files back to the service user, starts the service again and health-checks it (prints the version + commit it is running). Use `sudo ./update.sh` when the app runs as a system-wide service (`sudo ./install.sh`). `.env`, `data/` and `backups/` are kept; `./install.sh` also still works for updates. Restarting the service alone does **not** rebuild, so it keeps running the old `build/`. Settings → **Version** shows what this app is running next to what the server is running (version + commit) and warns when the checkout is ahead of the running build or when your phone needs a Reload.
- **Versions bump themselves:** every commit increments the patch version in `package.json` via the `.githooks/pre-commit` hook (`npm install` / `npm run hooks:install` enables it; `SKIP_VERSION_BUMP=1 git commit …` skips one); the short commit hash and subject are added at build time.
- **No root?** `./install.sh` without `sudo` sets up the per-user systemd service and asks for nothing else.
- **Full runbook** (tunnel, backups, restore, upgrades, logs, troubleshooting): [`design_docs/10-operations-deployment.md`](./design_docs/10-operations-deployment.md).

**Local development (no install / PWA / push):**

```powershell
npm install
npm run setup                        # .env with VAPID keys, data/app.db, two empty accounts (nobody joined yet)
npm run dev                          # http://localhost:5173 → "You're first. This is your account."
```

## Highlights

- **Same app, same experience for both people:** each person opens an invite link (Safari on iPhone → Add to Home Screen, or Chrome on Android → Install app) and gets the same Home — **Latest** (the 3 newest messages), the **other person's status card** ("how they're doing": presence, last known spot, battery — or "Sharing is paused"), a live-map preview, buttons to send **or answer with** a quiet note, a real notification, a picture, or a doodle, and the shared thread. History, Live map, Settings and push work the same for both.
- **You both share:** each person has their own sharing switches (location, battery, pause, delete own history); location is sampled every ~5 min while that person's app is open and sharing is on. The **Live map** shows only each person's **latest spot** — each drawn in **their own colour** (picked in Settings → Your color; defaults: owner sky, partner coral — no track history) — with your own "Sharing is on / Share now" card and a **Request update!** button that pushes "*{name} has requested a location update*" to the other person so their app takes a fresh fix. There's no he/she anywhere: copy uses "they/them" or names.
- **Pictures can keep their location:** the composer's "Save location with this picture" switch (default ON) uses the photo's own EXIF GPS when present, otherwise your current location at send time; OFF strips all location; if neither exists the picture goes out without one. Every picture lands in **History** with its location (or "No location saved").
- **Trips with photos & videos:** History → **Trips** — either of you can create a personal or duo trip and add photos plus **videos** (MP4/MOV/WebM up to 90 MB: original bytes, a poster frame captured in the browser, a play badge on the tile, playback in the sheet with Save video). Every item is grouped by the day it was taken (photo EXIF date, video recording date from the file header, else the file's date), ordered oldest or newest from Settings → History; duo uploader dots use each person's colour. The wall renders at most 50 tiles at a time and scrolls through a big trip 25 at a time (unloading the top 25 in the scroll direction). Photos with GPS share pins on the trip map and everything else is counted as "N images with no geo-tag". Trips are listed chronologically (newest on top, oldest at the bottom) and show their time window from the first to the last dated item — `MM/YY - MM/YY` when spanning more than one month, otherwise `MM/YY` (hidden when nothing is dated).
- **Hearts & favorites:** heart any picture, doodle, trip photo or video (shared between the two of you) from its sheet — on Home, in History or on a trip page. Hearted tiles get a coral heart badge, and the History timeline has a **Favorites** button that filters to hearted items only (with its own scroll/Show older paging and a "No favorites yet" empty state). **Include trips in the timeline** (Settings → History, **on by default**) also merges the photos and videos you added to trips into the timeline, grouped by the day they were taken; tap one to see it, heart it, save it or open its trip.
- **Timeline by day, light on big libraries:** History groups memories by **day** ("Today", "Yesterday", "Sat, Dec 5" — with the year when it differs) instead of by month. The timeline and trip walls only render **50 tiles at a time** by default; scrolling to the bottom fetches/renders the next **25** and unloads the top 25 (and the reverse when scrolling back up, keeping the visible tiles anchored). Both numbers are per-person settings: Settings → History → **Images loaded at once** (10–200, default 50) and **Load / unload per scroll** (5–100, default 25).
- **Good JPEG on the server, light WebP in the app:** every upload is rescaled and normalised to a good-quality **JPEG** (long edge ≤ 2560 px) **with its EXIF kept** (GPS tags, capture date, camera make/model, lens…); the app never downloads that master — full pictures are served as a smaller **WebP** (long edge ≤ 1200 px) generated on the fly from the JPEG (EXIF kept there too; the 480 px thumbnail is metadata-free), and the stored JPEG is only used for **Save image**. A parameterised server-side cache writes the WebP derivative to `DATA_DIR/cache/media` once an image has been requested **more than twice in a day** and keeps it for **5 days**, resetting the timer on every cache hit (`MEDIA_DERIVATIVE_MAX_EDGE`, `MEDIA_CACHE_HITS_PER_DAY`, `MEDIA_CACHE_TTL_DAYS` in `.env`).
- **EXIF & geotags stay in the file:** the browser reads the original photo's EXIF, downscales to JPEG and re-attaches that EXIF before uploading (for JPEG originals the whole APP1 block is copied with Orientation reset to 1 and dimensions updated; HEIC/PNG/WebP originals get GPS, capture dates and camera make/model rebuilt with `piexifjs`). The server keeps EXIF on the stored JPEG and full WebP derivative, normalises orientation, and still reads GPS from the original file at upload time for message/trip locations. Turning **Save location** OFF removes the GPS IFD from the uploaded EXIF (other tags stay). The Composer waits for EXIF before enabling Send, so a geotagged photo can no longer slip out without its location. Dedup hashes the EXIF-free canonical JPEG, so the same pixels uploaded with or without metadata still match.
- **Duplicate pictures are skipped:** uploads are hashed after normalisation; if the same picture was already uploaded (by either person), it is skipped and a popup says "N duplicate image(s) found and skipped — already uploaded by Léo / Gem / you".
- **Your color:** each person picks their accent colour in Settings → **Your color** (presets or a custom hex). It shows up everywhere as them: greeting, status card, live/history map pins and accuracy circles, message sender dots, trip uploader dots and device icons.
- **Only the two of you, ever:** each person joins once (one-time invite); after that you can only create **device links for your own account** (they never rename you or change settings). Logins never expire — you're signed out only when you sign out or remove the device.
- **One small Node.js server** you run yourself holds everything (SQLite + local image files) behind Cloudflare. No App Store, no Apple Developer account, no Firebase project, no third-party accounts, no sign-up page.

> Full design documentation lives in [`design_docs/`](./design_docs/README.md) — including the visual system ([12-visual-design.md](./design_docs/12-visual-design.md)) and the design review ([13-design-review.md](./design_docs/13-design-review.md)).

## Stack

Node 26 · SvelteKit 3 (adapter-node) · Svelte 5 · TypeScript · Tailwind CSS 4 · `node:sqlite` · `web-push` (VAPID) · `sharp` (JPEG normalise, WebP derivative + thumbnail) · `exifr` (photo GPS read) · MapLibre GL + OpenFreeMap vector tiles (reskinned "Sticker & Ink" styles) · `idb` · Vitest.

## Development

> On this Windows machine Node is installed at `C:\Program Files\nodejs` but is not always on `PATH` in fresh shells.

```powershell
$env:Path = "C:\Program Files\nodejs;$env:Path"
cd C:\Users\leo\Downloads\gem-annoy-me

npm install                          # also enables the git version-bump hook (prepare)
npm run setup                        # .env with VAPID keys, data/app.db, two empty accounts (nobody joined yet)
npm run dev                          # http://localhost:5173 → "You're first. This is your account."
```

On a fresh install the first person to open the app creates **user one** (their name + device name) and immediately gets a **24-hour single-use invite link for user two** — shown on Home with Copy / Share (and again in Settings → Devices while user two hasn't joined; a new link replaces the old one). Opening that link on the other phone joins as user two, who picks their own name. After that both accounts are locked: each person can only create device links for their own account. `npm run invite` remains the server-admin recovery path. Both people get the same Home, History, Map and Settings (the app is single-session per browser; use a private window or sign out to switch roles).

### Try the production build (service worker, offline page, CSP, notifications UI)

```powershell
$env:ORIGIN = "http://localhost:3000"; $env:PORT = "3000"
npm run build
npm start
```

`npm run dev` runs **without** a service worker on purpose (Vite HMR cannot live inside a worker). The installable PWA, offline fallback, push subscription flow and production CSP are active in the built app. `NODE_ENV` defaults to production when unset, so the built app uses the `__Host-session` cookie and HSTS.

For real deployments set `ORIGIN` to your HTTPS origin, set `BODY_SIZE_LIMIT=100M` (adapter-node's default 512 KB would reject picture and video uploads; 100M leaves room for trip videos up to 90 MB under Cloudflare's 100 MB request cap), and put Cloudflare (Tunnel or proxy) in front — see [`design_docs/10-operations-deployment.md`](./design_docs/10-operations-deployment.md).

## Scripts

| Command | What it does |
|---|---|
| `./install.sh [--origin https://…]` · `npm run install:app -- …` | **Production install:** Node check, `npm ci`, `.env` from `.env.example` (VAPID keys, `ORIGIN`, `PORT`/`HOST`, `BODY_SIZE_LIMIT=100M`), database, build, service registration and start (systemd / launchd). See [Quick start](#quick-start) |
| `./update.sh` · `sudo ./update.sh` · `npm run update:app -- …` | **Update after `git pull`:** detects the installed service (systemd system/user unit or launchd), stops it, runs `npm ci` when `package-lock.json` changed, rebuilds (`npm run build`), hands `build/`, `node_modules/`, `.svelte-kit/`, `.env`, `data/` and `backups/` to the service user on sudo runs, starts the service and waits for `/api/v1/health` (prints the running version + commit). Options: `--name`, `--service auto\|systemd\|systemd-user\|launchd\|none`, `--skip-install` |
| `npm run dev` | Vite dev server on `http://localhost:5173` (no service worker) |
| `npm run build` / `npm start` | Build with adapter-node → `build/`; `npm start` runs `node --env-file-if-exists=.env build` (loads `.env` before adapter-node reads `PORT` / `HOST` / `BODY_SIZE_LIMIT`) |
| `npm run check` | `svelte-kit sync` + `svelte-check` (expects 0 errors / 0 warnings) |
| `npm test` | Vitest service + installer + trips + videos + version + updater + media-cache/window/exif tests (temp SQLite per file; 178 tests) |
| `npm run hooks:install` | Point git's `core.hooksPath` at `.githooks` so commits bump the patch version (already done by `npm install` via `prepare`) |
| `npm run version:bump` | Bump the patch version in `package.json` + `package-lock.json` yourself (the pre-commit hook does this on every commit) |
| `npm run setup` | Create `.env` (+ VAPID keys), data dir, DB, seed the two accounts (unclaimed, neutral placeholders "Me" / "Partner") and default sharing. Safe to re-run |
| `npm run map:style` | Optional: regenerate `src/lib/client/map/style-{light,dark}.json` from OpenFreeMap Liberty with the app palette |
| `npm run invite -- --role owner\|partner [--hours 24] [--kind person\|device]` | Print a one-time invite URL (single use, hashed at rest). Default: a **person** invite while that account has never joined, a **device** link afterwards. `--kind person` is refused once the person has joined |
| `npm run backup` | Consistent SQLite backup + uploads copy + manifest into `backups/backup-<stamp>/` (keeps 14) |
| `npm run reset -- --yes` | **Reset the install:** move the whole data dir (DB + uploads) into `${BACKUP_DIR}/reset-<stamp>/` with a manifest, then bootstrap a fresh install (two accounts, nobody joined). Stop the app server first. Interactive confirmation when run in a terminal without `--yes`. `.env` is never changed; reset sets are never auto-pruned |
| `npm run push:reset` | Clear push subscriptions after rotating VAPID keys (clients re-register on next launch) |
| `node scripts/make-icons.mjs` | Regenerate `static/icons/*` from the inline Pip SVG |

## What's in v0.1.0

- **First-run onboarding:** a fresh install lands on `/join` → "You're first. This is your account." The first account created (`POST /auth/first-account`) becomes **user one** (`owner`) and, in the same step, gets a **24-hour single-use invite link for user two** shown on Home ("Invite your person" card with Copy / Share) and in Settings → Devices while user two hasn't joined. Home re-checks while waiting and toasts "Sam joined! 🎉" when they do. If that link expires or is replaced before user two joins, Home pops a sheet ("Your invite link expired" / "Your invite link was replaced") with a one-tap "Create a new 24-hour link"; after a reload the card says "A link is already active — it expires in …". Only two accounts ever exist; afterwards `/auth/first-account` → `409 already_claimed`
- **Pair lock + never-expiring logins:** invites are `person` (first join, once ever — `users.claimed_at`, migration `0003_pair_lock.sql`) or `device` (adds a device to an existing account, never renames). After both people have joined, in-app person invites are refused (`409 already_claimed`) and device links for the other account are forbidden (`403`); each person creates device links for their own account in Settings, sees/removes their own devices (owner sees all), and the CLI (`npm run invite`) is the server-admin recovery path for device links. The join page previews the link kind (`GET /api/v1/auth/invite?code=`) and shows "Add this device." (no name field) for device links. Sessions never expire — only sign-out, device removal or admin revoke ends one; the cookie is re-issued for 400 days whenever the app is used after a day
- Installable PWA: manifest, generated icon set (incl. maskable/apple/badge), hand-written service worker, offline page, install & notification help, and an **update prompt**: when a new build's worker takes over an open app, a "A new version is ready" banner offers **Reload** (only when the page is really running an old build — the worker's build id is compared with the page's; a long-lived open PWA also checks for updates on returning to the foreground)
- **Home** `/` (both roles): header, **Latest** strip (the 3 newest messages, one tap → detail sheet, "All messages ↓"), notifications notice, install card, the other person's status card + live-map preview, 2×2 send tiles (quiet note / notify / picture / **draw**), **Messages** thread with sender ("You"/other name), unread dots + coral "new" pill, Read/Sent receipts, "Mark all read", "Load older", `?m=<seq>` deep link → detail sheet with private media viewer/download, location box, Delete (either person can delete any message — same for both). Legacy `/inbox?m=` and `/sent` redirects keep old links working
- **Symmetric Home** for both people: the other person's **status card** ("how they're doing" — presence, last known spot, battery; heart-rate UI hidden for now) and an **"Open the live map"** card below the notices. Bottom navigation for both is **Home · History · Settings**; the live map is a **"Live map" page** (`/map`, with a Home back link) opened from that card or Settings → Sharing
- **Shared telemetry, both directions:** both people's devices sample location (foreground-only, 5-min default), heartbeat presence + battery (where `navigator.getBattery` exists) and upload under their own epoch. `GET /status` returns `{ self, other, unreadCount }` — `other` is always filtered by that person's own sharing switches. **Settings** has one layout for both: Sharing (own switches only), Notifications, Devices (owner sees all; everyone sees their own; add a device to your own account), **History** (Photos on the map 1–100 default 30, trip photo order, Images loaded at once 10–200 default 50, Load / unload per scroll 5–100 default 25, Include trips in the timeline ON by default), Your name, **Your color** (presets + custom picker), Data & backups, Version, Help & about. Live map draws only the latest spots (You sky / the other person coral) with legend, the same "Sharing is on / Share now" (or "Your location is off") card, and **Request update!**; either person can delete any message or picture. Copy is gender-neutral (they/them/their)
- **Composer** (both roles): quiet note / notify with preview toggle / picture with caption + preview toggle, client-side downscale, **location switch** ("Save location with this picture", default ON: photo EXIF GPS via `exifr`, else device location, else sent without + toast; OFF = stripped) / **drawing canvas** (Paper or Night background, 7 colours, eraser, undo, clear → PNG)
- **History** `/history` (both roles): **Timeline** as a Locket-style grid of square tiles for **pictures and drawings** (3 columns, 4 from 520 px) **grouped by day** ("Today", "Yesterday", "Sat, Dec 5") with unread-dot + location-pin (or mint pencil, for doodles) + coral heart overlays, tap → detail sheet ("Picture" / "Doodle", caption, Favorite, Save image, Delete); **sliding window** of at most 50 tiles (per-user setting) that loads the next 25 and unloads the top 25 as you scroll down (reverse when scrolling up); **Favorites** filter; trip photos & videos merged in by day (**Include trips in the timeline** is ON by default); **Map** tab with thumbnail pins and a horizontal snap-scroll photo rail (tap a pin → its card highlights; tap a card → detail sheet with Saved location box + **Map ↗** OpenStreetMap link, read state, Save image, Delete); **Trips** tab: create **personal** or **duo** trips, each with its own photo wall, unlimited free-form notes ("What happened") and a map of its geolocated photos with grouped pins (photos within ~40 m share a pin with a count badge; tap for the photos at that spot). Personal trips: only the creator can add/remove photos or edit; duo trips: both of you. Trip pages live at `/trips/<id>` **Map** tab with thumbnail pins and a horizontal snap-scroll photo rail (tap a pin → its card highlights; tap a card → detail sheet with Saved location box + **Map ↗** OpenStreetMap link, read state, Save image, Delete); **Trips** tab: create **personal** or **duo** trips, each with its own photo wall, unlimited free-form notes ("What happened") and a map of its geolocated photos with grouped pins (photos within ~40 m share a pin with a count badge; tap for the photos at that spot). Personal trips: only the creator can add/remove photos or edit; duo trips: both of you. Trip pages live at `/trips/<id>`
- **Web Push for both roles**: VAPID, subscription upsert, hint payload builder (`/?m=<seq>`), jobs fan out to the recipient's subscriptions (partner → owner, owner → partner), SQLite job queue with backoff/retry, auto-disable on 404/410, test notification, service-worker push/click handlers, plus `PushNotice` on Home and `PushControls` in Settings for both roles that explain push state (needs HTTPS, needs Home Screen install, needs the production build, blocked, …)
- Sharing controls for **both people** (own switches): location master switch, share battery, pause (hides your card/marker from the other person), delete own history (epoch-protected so stale outbox data can't resurrect it). No track-history switch/window — live-map tracks were dropped
- Foreground telemetry for both: 5-minute geolocation samples while the app is open, IndexedDB outbox with batch upload/backoff, heartbeat + battery (where supported)
- Live map: **MapLibre GL + OpenFreeMap vector tiles**, reskinned to Sticker & Ink in light and dark mode (own bundled style: paper land, mint parks, sky water, butter/coral ink-cased main roads, calm labels) for both — **You** (sky) and the other person (coral) as precise teardrop pins whose tips land on a ground dot at the exact coordinate (accuracy circles around them), latest spots only (no tracks), **both pins framed with ~15 % padding on each side**, legend, auto-refresh while visible (30 s), recenter, the same "Sharing is on / Share now" card for both, and **Request update!** (`POST /telemetry/request` → push "Location request / *{name} has requested a location update*"; the other app takes a fresh fix when open, or on opening from the notification). Short, plain copy
- History map: the same themed vector map with precise **photo pins** (thumbnail in the pin head, tip on the spot), and the History Map tab (pins + rail + badge) shows only the newest **30** located pictures by default — change it per person in Settings → History ("Photos on the map", 1–100); the timeline stays unlimited; footer says "newest X of Y located pictures (change the limit in Settings)" when capped
- **Interaction retention:** only the newest **200** quiet notes / notifications are kept (pictures and drawings are saved forever and never count) — set `MESSAGE_RETENTION_COUNT` in `.env` (0 = keep every interaction)
- Retention purge, orphan-media cleanup, backup script
- "Sticker & Ink" design system: light/dark tokens, Fredoka display font, 40 hand-drawn icons, Pip the blob mascot

**Hidden for now:** the heart-rate UI (status-card tile, "Share heart rate" switch, manual log) — the server-side field/sample slot remains so it can return later.

**Not built yet:** a data-export command (`npm run export` — deferred, not done for now; to export today just copy/zip the `data/` folder or run `npm run backup`), ntfy provider + AES-256-GCM envelope (spec only), COROS import, native Android companion / home-screen widgets (**widgets are dropped for now**), Playwright E2E + Lighthouse CI, deployment files, and the real iPhone/Android device pass for push/HEIC/offline.

### Testing on your phone over LAN (no HTTPS)

`npm run dev` now binds all interfaces (`vite dev --host`). `npm run invite -- --role owner` prints the usual `localhost` link **plus `http://<lan-ip>:5173/...` links** for the same Wi-Fi. In development the API accepts an `Origin` whose host matches the request's `Host`, so joins/messages work on the LAN without editing `.env` (production still requires an exact `ORIGIN` match; `http://0.0.0.0:5173` is treated as localhost in dev and rejected in prod).

Plain-http LAN is **not a secure context** — joining, Home, messaging, pictures and drawing work (UUIDs fall back to `crypto.getRandomValues`), and picture location **from EXIF GPS** works (it is read client-side), but device geolocation, push notifications, the service worker and install need HTTPS. Home shows a "Notifications need HTTPS" notice in that case, and a photo without GPS is sent without a location (toast); use a Cloudflare Tunnel or the deployed HTTPS site for the full experience.

## How it works (short)

```
Her iPhone (PWA) ─┐
                  ├─ HTTPS (short GET/POST) ─▶ Cloudflare ─▶ Node 26 (SvelteKit adapter-node) ─▶ SQLite + uploads/
Your Android (PWA)┘                                              │
                                                                 └─ outbound Web Push (VAPID, aes128gcm) ─▶ recipient's service worker (either direction)
```

- The **server is the source of truth**; push payloads are only hints (`seq`, kind, short text, `/?m=<seq>`), the app fetches real content with its session cookie. Push jobs go to the other person's subscriptions (partner → owner, owner → partner); quiet notes never push.
- **No inbound connections to phones, no IP tracking, no long polling / WebSockets.** Clients only make outbound short requests; polling happens only while a tab is visible (30 s) or on the 60 s heartbeat.
- **Pictures stay private:** the client reads the original EXIF, downscales to JPEG ≤ 2560 px (canvas also converts HEIC) and re-attaches the EXIF to that JPEG; the server validates magic bytes, normalises to a good-quality JPEG (≤ 2560 px, q85, transparency flattened onto white) **keeping EXIF** — the stored master — plus a metadata-free WebP thumbnail (480 px). The app requests a smaller WebP derivative (long edge ≤ 1200 px, `MEDIA_DERIVATIVE_MAX_EDGE`) built on the fly from the stored JPEG and also keeping EXIF; once an image is requested more than twice in a day it is written to `DATA_DIR/cache/media` for 5 days, with the timer reset on every cache hit (`MEDIA_CACHE_HITS_PER_DAY`, `MEDIA_CACHE_TTL_DAYS`). `?variant=original` serves the stored JPEG for Save image. Uploads are deduplicated by the SHA-256 of the canonical EXIF-free JPEG (APP1 stripped): a repeat upload (same or other person) is skipped with `409 duplicate_media` naming who uploaded it, even if its metadata differs. Files live in `DATA_DIR/uploads` (cache in `DATA_DIR/cache/media`), served only to a signed-in member of the pair. **Picture location** (when the toggle is on) is read from the original file's EXIF GPS with `exifr` (or the device position at send time) and stored on the message row (`messages.photo_*`, migration `0002_photo_location.sql`); the stored file keeps its own EXIF (GPS included), and with the toggle OFF the client removes the GPS IFD from the EXIF before upload. Never placed in push payloads.
- **Telemetry is foreground-only and mutual** in a PWA: each person's app samples their location every 5 min while it is open and their sharing is on, and either can pause or delete their own history. All-day background tracking needs the future native companion; the API/schema already support it.
- **Security:** invite codes + session tokens are random 256-bit values stored only as SHA-256; `__Host-session` HttpOnly cookie; **sessions never expire** and are ended only by sign-out, device removal or admin revoke; **pair lock** — each person joins once, then only own-account device links (never renaming) can be created in-app; same-origin `Origin` checks + JSON content-type on API mutations; role guards on every endpoint; CSP with script hashes; `Referrer-Policy: strict-origin-when-cross-origin` (OSM needs an origin Referer; invite paths never leave the origin); rate limits on auth/messages/media/telemetry/invites.

## Project layout

See [`design_docs/02-architecture.md` §5](./design_docs/02-architecture.md#5-repository-layout-planned) for the annotated tree. Key folders:

```
src/lib/server/      services (auth, messages, push, media, telemetry), db + migrations, config/http/guards
src/lib/client/      fetch wrapper, IndexedDB, session/telemetry/unread/toast/install stores, push helpers
src/lib/components/  Icon, Pip, BottomNav (Home · History · Settings), Sheet, Switch, KindTile, MessageListItem, MessageDetail, StatusCard, Composer, DrawingCanvas, MapView, PhotoMap (History pins + rail), PushNotice, PushControls, ToastHost
src/lib/shared/      API types, constants, Zod schemas
src/routes/          (app) Home / History / Live map (page) / Settings (+ legacy /inbox & /sent redirects), join, help, and /api/v1 endpoints
src/service-worker.ts
scripts/             install, install-lib, update, update-lib, ensure-node, setup, invite, backup, reset, reset-push, make-icons, build-map-style, build-info, bump-version, install-hooks  ·  .githooks/pre-commit  ·  root: install.sh, update.sh
deploy/              cloudflared-config.yml.example  ·  .github/workflows/ci.yml
tests/               17 Vitest files (178 tests)
design_docs/         00–13 + adr/
```

## Gotchas

- **PowerShell 5.1 + UTF-8:** `Get-Content`/`Set-Content` default to ANSI on Windows and corrupt em dashes/emoji. Edit with proper UTF-8 tools (or Node).
- **Dev has no service worker.** Use `npm run build && npm start` to test install/offline/push.
- **`ORIGIN` must match exactly** what the browser uses (scheme + host + port); otherwise joins/POSTs fail with 403.
- **Media cache:** hot pictures are cached on disk under `DATA_DIR/cache/media` (see `MEDIA_CACHE_*` / `MEDIA_DERIVATIVE_MAX_EDGE` in `.env.example`); expired entries are swept hourly. Deleting a picture removes its cache file too.
- **Uploads over ~512 KB fail in production** unless `BODY_SIZE_LIMIT` is raised (`100M` is the default from `.env.example` / `./install.sh` / `./update.sh`, which raises an old `13M` automatically). The app's own limits: images ≤ 12 MB, trip videos ≤ 90 MB, video poster ≤ 4 MB.
- **Video in a trip won't upload (`Couldn't read that video`):** the browser can't decode that codec — HEVC `.mov` from an iPhone plays in Safari but often not in Chrome/Firefox. Share/export it as H.264 MP4 (or WebM); the server accepts MP4, MOV and WebM up to 90 MB but does not transcode. Videos never get a map pin (browsers can't read video GPS) — they're counted in "N images with no geo-tag".
- **Paused = hidden:** while a person's sharing is paused, the API returns `null` for their location, battery and heart rate (and `0` sample count) in the other person's `other` status card; each person's switches only affect how the other sees them.
- **Invite rules & onboarding:** a fresh install shows "You're first. This is your account." — the first account created is user one and immediately gets a 24-hour invite link for user two (Home + Settings → Devices; a newer link replaces an older unused one). Each person joins once; afterwards `npm run invite -- --role partner` prints a device link, and `--kind person` is refused. In the app, device links are only for your own account — nobody can re-invite or rename the other person. Dev-only: when the app is opened over the LAN (e.g. `http://192.168.1.10:5173`), invite links created in-app are rewritten to the address you opened them from, so they work on a phone on the same Wi-Fi.
- **Deleted something before?** Earlier builds sent body-less DELETEs without a JSON content type, which the CSRF guard rejected; `apiFetch` now sends `{}` with `Content-Type: application/json` on every body-less mutation, so deleting messages/pictures/devices from the UI works.
- **Map tab is gone:** the live map is the **Live map** page (`/map`) reached from Home ("Open the live map") and Settings → Sharing; the bottom nav is Home · History · Settings. It shows latest spots only — old tracks are gone, and older samples are never returned by the API.
- **Request update! needs their notifications:** if the other person has no push subscription the toast says "Couldn't send — {name} has notifications off."; the recipient's app can only take a fresh fix while it is open (or when they tap the notification to open it) and their location sharing is on. Requests are rate-limited to 5/min.
- **History map looks short?** It only shows the newest `historyMapLimit` located photos (default 30). Change Settings → History → "Photos on the map (1–100)" and Save.
- **Maps need network + WebGL2:** the basemap comes from OpenFreeMap vector tiles (`tiles.openfreemap.org`, no API key; attribution shown); the style itself is bundled and reskinned. If tiles cannot load, pins still show on the themed background. After upgrading an older install run `npm install` (MapLibre replaces Leaflet) and rebuild; `npm run map:style` is only for refreshing the style from upstream.
- **Old notes disappeared?** That is interaction retention: the newest `MESSAGE_RETENTION_COUNT` text interactions (default 200) are kept; pictures and drawings are kept forever. Raise the value (or set 0) in `.env` and restart.
- **Service exits right after `sudo ./install.sh` (status=1/FAILURE):** usually root-owned files: earlier builds ran `npm ci` / build / DB creation as root while the service runs as the checkout owner (`.env` mode 0600, `data/`, `build/` unreadable → `EACCES` in `journalctl -u annoy-me`). The installer now hands those files to the service user (`chown`) at the end of a sudo run; `git pull && sudo ./install.sh --origin https://…` fixes an existing broken install (or `sudo chown -R $USER: build node_modules data .env`).
- **`annoy-me` is not in `systemctl`, or the tunnel shows 502:** without `sudo`, `./install.sh` installs a **per-user** systemd service (`~/.config/systemd/user/annoy-me.service`) — it never appears in the system-wide `systemctl` list. Check it with `systemctl --user status annoy-me` and `journalctl --user -u annoy-me -n 50 --no-pager`. A per-user service also stops when you log out unless lingering is on (`sudo loginctl enable-linger $USER`). For a system-wide unit (`/etc/systemd/system/annoy-me.service`, shown by `systemctl status annoy-me`) run `sudo ./install.sh --origin https://…`. The installer now waits for `http://127.0.0.1:3000/api/v1/health` and fails with the last log lines if the app does not answer; point your tunnel at `http://127.0.0.1:3000` (not `localhost`, which can resolve to IPv6 `::1` while the app listens on IPv4).
- **Restarted the service after `git pull` but nothing changed?** A restart runs the existing `build/`; it does not rebuild. Run `git pull && ./update.sh` (or `sudo ./update.sh` for a system-wide service) — it stops the service, rebuilds, starts it again and health-checks it. Running `npm run build` and then restarting yourself works too. Settings → **Version** tells you which side is stale: "The server checkout is ahead of its running build" means the repo was pulled without a rebuild; "New version on the server" / "A newer version is on the server" means the server is rebuilt and this app just needs **Reload to update**. "Built without git info" means the build ran where git was not found — rebuild on the checkout.
- **"A new version is ready" banner:** a newer build is on the server than the one this page loaded — either the service worker swapped under the open app, or the 60-second `/api/v1/health` build check noticed the new server build. Tap **Reload** (or **Reload to update** in Settings → Version, or dismiss and reload later); drafts in the composer are not saved, so send/copy anything important first.
- **"Your invite link expired / was replaced" popup:** only the newest unexpired link for your person works, and a link can only be shown once — tap **Create a new 24-hour link** and send the fresh URL.
- **Export my data:** there is no export command yet (deferred); for now copy/zip the `data/` folder (`app.db` + `uploads/`) or run `npm run backup`.
- **Version history / what am I running?** Settings → **Version**: "This app · on this device" (version · short commit, commit subject, dirty note) vs "Server · running build"; pill "Up to date" / "New version on the server" / "Server needs a rebuild". Version numbers come from `package.json` (patch bumped by the pre-commit hook on every commit), the commit from git at build time; `GET /api/v1/health` and `GET /api/v1/version` expose the same info.
- **Installing / `./install.sh` and Node:** it needs Node 26+; if the current `node` is missing or older and **nvm** is installed (`NVM_DIR`, `~/.nvm`, XDG config, `/usr/local/share/nvm`, Homebrew), it installs the latest LTS with `nvm install --lts` and makes it the nvm default (`nvm alias default 'lts/*'`). Under `sudo` it uses the invoking user's nvm so the service can run it; if the latest LTS is still below 26 it stops with `nvm install 26` instructions. Without nvm it prints install hints and changes nothing. On Linux `sudo ./install.sh` writes a system unit running as the checkout owner (or run without `sudo` for a per-user unit), and `--service` must be `systemd`, `systemd-user`, `launchd` or `none`. Re-running is safe: `.env`, `data/` and `backups/` are kept; only the keys you pass (`--origin`, `--port`, `--host`) change. After editing `ORIGIN`, restart the service (`sudo systemctl restart annoy-me`).
- **Start over:** owner: Settings → Data & backups → **Reset install…** (type `RESET`), or on the server: stop the app, then `npm run reset -- --yes`. Both move the database + uploads into `${BACKUP_DIR}/reset-<stamp>/` (never auto-pruned) and return the app to "You're first. This is your account." — `.env` (VAPID keys, ORIGIN, retention) stays. Every device is signed out; push subscriptions re-register on the next sign-in.

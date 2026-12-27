# Annoy Me — Design Docs

> **Working title:** Annoy Me (repo folder `gem-annoy-me`)
> **Status:** Planning complete · **v0.1.0 implemented** (M0–M5 + M5b drawing canvas + reciprocal messaging, picture location toggle, picture History + pair-locked invites, never-expiring logins, Home Latest, Locket-style History, 3-tab nav, the **symmetric experience** — both people share location/battery and see the other's status card + live map, one Settings layout for both, gender-neutral copy — plus **live-map latest spots with Request update!**, a **per-user History map limit (default 30)** and a map copy clean-up; heart-rate UI hidden for now; M6 polish & M7 deployment still open)
> **Last updated:** 2026-12-27
> **Source design:** shared ChatGPT conversation ["Girlfriend Annoyance Website"](https://chatgpt.com/share/6b2ea72c-78e4-83eb-b57e-251415b34a34), all 22 messages reviewed (see [`00-source-conversation.md`](./00-source-conversation.md))

---

## 1. What we are building

A tiny, private, **self-hosted progressive web app** for two people:

- **Her (iPhone, Safari → Add to Home Screen):** a control panel showing where you are and how you're doing, plus buttons to send you — or answer you with — a **quiet note**, a **notification**, a **picture**, or a **doodle**; and a **History** of every picture you send each other, on a timeline and a map.
- **You (Android, Chrome → Install app):** the same PWA — you send and receive every kind too, both of you get push notifications, you share a single Home thread and the same History, and you choose what you share (location, battery, heart rate, presence).

Messages are **reciprocal**: whoever sends, the other person is the recipient. Pictures can carry their location (EXIF GPS from the photo, or the device's position at send time — the composer has a per-picture "Save location with this picture" toggle; off means location data is stripped; with neither available the picture is sent without a location).

**Only the two of you, ever.** Each person joins once with a one-time person invite; after that, the only links either of you can create are **device links for your own account** (they add a device and never change a name or settings) — the other person can't be re-created or renamed. Logins **never expire** (end them by signing out or removing the device). Home opens with a **Latest** strip of the 3 newest messages, History's timeline is a Locket-style grid of square tiles grouped by month ("December 2026"), and the bottom nav is just **Home · History · Settings** — the live map is a page reached from Home/Settings, while History's Map tab plots the pictures you saved locations for.

**Same experience for both people.** Both Home screens show the other person's status card ("how they're doing") + live-map preview; both people share location and battery with each other under their own switches (`GET /status` → `{ self, other }`, Live map with You in sky and the other person in coral); Settings is one layout for both (Sharing · Notifications · Devices · Your name · Data & backups · Help & about); either person can delete any message/picture; and all copy is gender-neutral ("they/them/their" or the other person's name — no he/she/his/her/him).

One Node.js server you run yourself stores everything (SQLite + image files) and is reachable only through Cloudflare. No App Store, no Apple Developer account, no Firebase project, no third-party accounts, no sign-up page.

**For now, Android home-screen widgets are dropped.** Everything else from the original design is carried forward as far as a PWA allows; where the PWA platform falls short (notably 24/7 background GPS and COROS heart rate), this plan says so explicitly and provides a staged path.

### The one-paragraph version of the architecture

Both phones run the same installable PWA (a SvelteKit SPA shell). It talks to your Node.js server with short HTTPS GET/POST requests. The database is the source of truth. Notifications are **Web Push (VAPID)** messages that only carry a hint ("you have message #42") — the app always fetches the real content from your server. Self-hosted **ntfy** remains as an optional, pluggable second delivery channel for your Android phone (Google-free, AES-256-GCM sealed payloads), not required for v1. You never expose a server on either phone, never track IPs, and never hold a long-lived request open.

---

## 2. Decisions at a glance

| # | Decision | Why (short) | Details |
|---|---|---|---|
| D1 | **One PWA for both partners** (no native apps in v1) | One codebase, she installs from Safari with zero Apple friction, you install from Chrome | [ADR-0001](./adr/0001-single-pwa-for-both-partners.md) |
| D2 | **Widgets dropped for now**; the **drawing canvas shipped as a "Draw" message** (M5b) | Explicit scope cut on widgets (they need native code); the canvas part was cheap once media existed | [01 §3](./01-product-scope.md), [09](./09-roadmap.md) |
| D3 | **Node.js + SvelteKit 3 (adapter-node) + TypeScript**, one deployable | Node is already installed; one process serves PWA + API; Svelte is small and fast on mobile | [ADR-0002](./adr/0002-node-sveltekit-sqlite-stack.md) |
| D4 | **SQLite via built-in `node:sqlite`** + files on disk for media | Zero extra infrastructure; tiny dataset; one backup = copy two paths | [ADR-0002](./adr/0002-node-sveltekit-sqlite-stack.md), [03](./03-data-model.md) |
| D5 | **Server is the source of truth; clients only make outbound short requests** | No inbound phone servers, no IP discovery, no NAT traversal, no long polling, no Cloudflare timeout issues | [ADR-0003](./adr/0003-server-source-of-truth-short-http.md) |
| D6 | **Web Push (VAPID) is the default notification channel** on both phones | It is the only way to wake a closed PWA on iOS and Android; no Firebase project needed | [ADR-0004](./adr/0004-web-push-default-ntfy-optional.md) |
| D7 | **Self-hosted ntfy is optional** (pluggable provider, AES-256-GCM sealed payloads, specified not built) | Preserves the self-hosted/Google-free path from the chat for your Android phone; not needed while both ends are PWAs | [06 §5](./06-notifications-and-push.md) |
| D8 | **v1 telemetry is foreground-only** (location sampled every 5 min while your PWA is open and sharing is ON) | PWAs cannot run reliable background GPS; native companion is a later phase on the same API | [ADR-0005](./adr/0005-foreground-only-telemetry-in-v1.md) |
| D9 | **Invite links → HttpOnly session cookies; two roles (`owner`, `partner`)** | Passwordless, nothing to remember, revocable per device, strict role scoping | [ADR-0006](./adr/0006-invite-code-auth-and-roles.md) |
| D10 | **Media stays private**; client downscales, server re-encodes to WebP (strips EXIF) | Pictures are personal; never public URLs; no metadata leaks | [ADR-0007](./adr/0007-private-media-pipeline.md) |
| D11 | **COROS heart rate is a deferred slot**, not a v1 integration | No personal developer API; Partner API is gated; PWA cannot read Health Connect / Apple Health | [07 §7](./07-telemetry-map-heart-rate.md) |
| D12 | **Visual system: "Sticker & Ink"** — flat paper surfaces, 2 px ink outlines, hard offset sticker shadows, Fredoka display type, Pip the blob, ink-on-accent colour rule | Clean, minimalistic, cartoony, pure; all pairs AA-contrast verified | [12](./12-visual-design.md) |
| D13 | **Reciprocal messaging, one shared Home** — both roles send/receive every kind; Inbox + Sent merged into Home `/`; push to the recipient's subscriptions; unread per user; `read_at` = read by recipient | Both people should be able to annoy each other; one thread is simpler than two role views | [13 DR-28](./13-design-review.md), [04 §4.13–4.16](./04-api-specification.md), [05 §1–§2.2](./05-pwa-client.md) |
| D14 | **Picture location toggle** — default ON: photo EXIF GPS first, else device geolocation; OFF strips all location; neither → sent without (toast) | The sender decides per picture; the stored WebP stays EXIF-free; location lives on the message row (`messages.photo_*`, migration 0002) | [13 DR-30](./13-design-review.md), [07 §6.3](./07-telemetry-map-heart-rate.md), [05 §2.3](./05-pwa-client.md) |
| D15 | **History** — `/history` for both roles: every picture from both senders, Timeline + Map of located pictures (thumbnail pins + photo rail → detail sheet with OSM link) | Pictures shouldn't vanish into an undifferentiated chat; the map makes saved locations useful | [13 DR-31](./13-design-review.md), [04 §4.27](./04-api-specification.md), [05 §2.7](./05-pwa-client.md) |
| D16 | **Pair lock** — each person joins once (`users.claimed_at`); `person` invites only for the other role while unclaimed (one live link), then only own-account `device` links (never renaming); server CLI is the recovery path for device links | A must never be able to re-create B or change how she appears; both people should be able to add their own devices | [13 DR-34](./13-design-review.md), [08 §4.1](./08-security-privacy.md), [04 §4.2/§4.6–4.9](./04-api-specification.md) |
| D17 | **Logins never expire** — sessions end only on sign-out / device removal / admin revoke; cookie re-issued for 400 days when used after a day | It's a private two-person self-hosted app; no reason to time out, while device removal still cuts off a lost phone | [13 DR-36](./13-design-review.md), [08 §4.2](./08-security-privacy.md) |
| D18 | **Latest strip, Locket-style timeline, 3-tab nav** — 3 newest messages on top of Home; History Timeline is square tiles by month; History Map gets a photo rail; live map becomes a `/map` page (no Map tab); body-less PWA deletes fixed to send JSON content-type | Easy access to the newest messages, a cleaner photo wall, and a nav without a mostly-empty Map tab | [13 DR-35/DR-37/DR-38](./13-design-review.md), [05 §1–§2.7](./05-pwa-client.md), [12 §6/§9/§10](./12-visual-design.md) |
| D19 | **Symmetric experience** — both people see the other's status card + live-map preview, both share location/battery under their own switches (`sharing_settings` row per user, `GET /status` → `{ self, other }`, Live map with both layers), one Settings layout for both, either person can delete any message | It's a two-person app — neither should be a "receiver" or a "sender"; both deserve the same controls, cards and privacy switches | [13 DR-40/DR-42](./13-design-review.md), [04 §4.20–4.26](./04-api-specification.md), [05 §2.2/§2.5/§2.6](./05-pwa-client.md), [07](./07-telemetry-map-heart-rate.md) |
| D20 | **Gender-neutral copy** — all he/she/his/her/him UI text replaced with they/them/their or the other person's display name ("how they're doing", "Buzzes their phone", "Doodle something for them", "Shown on {name}'s status card") | Copy should fit both people and any names; no role is "him" or "her" | [13 DR-40](./13-design-review.md), [12 §9](./12-visual-design.md), [01 §2](./01-product-scope.md) |
| D21 | **Live map = latest spots only + Request update!**, **History map capped at newest 30 located photos** (per-user 1–100 in Settings → History), **map copy shortened** | Tracks cluttered the live map (photos memory wall is the history); asking the other person to refresh their spot is more useful; a capped map stays readable | [13 DR-44…DR-46](./13-design-review.md), [04 §4.28](./04-api-specification.md), [05 §2.5](./05-pwa-client.md), [07 §6.2](./07-telemetry-map-heart-rate.md) |
| D22 | **Vector maps in "Sticker & Ink"** — MapLibre GL + OpenFreeMap vector tiles, own light/dark style JSON generated from Liberty (`npm run map:style`), precise teardrop pins (tip + ground dot on the coordinate; photo thumb in the pin head), initial framing of both pins with **15 % padding per side**; **interaction retention** — newest `MESSAGE_RETENTION_COUNT` (default 200, `.env`) text interactions kept, pictures/drawings saved forever | Raster OSM tiles clashed with the sticker look and ignored dark mode; pins should point exactly at the spot and both people should always be in frame; unbounded notes added no value while photos are memories to keep | [13 DR-47…DR-49](./13-design-review.md), [ADR-0008](./adr/0008-vector-map-openfreemap.md), [07 §6.2–6.3](./07-telemetry-map-heart-rate.md), [12 §6.1](./12-visual-design.md) |
| D23 | **First-run onboarding + install reset** — on a fresh install the first account created at `/join` becomes user one and immediately gets a 24-hour single-use invite link for user two (Home invite card + Settings → Devices); owner-only **Reset install** (type RESET) or `npm run reset -- --yes` moves the data dir into `${BACKUP_DIR}/reset-<stamp>/` and bootstraps a fresh install; `.env` untouched | No more "invite yourself first": the first person just opens the app; only two accounts ever exist (pair lock unchanged); wiping for a clean live test is reversible and one action | [13 DR-50…DR-52](./13-design-review.md), [ADR-0009](./adr/0009-first-run-onboarding-and-install-reset.md), [08 §4.1](./08-security-privacy.md) |
| D24 | **Update prompt + invite-link invalidation popup** — `controllerchange` → worker `get-version` build-id check → butter "A new version is ready" banner (Reload) only when the page really runs an old build; foreground `registration.update()` for long-lived PWAs; `Me.partner.invite` (`{ id, expiresAt }` only) lets Home pop "Your invite link expired / was replaced" while user two hasn't joined, with a one-tap new 24-hour link | Open PWAs should not silently stay on old code after a deploy (but a normal reload must not nag); a dead invite link should not sit on Home unnoticed — the holder should be nudged to make a new one | [13 DR-53…DR-54](./13-design-review.md), [05 §2.2/§4.2a](./05-pwa-client.md), [04 §2](./04-api-specification.md) |
| D25 | **One-command production install + service** — `./install.sh [--origin https://…]` (Node 26 check → `npm ci` → `.env` from `.env.example` with VAPID keys/`ORIGIN`/`PORT`/`HOST`/`BODY_SIZE_LIMIT=13M` → DB seed → build → systemd system/user unit or launchd plist → restart + active check), `install.sh` falls back to nvm when the available Node is missing or below 26 (`nvm install --lts`, `nvm alias default 'lts/*'`, using the invoking user's nvm under sudo), `npm start` loads `.env` via `--env-file-if-exists`, Cloudflare Tunnel sample (`deploy/cloudflared-config.yml.example`), README Quick start at the top, GitHub Actions CI, Conventional Commits; the installer also confirms the service answers on `127.0.0.1:<port>/api/v1/health`, explains per-user vs system systemd units (visible in `systemctl --user`, not `systemctl`) and warns when linger is off | Server setup was a dozen easy-to-miss manual steps (Node, VAPID keys, ORIGIN, `BODY_SIZE_LIMIT` not reaching adapter-node, unit file paths/user); it should be one command that is safe to re-run and keeps `.env`/`data/` | [13 DR-55](./13-design-review.md), [10 §4.2/§5.1](./10-operations-deployment.md), [`deploy/cloudflared-config.yml.example`](../deploy/cloudflared-config.yml.example) |
| D26 | **Trips** — History → **Trips** tab; anyone creates a **personal** (creator-only edits/uploads) or **duo** (both edit/upload) trip; trip page `/trips/<id>` with a **grouped-pin map** of geolocated photos (`clusterTripImages`, 40 m radius → butter cluster pin + count badge → "Photos here" sheet), a photo wall by day with multi-select upload (EXIF-first/device-fallback location, toggle), and an editable free-form "What happened" note with **no length limit** (owner(s) only); `trips` + `trip_images` tables (`0006`), media cleanup aware of trip photos | Photos were a flat memory wall — trips give them chapters with a map that stays readable because nearby shots collapse into one sticker pin; the story text should not be capped | [13 DR-58](./13-design-review.md), [03 §3.13–3.14](./03-data-model.md), [04 §4.30–4.36](./04-api-specification.md), [05 §2.7a](./05-pwa-client.md) |
| D27 | **Installer hands runtime files to the service user on `sudo` runs** — `chown -Rh` of `.env`, `node_modules/`, `build/`, `.svelte-kit/`, the data dir and backups to `SUDO_USER` before registering/starting the service | The service runs as the checkout owner, so root-owned `.env` (0600) / `data/` made it exit with `status=1/FAILURE` (EACCES) after `sudo ./install.sh` | [13 DR-59](./13-design-review.md), [10 §4.2/§5.1/§10](./10-operations-deployment.md), README |
| D28 | **Drawings on the History timeline** — `GET /history/photos` returns pictures **and** drawings; the Timeline shows drawing tiles like pictures with a mint pencil badge and a "Doodle" detail sheet; the Map tab, photo rail, History map limit and footer stay pictures-only (drawings never have a location) | Doodles are memories too and should sit in the memory wall next to photos | [13 DR-60](./13-design-review.md), [05 §2.7](./05-pwa-client.md), [04 §4.27](./04-api-specification.md) |
| D29 | **Version info + automatic version bump** — a pre-commit git hook bumps the patch version in `package.json` (+ `package-lock.json`) on every commit (`npm install` / `npm run hooks:install` enables it); builds bake in version, short commit, subject, date, dirty flag and a unique `buildId`; Settings → **Version** shows "This app · on this device" beside "Server · running build" with a status pill, a **Reload to update** card when the server runs a newer build, and a "server checkout is ahead of its running build" warning when the repo was pulled without rebuilding; `GET /api/v1/version` + `GET /api/v1/health` (`version`, `commit`, `buildId`); the open app polls `/api/v1/health` every 60 s to raise the "A new version is ready" banner even when the service worker has not swapped | A prod update (`git pull` + restart without rebuild, or a stale installed PWA) looked like it had not landed; there was no way to compare the phone's build with the server's | [13 DR-61](./13-design-review.md), [05 §2.6 / §4.2a](./05-pwa-client.md), [04 §4.1/§4.1a](./04-api-specification.md), [10 §8 / §10](./10-operations-deployment.md) |
| D30 | **Update script (`./update.sh`)** — after `git pull`, `./update.sh` (or `sudo ./update.sh` for a system-wide service / LaunchDaemon) finds the installed service, stops it, runs `npm ci` only when `package-lock.json` changed, rebuilds (`npm run build`), hands runtime files back to the service user on sudo runs, starts the service again and waits for `/api/v1/health` (prints the running version + commit); auto-detects systemd system/user units and launchd agents/daemons, refuses with exact instructions on wrong privileges, shares the nvm-aware Node check with the installer (`scripts/ensure-node.sh`) | `./install.sh` was an installer (re-runs `npm ci`, rewrites the unit, never stops the service before replacing `build/`); updating after a pull should be one command: stop, rebuild, restart | [13 DR-62](./13-design-review.md), [10 §8 / §10](./10-operations-deployment.md) |
| D31 | **Trip photos keep their own metadata** — each trip photo stores its capture date (`takenAt`, EXIF DateTimeOriginal → CreateDate → file date, never the upload time) and a location from its own EXIF GPS tags only (the API rejects `device` locations); the wall is grouped by the day each photo was taken ("Today" / "Fri, Jul 10" / "Unknown date" last) with an **Oldest first / Newest first** choice in Settings → History (`tripPhotoOrder`); photos without a geo-tag are never pinned — the map shows "N images with no geo-tag" (hidden when all are geotagged) or a dashed card when none are located | Uploading at the end of the day should still place each photo on the day/spot it was taken, not where the uploader is now; untagged photos need a clear count instead of silently missing pins | [13 DR-63](./13-design-review.md), [03 §3.14](./03-data-model.md), [04 §4.35](./04-api-specification.md), [05 §2.7a](./05-pwa-client.md) |

---

## 3. Scope at a glance

**In v1 (implemented unless marked)**

- [x] **First-run onboarding + reset:** a fresh install shows "You're first. This is your account." at `/join` → the first account created is user one and gets a 24-hour invite link for user two (`GET /auth/state`, `POST /auth/first-account`, 409 afterwards); Home "Invite your person" card (Copy / Share, regenerate while unclaimed) + Settings → Devices block for either person while the other is unclaimed; owner **Reset install** sheet (type RESET) / `npm run reset -- --yes` → DB + uploads moved to `reset-<stamp>/` backup, fresh unclaimed install, `.env` kept
- [x] **Update prompt + invite-link popup:** "A new version is ready" banner (`UpdatePrompt.svelte`; `controllerchange` + worker `get-version` vs page `__BUILD_ID__`, foreground update check); Home `Sheet` popup "Your invite link expired" / "Your invite link was replaced" (once per dead link, **Create a new 24-hour link** / **Not now**) driven by `Me.partner.invite`; "A link is already active — it expires in …" note after reload; requested **data-export command is NOT done — deferred for later** (export = copy/zip `data/` or `npm run backup`)
- [x] **Trips:** History → Trips tab (list + New trip sheet with Personal/Duo choice); `/trips/<id>` page with map of geolocated trip photos grouped into cluster pins, photo wall by day, multi-select/camera upload with "Save location with these photos", editable "What happened" notes with no length limit (owner(s) only), photo sheet (location, Save image, Delete), Delete trip; personal = creator only, duo = both; server-enforced; shared `client/images.ts` helpers (also used by the Composer)
- [x] **Drawings on the History timeline:** `GET /history/photos` returns pictures **and** drawings; the Timeline shows drawing tiles like pictures (mint pencil badge, "Doodle" detail sheet); the Map tab / rail / History map limit / footer count located pictures only; offline cache filter includes drawings
- [x] **Version info + update detection:** `.githooks/pre-commit` + `scripts/bump-version.mjs` bump the patch version on every commit (`scripts/install-hooks.mjs` via `prepare` / `npm run hooks:install`); `scripts/build-info.mjs` + Vite `define` bake `APP_BUILD` (version, commit, subject, date, dirty, builtAt, buildId) into the bundles; `/api/v1/health` reports the running build; `/api/v1/version` compares it with the server's git checkout (`rebuildNeeded`); Settings → **Version** card ("This app" vs "Server · running build", status pill, Reload to update, checkout-ahead warning); the `(app)` layout polls `/api/v1/health` every 60 s to raise the "A new version is ready" banner; `tests/version.test.ts`
- [x] **Update script:** `update.sh` → `scripts/update.mjs` / `update-lib.mjs` (`npm run update:app`): stop the installed service → `npm ci` if the lockfile changed → build → hand runtime files to the service user on sudo runs → start → health check with version/commit; shared `scripts/ensure-node.sh`; `tests/update.test.ts`
- [x] **Trip photo metadata + ordering:** trip photos keep their own EXIF capture date + GPS only (never the uploader's current location/time; API rejects `device` locations); migration `0007_trip_metadata.sql` (`taken_at`, clears legacy device spots, `users.trip_photo_order`); wall grouped by taken day via `groupTripImagesByDay` (`shared/trip-order.ts`) with "Unknown date" last; Settings → History "Order photos in trips" (Oldest / Newest first, `PATCH /me { tripPhotoOrder }`); "N images with no geo-tag" note (hidden when all geotagged; dashed card when no pins); `readExifMeta` / `readTripImageMeta`; `tests/trip-order.test.ts` + updated `tests/trips.test.ts`/`auth.test.ts`
- [x] **One-command install + service:** `./install.sh --origin https://…` / `npm run install:app` — Node 26 check, `npm ci`, `.env` from `.env.example` (VAPID keys, `ORIGIN`, `PORT`, `HOST`, `BODY_SIZE_LIMIT=13M`), DB seed, build, systemd system or per-user unit / launchd LaunchAgent, restart + active check; existing `.env`, `data/` and `backups/` are kept on re-runs; when `node` is missing or below 26 and nvm is installed, `./install.sh` installs the latest LTS with `nvm install --lts`, switches to it and sets `nvm alias default 'lts/*'` (under `sudo` using the invoking user's nvm); `deploy/cloudflared-config.yml.example`; `.github/workflows/ci.yml`; README Quick start
- [x] **Pair lock**: one-time person invite per person (owner invites partner once; a newer link replaces an older unused one; locked after claim — `409 already_claimed`), own-account **device links** for both roles (never rename; `403` for the other account), join page preview ("Add this device." / "You've got an invite."), partner sees/removes her own devices, owner sees/removes all, CLI `npm run invite [--kind]` (person while unclaimed, device afterwards; admin recovery)
- [x] Session cookies (`__Host-session` in prod) that **never expire** (revoked only by sign-out, device removal or admin revoke; 400-day sliding cookie), device list, revoke device, logout
- [x] Installable PWA (manifest, generated icon set, hand-written service worker, offline page, install/notification help, SPA shell)
- [x] **Symmetric Home** for both people: the other person's **status card** ("how they're doing" — presence, last known spot, battery; heart-rate tile hidden for now) and an **"Open the live map"** card below the notices; both get 2×2 send tiles (quiet note / notify / picture / **draw**), the composer with caption + hidden-preview + **location** toggles, and the same combined thread
- [x] **Symmetric sharing (both ways):** both people sample location in the foreground, heartbeat battery (where supported) and upload under their own epoch; own sharing switches (location, battery, pause, delete own history) edit only the caller's `sharing_settings` row; `GET /status` → `{ self, other }` with `other` filtered by that person's switches; **Live map** shows only each person's **latest spot** (You sky / the other person coral) + a shared "Sharing is on / Share now" card + **Request update!** (`POST /telemetry/request` → push "*{name} has requested a location update*"; their app takes a fresh fix when open or on notification tap); live-map tracks/`shareHistory`/`historyHours` removed; `0004_symmetric_sharing.sql`; either person can delete any message/picture; unified Settings layout (Sharing · Notifications · Devices · History · Your name · Data & backups · Help & about) and gender-neutral they/them copy everywhere
- [x] **History map limit:** only the newest **30** located pictures appear on the History map (pins + rail + badge) by default — per-user 1–100 in Settings → History (**Photos on the map**, `PATCH /me { historyMapLimit }`, `Me.config.historyMapLimit`, `users.history_map_limit`, `0005_history_map_limit.sql`); the timeline stays unlimited; footer "newest X of Y located pictures (change the limit in Settings)" when capped. Live map and sharing copy reviewed and shortened (DR-46)
- [x] **Home** `/` for both: **Latest** strip (the 3 newest messages + "All messages ↓"), shared day-grouped thread (sender "You"/other name, Read/Sent receipts, unread dot, coral "new" pill, Mark all read, Load older, `?m=<seq>` deep link → detail sheet), legacy `/inbox?m=` and `/sent` redirects; Delete on every message for both people; bottom nav **Home · History · Settings** and a separate "Live map" page (`/map`) with a Home back link
- [x] **Drawing canvas**: Paper/Night background, 7-colour palette, eraser, undo, clear → 1024 px PNG → WebP → `drawing` message ("✏️ Sent you a drawing")
- [x] **Picture location**: "Save location with this picture" switch (default ON) — EXIF GPS read from the original photo with `exifr`, else device geolocation (`source: device` + accuracy), off = stripped, neither = sent without + toast; Saved location box in the message detail with an OSM "Map ↗" link
- [x] **History** `/history` (both roles): **Timeline** as a Locket-style grid of square photo tiles (3 cols, 4 from 520 px) grouped by month ("December 2026") with unread-dot + location-pin overlays, tap → detail sheet, Load older; **Map** tab with thumbnail pins and a horizontal photo rail (pin → card highlights; card → detail sheet)
- [x] Web Push pipeline for **both roles**: VAPID config, subscription upsert, hint payload builder (`/?m=<seq>`), recipient fan-out (partner → owner, owner → partner), SQLite-backed job queue with retries/backoff, auto-disable on 410, test notification, service-worker push/click handlers, readiness notices (HTTPS / iOS install / dev build / blocked) on Home and in Settings for both
- [x] Your sharing controls: location master switch, battery, pause, delete history (with telemetry epoch so stale outbox data can't resurrect it) - heart-rate switch hidden for now; no track-history window (tracks dropped)
- [x] Foreground location sampler (5-min default while open), IndexedDB outbox with batch upload/backoff, heartbeat + battery
- [x] **Themed vector maps:** MapLibre GL + OpenFreeMap vector tiles/glyphs, reskinned to Sticker & Ink in light and dark (own 91-layer style JSON generated by `scripts/build-map-style.mjs`), **precise teardrop pins** whose tips land on a ground dot at the exact coordinate (accuracy circles as GeoJSON polygons), photo pins with the thumbnail in the pin head; **both live pins framed with ~15 % padding per side** (+ pin-head headroom, `maxZoom` 15); latest spots only (You sky / the other person coral), auto-refresh while visible, recenter, **Request update!**; no tracks/history
- [x] **Interaction retention:** only the newest `MESSAGE_RETENTION_COUNT` (default **200**, `.env`; 0 = off) text interactions (quiet notes + notifications) are kept — enforced on every new message + hourly maintenance; pictures and drawings are saved forever and never count
- [x] Server-side retention (location samples 30 days; text interactions newest 200, images forever), orphan-media cleanup, backup script (`npm run backup`)
- [x] "Sticker & Ink" visual system, light/dark tokens, icon set, Pip mascot, app icons
- [x] 97 automated tests (Vitest) + production build and live browser walks verified (reciprocal thread, EXIF/device/no-location pictures, History tiles + map rail, pair-lock matrix, never-expiring sessions, device removal, delete from the UI, first-run onboarding → 24 h invite → join, in-app reset + CLI reset, update prompt with build-id check, invite-link expired/replaced popup, installer helpers, Trips: permissions, unlimited notes, media conflicts, orphan cleanup, map clustering)

**Stretch — done**

- [x] Drawing canvas ("draw something" → PNG → same pipeline as pictures → drawing message) — shipped as the mint **Draw** tab/tile (`drawingEnabled: true`)

**Hidden for now**

- Heart-rate UI (status-card tile, "Share heart rate" switch, manual "Log a reading"): removed from the screens at the owner's request. The backend field/sample slot (`shareHeartRate`, `/telemetry/heart-rate`, status payload) is untouched so it can come back without a migration.

**Later / future (designed for, not built now)**

- Optional self-hosted ntfy channel with AES-256-GCM envelope (spec written in 06 §5)
- Native Android companion for 24/7 background location + home-screen drawing widget
- COROS heart-rate ingestion (manual "Log a reading" exists today)
- Data-export command `npm run export` (deferred — not built yet; for now copy/zip `data/` or use `npm run backup`)
- Self-hosted map tiles, reactions, E2EE stored messages

**Explicitly out of scope**

- Android home-screen widgets (dropped for now), iOS native app, App Store / TestFlight, FCM setup, UnifiedPush setup, multi-pair tenancy, public registration, live continuous tracking, voice/video.

---

## 4. Document map

| Doc | What it covers |
|---|---|
| [`00-source-conversation.md`](./00-source-conversation.md) | Digest of all 22 messages in the shared chat, what carries over, what was superseded by the current brief |
| [`01-product-scope.md`](./01-product-scope.md) | Problem, roles, principles, feature list with IDs, user stories + acceptance criteria, non-functional requirements |
| [`02-architecture.md`](./02-architecture.md) | System diagram, components, flows, stack and versions, repo layout, architectural rules |
| [`03-data-model.md`](./03-data-model.md) | ER diagram, SQLite schema, indexes, pragmas, idempotency, retention, backups |
| [`04-api-specification.md`](./04-api-specification.md) | Conventions, auth, errors, every `/api/v1` endpoint with payloads, sync algorithm |
| [`05-pwa-client.md`](./05-pwa-client.md) | Routes, screens, manifest, service worker, install & push UX per platform, client data layer, visual direction |
| [`06-notifications-and-push.md`](./06-notifications-and-push.md) | Delivery model, Web Push specifics, job queue, optional ntfy provider + AES-256-GCM envelope, presence, sync triggers |
| [`07-telemetry-map-heart-rate.md`](./07-telemetry-map-heart-rate.md) | Sharing policy, foreground sampling algorithm, battery, map spec, status card, COROS analysis |
| [`08-security-privacy.md`](./08-security-privacy.md) | Threat model, authorization matrix, crypto, web hardening, secrets, privacy, incident runbook |
| [`09-roadmap.md`](./09-roadmap.md) | Phases M0–M7 with tasks, deliverables, acceptance criteria, effort, test strategy, definition of done, implementation snapshot |
| [`10-operations-deployment.md`](./10-operations-deployment.md) | Dev setup, env vars, build/run, Cloudflare, backups, updates, runbook |
| [`11-risks-open-questions.md`](./11-risks-open-questions.md) | Risk register, open questions with recommended defaults, glossary |
| [`12-visual-design.md`](./12-visual-design.md) | **"Sticker & Ink"** visual system: principles, colour tokens + contrast table, typography, shapes, components, motion, copy deck, screen compositions, a11y |
| [`13-design-review.md`](./13-design-review.md) | **Critique & fixes:** 63 findings DR-01…DR-63 (onboarding, paused-state leak, telemetry epoch, referrer/CSP/SW issues, reciprocal scope, pair-wide reads, picture location, History, map stacking, pair lock, never-expiring sessions, body-less DELETE CSRF bug, Latest/nav, Locket tiles, symmetric status/sharing/map/settings, gender-neutral copy, live-map latest-spot/Request update!, History map limit, map copy, vector map reskin, precise pins/15 % framing, interaction retention, first-run onboarding, install reset, SW update prompt, invite-link invalidation popup, production installer, installer nvm fallback, installer diagnostics, Trips, sudo ownership handoff, drawings on the History timeline, version info & update detection, update script, trip photo metadata…), what running it caught, what's still open |
| [`adr/`](./adr/) | Architecture decision records (9) — including [ADR-0008](./adr/0008-vector-map-openfreemap.md) (MapLibre + OpenFreeMap, own reskinned styles) and [ADR-0009](./adr/0009-first-run-onboarding-and-install-reset.md) (first-run onboarding + install reset) |

---

## 5. Environment notes (verified on the planning machine)

| Item | Value |
|---|---|
| Working directory | `C:\Users\leo\Downloads\gem-annoy-me` (not a git repo yet — `git init` is still pending) |
| Node.js | **v26.15.1** installed at `C:\Program Files\nodejs\node.exe` |
| npm | **11.21.3** (`C:\Program Files\nodejs\npm.cmd`) |
| SQLite | Built into Node via `node:sqlite` (SQLite 3.54.1, WAL, `backup()` verified working) |
| WebCrypto | `globalThis.crypto.subtle` available |
| Gotcha | `C:\Program Files\nodejs` is **not on `PATH`** in a fresh shell/agent session. Use the full path or add it to `PATH`. |
| Gotcha | Windows PowerShell 5.1 `Get-Content`/`Set-Content` default to ANSI and corrupt UTF-8 (em dashes, emoji). Use the editor tools or Node scripts for text edits. |

Installed stack (resolved Dec 2026):

| Package | Version | Role |
|---|---|---|
| `@sveltejs/kit` / `svelte` / `vite` | 3.7.0 / 5.63.0 / 8.4.6 | App framework, UI, bundler |
| `@sveltejs/adapter-node` | 6.0.8 | Standalone Node server (`node build`) |
| `tailwindcss` / `@tailwindcss/vite` | 4.3.5 | Utility CSS + tokens |
| `typescript` / `svelte-check` | 6.0.3 / 4.8.2 | Types & checks |
| `zod` | 4.6.7 | Shared validation schemas |
| `web-push` | 4.0.0 | Web Push / VAPID (ESM named exports) |
| `sharp` | 0.35.6 | Image validation + WebP re-encode |
| `maplibre-gl` | 6.23.1 | Vector maps (dynamic import only on `/map` and History's Map tab; worker asset via Vite `?url`) |
| `openfreemap` (tiles, not an npm package) | — | Vector tiles + glyphs at `https://tiles.openfreemap.org`; style JSON bundled in `src/lib/client/map/` |
| `idb` | 8.0.4 | IndexedDB (kv, outbox, message cache) |
| `@fontsource-variable/fredoka` | 6.0.0 | Self-hosted display font |
| `exifr` | 7.1.3 | Client-side EXIF GPS read in the Composer (dynamic import) |
| `vitest` | 5.1.2 | Unit / service tests + installer helpers + trips (97) |
| `piexifjs` | (dev) | Generates GPS-tagged JPEG fixtures for verification only (not shipped) |
| `@playwright/test` | _not installed yet_ | Planned for M6 E2E |

> SvelteKit 3 differs from SvelteKit 2 in several ways that matter here: config lives inside `vite.config.ts` (`sveltekit({ adapter, csp, serviceWorker })`), server/shared imports use the package `#lib/*` subpath imports with explicit `.ts` extensions, the service worker module is `$app/manifest` (not `$service-worker`), `Handle` comes from `@sveltejs/kit/hooks`, and `goto` takes `{ replace: true }`. See [13 §3](./13-design-review.md#3-implementation-notes-that-changed-the-plan).

---

## 6. Try it now

```powershell
$env:Path = "C:\Program Files\nodejs;$env:Path"
cd C:\Users\leo\Downloads\gem-annoy-me
npm install
npm run setup                      # .env + VAPID keys + data/app.db + empty accounts (nobody joined yet)
npm run dev                        # http://localhost:5173 → create the first account → 24 h invite link for your person
npm test                           # 124 tests
npm run reset -- --yes             # optional: move data/ into backups/reset-<stamp>/ and start fresh
npm run map:style                  # optional: regenerate the reskinned vector map styles from OpenFreeMap Liberty
npm run build; npm start           # production build on :3000 (needs ORIGIN=http://localhost:3000)
```

`npm run dev` listens on all interfaces (`vite dev --host`) and runs without a service worker (Vite HMR); notifications, offline fallback and the installable PWA are verified against `npm run build && npm start` (set `ORIGIN` to match the URL you open).

**Testing on a phone over your LAN (http):** open the app at `http://<lan-ip>:5173` — invite links created in-app on that device are rewritten to the LAN address in dev, and `npm run invite -- --role owner` prints a `localhost` URL plus `http://<lan-ip>:5173/...` links for the same Wi-Fi. The dev server accepts an `Origin` whose host matches the request's `Host`, so joins and messages work on the LAN even though `.env` still says `ORIGIN=http://localhost:5173`. Plain-http LAN is **not a secure context**: the app works for joining, messaging, drawing (UUID fallback) and picture location **from EXIF GPS** (read client-side), but device geolocation, push notifications, the service worker and install need HTTPS — the UI explains this in a "Notifications need HTTPS" notice, and a picture without GPS is sent without a location (toast). Use a Cloudflare Tunnel (or the deployed HTTPS site) for the full experience. In production the strict `ORIGIN` match applies.

**Next steps:** [09 §"Implementation snapshot"](./09-roadmap.md) → M6 polish (Playwright E2E, axe/Lighthouse, light-theme pass), M7 deploy (Cloudflare, backups drill, real-device checklist). Deferred for later: a data-export command (for now zip `data/`).

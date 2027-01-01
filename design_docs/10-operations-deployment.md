# 10 — Operations & Deployment

How to run it locally, deploy it, keep it alive, back it up and fix the usual problems. Examples assume Linux for production (Debian/Ubuntu-style paths) and Windows for local development.

---

## 1. Environments

| | Local dev | Production |
|---|---|---|
| Machine | This Windows box (`C:\Users\leo\Downloads\gem-annoy-me`) | Home server / VPS he controls |
| URL | `http://localhost:5173` (`npm run dev`) | `https://annoy.example.com` (placeholder) |
| Node | v26.15.1 at `C:\Program Files\nodejs` (add to `PATH`; not on `PATH` by default) | Node 26 LTS (container or host install) |
| Data | `./data/` (gitignored) | `${DATA_DIR}` = `/var/lib/annoy` |
| Push | Disabled or test keys | Real VAPID keys, `PUSH_ENABLED=true` |
| HTTPS | Plain HTTP is fine (secure-context APIs: `localhost` counts as secure) | Cloudflare edge TLS + Tunnel or Full (strict) to origin |
| ntfy | off | off (v1); optional `push.example.com` later |

> **Note:** Geolocation, service workers and Push require a secure context. `http://localhost` is accepted by browsers; a LAN IP like `http://192.168.x.x` is **not**. To test on a real phone before deploying, use a Cloudflare Tunnel / temporary HTTPS URL or deploy to production early (M3 acceptance needs a real phone).

---

## 2. Local development quickstart

```powershell
# Node is installed but not on PATH in fresh shells:
$env:Path = "C:\Program Files\nodejs;$env:Path"

cd C:\Users\leo\Downloads\gem-annoy-me
npm install                 # once
npm run setup               # creates .env (with VAPID keys), data/app.db, two empty accounts (nobody joined yet)
npm run dev                 # http://localhost:5173 → "You're first. This is your account." → user one + 24 h invite link for user two
```

Other scripts: `npm run check` (svelte-check), `npm run lint` (Biome), `npm test` (Vitest, 491 tests), `npm run build`, `npm start` (`node --env-file-if-exists=.env build`), `npm run backup`, `npm run reset -- --yes` (move the data dir to `backups/reset-<stamp>/` and start fresh), `npm run push:reset`, `npm run map:style`, `npm run hooks:install` (enable the pre-commit version-bump hook; `npm install` does it via `prepare`), `npm run update:app` (same as `./update.sh`, see §8), `node scripts/make-icons.mjs` (regenerate icons).

**Production (on a server):** `./install.sh --origin https://annoy.example.com` — checks Node, runs `npm ci`, creates `.env` from `.env.example` (VAPID keys, `ORIGIN`, `PORT`, `HOST`, `BODY_SIZE_LIMIT=100M`), seeds the database, builds and registers + starts the service. See §5.1.

**First run:** open the app (no invite needed). The first person creates user one on `/` → `/join` ("You're first. This is your account.") and immediately gets a 24-hour single-use invite link for user two on Home ("Invite your person" → Copy / Share). Send it; user two opens it, picks their own name and joins. After that both accounts are locked. `npm run invite -- --role owner|partner` remains the admin bootstrap/recovery path (person while unclaimed, device link afterwards).

**Service worker & push in dev:** `npm run dev` intentionally runs **without** a service worker (Vite HMR modules cannot be evaluated inside a worker). To verify the installable PWA, offline page, push subscription and production CSP, use the production build:

```powershell
$env:ORIGIN = "http://localhost:3000"; $env:PORT = "3000"
npm run build
npm start
```

`NODE_ENV` defaults to production when unset, so `npm start` gets `__Host-session` cookies and HSTS automatically (browsers accept `__Host-` cookies on `http://localhost`). Real push delivery still needs a browser/device that actually grants the notification prompt (see M7 checklist).

### Phone testing over your LAN (plain http, dev only)

`npm run dev` runs `vite dev --host`, so the dev server listens on all interfaces (e.g. `http://192.168.1.10:5173`). `npm run invite -- --role owner` prints the usual `localhost` link **plus `http://<lan-ip>:5173/join/...` URLs for every non-internal IPv4 address** when `ORIGIN` points at localhost. On the phone, open the LAN link on the same Wi-Fi.

- **Why it works without editing `.env`:** in development the CSRF guard accepts an `Origin` whose host matches the request's `Host` header, so the API works from `http://192.168.1.10:5173` even while `ORIGIN=http://localhost:5173`. An `ORIGIN` written as `http://0.0.0.0:5173` is normalised to `http://localhost:5173` in dev (it is a listen address, not openable in a browser) and is **rejected in production**. Production remains strict: only the exact `ORIGIN` is accepted (other origins get `403 forbidden` + a `csrf_rejected` warning log with both hosts).
- **What does not work on plain-http LAN** (not a secure context): service worker/install/offline page (dev has none anyway), Web Push (Home shows "Notifications need HTTPS"), and **device geolocation** — so the picture composer's EXIF-first location still works (EXIF is read client-side), but when a photo has no GPS the device fallback returns nothing and the picture is sent without a location (toast "Couldn't get your location — sending the picture without it."). The live map shows the permission/unavailable hint. Cookies are the dev `session` cookie without `Secure`, so login/join works.
- **What does work:** joining, Home (shared thread, composer, send tiles), sending notes/notifications/pictures/drawings in both directions (UUIDs fall back to `crypto.getRandomValues()`), picture location from EXIF GPS, History timeline + map pins, the live map *view*, settings, sign-out.
- **For the full experience on a phone** use HTTPS: a Cloudflare Tunnel to the dev server is fine for testing push, or run the production build (`npm run build && npm start` with `ORIGIN` set to the https URL) on a server/tunnel.

**Tests:** `tests/setup.ts` gives every test file its own temp `DATA_DIR`, so `npm test` never touches `data/`. On Windows, edit UTF-8 files with the editor tools or Node — PowerShell 5.1's `Get-Content`/`Set-Content` default to ANSI and corrupt em dashes/emoji.

---

## 3. Configuration (`.env`)

Validated at boot by `src/lib/server/config.ts`; invalid/missing values abort startup with a readable message. `.env.example` documents every key.

| Variable | Default | Notes |
|---|---|---|
| `NODE_ENV` | `production` when unset | Vite dev sets `development`, tests set `test`. Production ⇒ `__Host-session` + `Secure` cookie, HSTS header. |
| `PORT` | `3000` | adapter-node |
| `HOST` | `127.0.0.1` | Bind loopback behind a tunnel/reverse proxy |
| `ORIGIN` | `http://localhost:5173` in dev; required in prod | Exact public origin, e.g. `https://annoy.example.com`; used for invite URLs and the allowed `Origin`. Dev additionally accepts same-host origins (LAN testing) and treats a `0.0.0.0` host as `localhost`; prod rejects `0.0.0.0` and any non-matching origin |
| `DATA_DIR` | `./data` | Holds `app.db` (+ `-wal`, `-shm`), `uploads/` (stored JPEG masters / videos / WebP thumbs) and `cache/media/` (cached WebP derivatives; created on demand, excluded from uploads counts) |
| `BODY_SIZE_LIMIT` | `100M` | **adapter-node's own limit** (default 512 KB) — covers the 12 MB image upload and trip videos up to 90 MB + poster + multipart overhead (also keeps the request under Cloudflare's 100 MB cap). Old installs with `13M` are raised by `./install.sh` / `./update.sh` |
| ~~`SESSION_TTL_DAYS`~~ | — | **No longer used (ignored if still present).** Sessions never expire; they end only by sign-out, device removal or admin revoke. The cookie is re-issued for 400 days whenever the app is used after a day |
| `LOCATION_RETENTION_DAYS` | `30` | Auto-purge window for `location_samples` |
| `MESSAGE_RETENTION_COUNT` | `200` | Interaction log retention: keep only the newest N text interactions (quiet notes + notifications); pictures and drawings are saved forever and never count. `0` = keep every interaction. Enforced on every new message and by the hourly maintenance job (+ at boot) |
| `MEDIA_DERIVATIVE_MAX_EDGE` | `1200` | Long edge (200–2560 px) of the WebP derivative built on the fly from the stored JPEG and served to the app for full pictures; thumbnails stay 480 px |
| `MEDIA_CACHE_HITS_PER_DAY` | `2` | Derivative cache threshold (0–1000): an image requested **more than** this many times on one UTC day is written to `DATA_DIR/cache/media` (default 2 → cached on the 3rd hit) |
| `MEDIA_CACHE_TTL_DAYS` | `5` | Days (0–3650, fractions allowed) a cached derivative stays alive; every cache hit resets the timer. `0` disables the on-disk cache (always built on the fly) |
| `FLIGHT_ROUTE_API_BASE` | `https://api.adsbdb.com/v0` | Flight tracker free route/airline API base (adsbdb.com; no key). Server-side only. |
| `FLIGHT_LIVE_API_BASE` | `https://api.adsb.lol/v2` | Flight tracker free live ADS-B API base (adsb.lol). Server-side only. |
| `FLIGHT_POLL_INTERVAL_MS` | `180000` | Minimum time between batched live flight polls (30 000–3 600 000 ms). One request covers all tracked callsigns; anonymous adsb.lol quota is 500 req/day per IP (optional key raises it). Background job ticks every 30 s and only polls active/windowed flights; HTTP 429 pauses until `Retry-After` and manual **Refresh live** has a 20 s throttle. |
| `ADSB_LOL_API_KEY` | — | Optional adsb.lol API key (`x-api-key`), server-only; raises the anonymous quota (free adhoc key 1,000 req/day, feeder 7,200). |
| `PUSH_ENABLED` | `true` | Registers the Web Push provider |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | generated by `setup` | `npx web-push generate-vapid-keys` |
| `VAPID_SUBJECT` | `mailto:<email>` or origin URL | Required by Web Push (Apple expects a valid URL/mailto) |
| `NTFY_ENABLED` | `false` | Future optional provider |
| `NTFY_URL` / `NTFY_TOKEN` / `NTFY_TOPIC` | — | ntfy base URL, access token, random topic |
| `NTFY_ENVELOPE_KEYS` / `NTFY_ENVELOPE_ACTIVE_KID` | — | JSON map `{ "k1": "<b64url 32 bytes>" }` + active key id |
| `LOG_LEVEL` | `info` | `debug`/`info`/`warn`/`error` for the built-in JSON logger |
| `BACKUP_DIR` | `./backups` | Where `npm run backup` sets (`backup-<stamp>/`) and reset sets (`reset-<stamp>/data/` + `manifest.json`, written by owner **Reset install** in the app and by `npm run reset`) go. Used by the server config and the scripts; set to `/var/backups/annoy` in production. Reset sets are never auto-pruned |
| `OWNER_NAME` / `PARTNER_NAME` | `Me` / `Partner` | Only read by `npm run setup` when seeding the two accounts (neutral placeholders; the first person sets their own name at `/join`, user two on their invite link, editable later in Settings) |

Secrets live only in `.env` (chmod 600 on the server); `.env` is gitignored.

---

## 4. Build & run

### 4.1 Node process

```bash
npm ci
npm run build                              # outputs build/ (adapter-node)
node --env-file-if-exists=.env build       # .env is loaded before adapter-node reads PORT / HOST / BODY_SIZE_LIMIT; serves on 127.0.0.1:$PORT
```
Migrations run at boot inside a transaction; the job runner (push queue + retention) starts with the server. One process handles HTTP + workers — no external queue, cron or database service.

`.env` is read by Node itself (`--env-file-if-exists=.env`, used by `npm start` and the generated service files), so adapter-node's own variables (`PORT`, `HOST`, `BODY_SIZE_LIMIT`) are in place before the handler loads. Variables already set in the real environment win over `.env`. Without `--env-file`, `BODY_SIZE_LIMIT` must come from the process environment (adapter-node reads it before the app's config loader runs).

### 4.2 Services: systemd (Linux) / launchd (macOS) — generated by the installer

`./install.sh` registers the app automatically and starts it (see §5.1). Updating an existing install does not rewrite the unit/plist: `./update.sh` (or `sudo ./update.sh` for a system service / LaunchDaemon) stops the installed service, rebuilds and starts it again (§8). The files the installer writes:

,  When the installer runs through `sudo`, `npm ci`, `.env`, `data/` and `build/` would be created as **root** while the unit runs as the checkout owner — root-owned `data/` or a 0600 root-owned `.env` makes the service exit immediately (`status=1/FAILURE`, `EACCES` in the journal). Before registering/starting the service the installer therefore runs `chown -Rh <user>:<group>` on `.env`, `node_modules/`, `build/`, `.svelte-kit/`, the data dir and the backup dir (only when `SUDO_USER` is set and not root) and prints "Runtime files handed to <user> (the service user)". `/etc/systemd/system/annoy-me.service`, enabled for `multi-user.target`, running as the checkout owner (`SUDO_USER`, else the owner of the app folder, else root) with that user's primary group. On a VPS checkout at `/opt/annoy` owned by `annoy` with `/usr/bin/node`, the generated unit is:

```ini
[Unit]
Description=Annoy Me (private PWA for two)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=annoy
Group=annoy
WorkingDirectory=/opt/annoy
Environment=NODE_ENV=production
ExecStart=/usr/bin/node --env-file-if-exists=.env build
Restart=always
RestartSec=3
TimeoutStopSec=20
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true

[Install]
WantedBy=multi-user.target
```

  `ExecStart` uses the Node that ran the installer (`process.execPath`), so install Node 26 system-wide or via the service user's nvm (`./install.sh` does the nvm case automatically); if the selected binary lives under root's home and the service user is not root, the installer refuses with a clear message instead of writing a unit that cannot start. `--env-file-if-exists=.env` makes Node load `.env` (`PORT`, `HOST`, `BODY_SIZE_LIMIT=13M`, `ORIGIN`, `DATA_DIR`, VAPID keys) before adapter-node starts. `ProtectSystem=full` keeps `/usr`, `/boot` and `/etc` read-only; the app folder, `data/` and `backups/` stay writable (put the checkout under `/opt`, `/srv` or `/home`, not `/etc`). After writing the file the installer runs `systemctl daemon-reload`, `systemctl enable annoy-me.service` and `systemctl restart annoy-me.service`, then waits for `systemctl is-active` and prints the last journal lines if it failed. Logs: `journalctl -u annoy-me -f`.
- **systemd, user unit** (default on Linux without root): `~/.config/systemd/user/annoy-me.service` — same unit without `User=`/`Group=` and with `WantedBy=default.target`; `systemctl --user daemon-reload && systemctl --user enable --now annoy-me`; the installer also tries `loginctl enable-linger <user>` (verified with `loginctl show-user <user> -p Linger`) so it starts at boot without a login. Before writing anything it checks `systemctl --user show-environment`: if the session has no per-user systemd bus it stops with a clear message pointing to `sudo ./install.sh` (system unit) instead of failing on `daemon-reload`. A per-user unit is **not** in the system-wide `systemctl` list — use `systemctl --user status annoy-me`, `journalctl --user -u annoy-me -f` — and it stops when the login session ends unless linger is on; when linger is off the installer prints a **Note** saying so. Logs: `journalctl --user -u annoy-me -f`.
- **macOS (launchd):** `~/Library/LaunchAgents/com.annoyme.annoy-me.plist` (`/Library/LaunchDaemons/…` when run with `sudo`), `RunAtLoad` + `KeepAlive`, `ProgramArguments` = node binary, `--env-file-if-exists=.env`, `build`; stdout/stderr go to `logs/annoy-me.out.log` / `logs/annoy-me.err.log` (gitignored). The installer boots out the old job, bootstraps the new one and checks `launchctl print`.
- **Windows:** automatic service registration is not provided; `node scripts/install.mjs …` skips the service step and you start the app with `npm start` (or register `npm start` with Task Scheduler / NSSM yourself).

Re-run `./install.sh --origin https://new-host` after a tunnel hostname change (rewrites `ORIGIN` in `.env` and restarts the service); `--service systemd|systemd-user|launchd|none`, `--name`, `--port`, `--host`, `--skip-install`, `--skip-build` are available. A hand-written unit still works if you prefer (put `BODY_SIZE_LIMIT=100M` in `Environment=` or use `ExecStart=/usr/bin/node --env-file-if-exists=.env build`), e.g. the earlier hard-locked variant with `StateDirectory=`/`ProtectHome=` — adjust paths if you move `DATA_DIR`/`BACKUP_DIR` outside the checkout.

`/etc/systemd/system/annoy.service`:
```ini
[Unit]
Description=Annoy Me (private PWA)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=annoy
Group=annoy
WorkingDirectory=/opt/annoy
Environment=NODE_ENV=production
Environment=BODY_SIZE_LIMIT=100M
EnvironmentFile=/opt/annoy/.env
ExecStart=/usr/bin/node build
Restart=always
RestartSec=3
StateDirectory=annoy
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/var/lib/annoy /var/backups/annoy

[Install]
WantedBy=multi-user.target
```
`systemctl enable --now annoy`, logs via `journalctl -u annoy -f`.

### 4.3 Container (alternative)

```dockerfile
FROM node:26-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:26-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATA_DIR=/var/lib/annoy
COPY --from=build /app/build ./build
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/scripts ./scripts
USER node
VOLUME /var/lib/annoy
EXPOSE 3000
CMD ["node", "build"]
```
`docker-compose.yml`: one service, `env_file: .env`, volume `annoy-data:/var/lib/annoy`, `restart: unless-stopped`, publish `127.0.0.1:3000:3000` only.

### 4.4 Reaching the internet: Cloudflare

**Option A — Cloudflare Tunnel (recommended).** `cloudflared tunnel create annoy-me` → route `annoy.example.com` → `http://127.0.0.1:3000` → run as a service; ready-to-edit sample in [`deploy/cloudflared-config.yml.example`](../deploy/cloudflared-config.yml.example). No inbound ports, no origin certificate to manage, Cloudflare terminates TLS. `ORIGIN=https://annoy.example.com` (the tunnel hostname must match `ORIGIN` exactly — `./install.sh --origin https://…` sets it and restarts the app). Quick throwaway test: `cloudflared tunnel --url http://127.0.0.1:3000` (random hostname; update `ORIGIN` with the installer afterwards).

**Option B — VPS + reverse proxy.** Caddy or Nginx on the VPS terminates Cloudflare→origin TLS (Cloudflare Origin Certificate + Authenticated Origin Pulls, or Let's Encrypt) and proxies to `127.0.0.1:3000`. Cloudflare SSL/TLS mode **Full (strict)**.

**Cloudflare settings (both options):**
- DNS: `annoy.example.com` proxied (orange cloud) or tunnel CNAME.
- SSL/TLS: Full (strict); Always Use HTTPS on; HSTS on (`max-age=15552000; includeSubDomains`); minimum TLS 1.2.
- Caching: default (Cloudflare does not cache HTML/JSON); add a Cache Rule **Bypass cache** for `/api/*` (and `/service-worker.js` so updates are picked up promptly). Do **not** enable "Cache Everything".
- No WebSockets/Argo needed. The 524/read-timeout concern from the chat does not apply: every request is short.
- Optional: a rate-limiting rule on `/api/v1/auth/redeem` as a second layer; avoid Bot Fight Mode challenges on `/api/*` (the app's own rate limits apply).
- **App rate limits are in-process** (single Node process, fixed windows in memory): signed-in actions use the user id, while anonymous endpoints (`/auth/redeem`, `/auth/invite`, `/auth/state`, `/auth/first-account`) key by client IP. Through the local loopback Cloudflare Tunnel the real `CF-Connecting-IP` is used; behind a **remote** reverse proxy every client shares the proxy's IP bucket for those anonymous endpoints (fine for a two-person install; add a Cloudflare rate-limit rule if the endpoint is public). Limits reset on restart.
- `ntfy` (future) uses its own record `push.example.com`, not proxied by the app's rules.

---

## 5. First production run

### 5.1 One-command installer (recommended)

```bash
# on the server, as the app user (or with sudo for a system-wide unit)
git clone https://github.com/lele394/annoy-me.git /opt/annoy && cd /opt/annoy
./install.sh --origin https://annoy.example.com
```

The installer (`install.sh` → `scripts/install.mjs`, helpers in `scripts/install-lib.mjs`) is safe to re-run:
1. **Node check + nvm fallback** — `install.sh` verifies `node` exists and is >= 26. If `node` is missing or older and **nvm** is available (already loaded, `NVM_DIR`, `~/.nvm`, XDG config, `/usr/local/share/nvm`, Homebrew nvm), it runs `nvm install --lts`, switches to the new version (`nvm use --lts`) and makes it the default for future shells (`nvm alias default 'lts/*'`). Under `sudo` it prefers the invoking user's nvm (installing as that user if they have no Node >= 26 yet) so the systemd unit runs a Node the service user can execute; if `node` on root's `PATH` is already >= 26 and not under root's home it is used as-is. If nvm's latest LTS is still below 26 it stops with `nvm install 26 && nvm alias default 26` instructions; without nvm it prints install hints and changes nothing. The Node script re-checks the version.
2. **Dependencies** — `npm ci --include=dev` unless `node_modules` is already up to date with `package-lock.json` (`--skip-install` skips).
3. **`.env`** — on a fresh checkout it copies `.env.example`, fills in fresh VAPID keys, `ORIGIN` (from `--origin`, asked interactively when run in a terminal, else `http://localhost:3000` with a warning), `PORT` (default 3000), `HOST` (default 127.0.0.1) and uncomments `BODY_SIZE_LIMIT=100M`, then writes the file with mode 0600. An existing `.env` is never overwritten: only the keys passed as flags are updated, missing VAPID keys / `BODY_SIZE_LIMIT` are added.
4. **Database** — creates `DATA_DIR/app.db` (migrations + the two empty accounts + sharing rows). Existing data is kept.
5. **Build** — `npm run build` → `build/` (`--skip-build` skips). On a `sudo` run the runtime files (`.env`, `node_modules/`, `build/`, `.svelte-kit/`, `data/`, `backups/`) are then handed to the invoking user (the service user) with `chown -Rh`, so the non-root service can read `.env`/`build/` and write the database.
6. **Service** — registers and starts systemd (system unit with sudo, per-user unit without) or launchd (§4.2), waits until `systemctl is-active` / `launchctl print` succeeds, then polls `http://127.0.0.1:<port>/api/v1/health` (default `127.0.0.1:3000`) for up to 10 s. On 200 it prints `Health check: … answered 200 — the app is up`; otherwise it prints the last journal lines and fails with the log command. The summary lists the exact `systemctl status` / `systemctl --user status` / `journalctl` / restart commands, and a **Note** explains per-user vs system service and linger.
7. **Cloudflare Tunnel** — point your tunnel at `http://127.0.0.1:3000` ([`deploy/cloudflared-config.yml.example`](../deploy/cloudflared-config.yml.example)), then:

```text
1. Open https://annoy.example.com on the first phone → "You're first. This is your account." → pick name + device → Create account & get invite link
2. Home shows "Invite your person" with a 24-hour invite link → Copy / Share it privately
3. Other phone: open the link in Safari → enter name + device → Join → Add to Home Screen → open the icon → notifications → Send test
(admin recovery / alternative bootstrap: npm run invite -- --role owner|partner [--kind person|device])
```

When the tunnel hostname changes: `./install.sh --origin https://new-host` (updates `ORIGIN` and restarts the service). Updating the app: `git pull && ./install.sh` (keeps `.env`, `data/`, `backups/`).

### 5.2 Manual steps (what the installer automates)

```bash
# on the server, as the app user
cd /opt/annoy
npm ci && npm run build
# Set ORIGIN=https://annoy.example.com (+ DATA_DIR, BACKUP_DIR, VAPID_SUBJECT …) in .env BEFORE setup/start:
npm run setup                     # creates .env if absent (adds VAPID keys), data dir, DB, two empty accounts; prints no secrets
sudo systemctl start annoy
# 1. Open https://annoy.example.com on the Android phone → "You're first. This is your account." → pick name + device → Create account & get invite link
#    Home shows "Invite your person" with a 24-hour invite link → Copy / Share it privately
# 2. Other phone: open the link in Safari → enter name + device → Join → Add to Home Screen → open the icon → notifications → Send test
# (admin recovery / alternative bootstrap: npm run invite -- --role owner|partner [--kind person|device])
```
`ORIGIN` must be the exact public HTTPS origin (invite URLs, CSRF checks and cookies depend on it). `NODE_ENV` defaults to production for `node build`, so HSTS and `__Host-session` are on without extra env. Make sure `BODY_SIZE_LIMIT=100M` is set (in `.env` for `node --env-file-if-exists=.env build` / the generated units, or in the process environment for containers) or picture and video uploads fail with 413.
The CLI `invite` script generates links for the origin in `.env`; run it on the server (or pass `ORIGIN=… npm run invite -- --role partner` from anywhere that has the DB). It prints a **person** invite while the target account has never joined and a **device** link afterwards (`--kind person|device` overrides; `--kind person` on a joined account is refused). In-app, each person joins once; after that, each of you creates device links only for your **own** account in Settings (device links add a device and never change a name or settings). To recover a lost phone when no other device is signed in, run `npm run invite -- --role partner --kind device` (or omit `--kind` — it defaults to device once joined) on the server and open the link on the new phone. Links are single-use and valid for 24 h by default (`--hours`, max 168); only one unused person invite exists per account. Sessions never expire — sign out a lost device from Settings → Devices (or `DELETE /api/v1/devices/{id}`).

**Launch smoke test:** both phones get a test notification → each person sends a Quiet note (no push, shows in both Home threads) and a Notify (push arrives on the other's closed PWA) → each replies from Home (push arrives on the other's installed app) → picture with the location toggle on (EXIF GPS or device fallback) shows "Saved location" in the detail sheet and a pin on History → Map; a picture with the toggle off has no location → both people's Home shows the other's status card ("how they're doing") + "Open the live map" → with each sharing location on, the Live map shows both latest-spot markers (You sky, the other person coral; no tracks) → tap **Request update!** on one phone: the other phone gets "Location request / *{name} has requested a location update*" and its spot refreshes (immediately if its app is open; on opening from the notification if closed) → pause sharing on one phone → the other's status card shows "Sharing is paused" within 30 s and their Live map drops that marker → "Share now" refreshes the spot → History → Map shows only the newest `historyMapLimit` located photos (default 30; change it in Settings → History) → both have the same Settings cards and the same Delete control on every message.

**Upgrading an existing install:** restart the server so the new build and migrations are applied (`0002_photo_location.sql` adds `messages.photo_*` + index; `0003_pair_lock.sql` adds `users.claimed_at` (backfilled from existing devices/sessions), `invites.kind` (existing invites default to `person`) and sets `sessions.expires_at = 0` for never-expiring logins; `0004_symmetric_sharing.sql` adds the partner's own `sharing_settings` row so both people share location/battery with each other; `0005_history_map_limit.sql` adds `users.history_map_limit` (default 30 — the History map shows only the newest N located pictures, configurable in Settings → History). The vector-map round adds no migration: run `npm install` (pulls `maplibre-gl`, drops `leaflet`; the npm scripts no longer include Leaflet), rebuild, and restart; existing browsers pick up the new bundle on their next load (the new service worker precaches the MapLibre chunk + worker). `npm run map:style` is only needed if you want to regenerate the reskinned style from upstream OpenFreeMap. Existing notes beyond `MESSAGE_RETENTION_COUNT` (default 200) are pruned by the first maintenance tick after the upgrade; pictures/drawings are untouched. No client data reset is needed — existing sessions and push subscriptions keep working, and once a user has a device their account is already marked as joined (so no new person invites can be created for them). Do not keep an old build running against a migrated database: older code deleted sessions whose `expires_at` was in the past, which would now wipe the never-expiring sessions (`expires_at = 0`). Clients pick up the new bundle on their next load (the service worker activates the new `annoy-shell-<buildId>` cache). After the upgrade, both people's Home screens show the other person's status card + live-map preview and both devices start reporting presence/battery (and sampling location when their sharing is on).

**Upgrading to the Trips build (2026-12-27, migration `0006_trips.sql`):** `git pull && ./install.sh` (or `sudo ./install.sh --origin https://…` when you installed the system unit). Adds the `trips` and `trip_images` tables (additive, existing data untouched), `/api/v1/trips*` endpoints and the History → Trips tab. The installer also hands runtime files to the service user on `sudo` runs (fix for `status=1/FAILURE` caused by root-owned `.env`/`data/`/`build/`), and `POST /media` is now limited to 120 uploads/hour (was 20) so a batch of trip photos fits.

**Upgrading to the trip-video build (2026-12-27, no migration):** `git pull && ./update.sh` (or `sudo ./update.sh`). No schema change. The updater raises an old `BODY_SIZE_LIMIT=13M` (or missing) in `.env` to `100M` before building — required for videos over ~12 MB; `./install.sh` does the same — then stops, rebuilds, hands `.env`/files back to the service user and restarts. Videos are stored as original bytes in `data/uploads/YYYY/MM/<id>-full.mp4|mov|webm` + a WebP poster `<id>-thumb.webp`. `npm run backup` keeps including everything under `data/`. Existing photos/trips are untouched.

**Upgrading to the favorites + trips-in-timeline build (2026-12-27, migration `0008_favorites_timeline_trips.sql`):** `git pull && ./update.sh` (or `sudo ./update.sh`; `./install.sh` works too). Additive migration: `messages.favorited_at`, `trip_images.favorited_at`, `users.include_trip_media` (existing rows keep `NULL` / `0` — nothing is hearted and trip media is not merged into the timeline until each person flips Settings → History → "Include trips in the timeline"). No new env keys.

**Upgrading to the trip-metadata build (2026-12-27, migration `0007_trip_metadata.sql`):** `git pull && ./update.sh` (or `sudo ./update.sh`). Adds `trip_images.taken_at` (legacy trip photos get their old upload date so they keep their day), clears any trip photo location that was saved from the uploader's device (the old fallback) so only the photo's own GPS tags remain, and adds `users.trip_photo_order` (default `oldest`). Trip photos added from now on keep their own EXIF date + GPS only. No new env keys; existing data is kept.

**Upgrading to the version-info build (2026-12-27, no migration):** `git pull && ./update.sh` (or `sudo ./update.sh`; `./install.sh` works too) — not just `systemctl restart annoy-me`, which runs the existing `build/` and does **not** rebuild. After a real rebuild, open apps notice the new server build through `/api/v1/health` within a minute ("A new version is ready" banner / Settings → Version → "Reload to update"), and a reopened PWA loads the new bundle. Settings → **Version** compares "This app · on this device" with "Server · running build" (version + short commit + subject) and warns "The server checkout is ahead of its running build" when the repo was pulled without rebuilding. Every commit now bumps `package.json`'s patch version through `.githooks/pre-commit` (`npm install` / `npm run hooks:install` enables it; `SKIP_VERSION_BUMP=1` or `git commit --no-verify` skips one commit). The short commit hash is added at build time, so run `./install.sh` (or `npm run build`) after pulling to see the new commit in the UI.

**Upgrading to the update-prompt + invite-popup build (2026-12-26, no migration):** code-only change — run `npm run build` and restart (no `npm install`, no schema migration). `Me.partner` gains `invite: { id, expiresAt } | null` (additive field) and `first-account` / `POST /invites` responses already carry `id`. Open apps will show the "A new version is ready" banner once the new worker takes over; clients pick up the rest on reload. Existing installs with both accounts claimed never see the invite popup.

**Upgrading from the pre-onboarding build (2026-12-26, no migration):** code-only change — no `npm install` and no schema migration. Existing installs already have both accounts claimed, so `/auth/state` reports `firstAccountAvailable: false` and `/join` keeps showing the invite-link form; nothing about existing sessions, devices or invites changes. The new owner-only **Start over** block appears in Settings → Data & backups; `npm run reset -- --yes` is the CLI equivalent. `BACKUP_DIR` is read by the server config now (default `./backups`).

---

## 6. Data directory, backups & restore

```text
/var/lib/annoy/
├─ app.db            # SQLite (WAL)
├─ app.db-wal / -shm # transient
├─ uploads/
│  └─ 2026/12/
│     ├─ med_<id>-full.jpg       # stored JPEG master, EXIF kept (legacy rows: -full.webp; videos: -full.mp4|mov|webm)
│     ├─ med_<id>-thumb.webp     # metadata-free 480 px WebP thumbnail / video poster
└─ cache/
   └─ media/                     # hot WebP derivatives (≤ 1200 px), e.g. 2026/12/med_<id>-w1200.webp; rebuildable, swept hourly
```

Stored JPEG masters keep their EXIF (GPS, capture dates, camera info) and the cached/full-size WebP derivatives keep it too; thumbnails do not. `DATA_DIR/cache/media` is not backed up by `npm run backup` (it is rebuilt on demand); the in-app install reset moves the whole `DATA_DIR` (including the cache) into the reset backup set.

**Backup:** `npm run backup` (or `node scripts/backup.mjs`) writes a self-contained set `${BACKUP_DIR}/backup-YYYYMMDD-HHmmss/`:

```text
backup-20261226-033000/
├─ app.db            # consistent online copy via node:sqlite backup() — safe while the server runs
├─ uploads/…         # copy of DATA_DIR/uploads
└─ manifest.json     # createdAt, pages copied, row counts (users, devices, messages, media, location_samples, heart_rate_samples), mediaFiles, appVersion
```

The script is not a daemon: schedule it with a systemd timer or cron (e.g. 03:30 daily) and keep `BACKUP_DIR` outside `DATA_DIR`. It prunes to the newest **14** backup sets automatically. Copy backups off the machine (rsync/scp to another device) — a backup on the same disk is not a backup.

```cron
# crontab -u annoy -e  (03:30 daily; adjust the checkout path)
30 3 * * * cd /home/annoy/annoy-me && /usr/bin/node scripts/backup.mjs >> /var/log/annoy-backup.log 2>&1
```

```ini
# or a systemd timer: /etc/systemd/system/annoy-backup.timer
[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true
[Install]
WantedBy=timers.target
# annoy-backup.service: Type=oneshot, WorkingDirectory=<checkout>, ExecStart=/usr/bin/node scripts/backup.mjs
```

**Reset install (backup first, then start fresh):** two equivalent ways —

- **In the app (owner / user one):** Settings → Data & backups → **Reset install…** → type `RESET` → **Reset install**. Safe while the server runs: the route checkpoints + closes its DB handle, moves the whole `DATA_DIR` into `${BACKUP_DIR}/reset-<stamp>/data/` (`app.db`, uploads and anything else in it), writes `manifest.json` (old row counts + media files), creates a fresh DB (migrations + two unclaimed placeholder accounts + default sharing) and rolls the move back if that fails. The response clears the cookie and the browser stops telemetry, wipes its local cache and lands on `/join` → "You're first. This is your account.". Other devices get `401` on their next call and are sent to `/join` too.
- **On the server (CLI):** stop the app server first (Windows locks open files; on other systems a running server would keep writing to the moved DB), then `npm run reset -- --yes`. Without `--yes` it prints the plan and asks you to type `reset` (in a non-TTY it refuses). It moves `DATA_DIR` into `${BACKUP_DIR}/reset-<stamp>/data/` (same-volume rename, copy + delete across volumes), writes `manifest.json`, recreates `DATA_DIR` with a fresh DB + two unclaimed accounts and prints the backup path. Restart the server afterwards.

Both leave `.env` (VAPID keys, ORIGIN, retention settings) untouched; browser push subscriptions remain and re-register on the next sign-in. **Reset sets are never pruned** by `npm run backup` (they are your pre-wipe snapshots). To undo a reset, stop the server, move `reset-…/data` back to `DATA_DIR`, restart (the old sessions become valid again).

**Restore drill (do it in M7 and after any schema change):**
1. Stop the service. 2. Move the current `${DATA_DIR}/app.db*` and `uploads/` aside. 3. Copy `backup-…/app.db` to `${DATA_DIR}/app.db` and `backup-…/uploads/` to `${DATA_DIR}/uploads`. 4. Start the service. 5. Verify `GET /api/v1/health`, sign in from a known device, open a picture message, and compare row counts with `manifest.json`. 6. Record the drill date.

**Export (not built yet — deferred):** there is no `npm run export` command for now. To take your data out, copy or zip the data directory (`DATA_DIR`: `app.db` + `uploads/`) with the server stopped, or use a `npm run backup` set (`app.db`, `uploads/`, `manifest.json`). A dedicated export command is a later task.

**Retention reminder:** backups can contain location samples that were deleted later; with 14 sets kept, a deleted sample can survive in older backups for a while. Settings → Data tells the owner this.

---

## 7. Monitoring & logs

- `GET /api/v1/health` → `200 {status:"ok",time,version,commit,buildId}` (public on purpose: the open app polls it every 60 s to detect a new deployment); point an uptime checker (or Cloudflare health check) at it. It does not expose DB state; the build/commit fields are a minor, accepted fingerprint — use logs/disk checks for deeper monitoring.
- Logs: single-line JSON from the built-in logger to stdout → journald/Docker logs. Fields: `t`, `level`, `msg` (`api`, `maintenance`, `push_job_failed`, `unhandled_api_error`, …), plus method, path (no query string), status, ms, role, sanitised error code. **Never** tokens, cookies, message text, coordinates, invite codes or push endpoints — call sites only pass explicit safe fields.
- Disk: watch `${DATA_DIR}` (pictures dominate), `${BACKUP_DIR}` and journald size. Settings → Data explains retention/backups.
- Push health: Settings → Devices & notifications shows "Notifications on" / "No push here" / "Push failing: <last_error>"; worker failures log `push_job_failed` with job id, message seq, code and attempt.
- No metrics stack, no Sentry, no external logging service (privacy + simplicity).

---

## 8. Updates & migrations

**Shortcut — `./update.sh` (recommended):** after `git pull`, run `./update.sh` (or `sudo ./update.sh` when the app runs as a system-wide service or LaunchDaemon). It finds the installed service (`/etc/systemd/system/<name>.service`, `~/.config/systemd/user/<name>.service`, or the launchd plist; `--service auto|systemd|systemd-user|launchd|none` and `--name` override), **stops it**, runs `npm ci` when `package-lock.json` changed since the last install (`--skip-install` skips), **rebuilds** (`npm run build`), hands runtime files back to the service user on sudo runs, **starts the service again** and waits for `http://<HOST>:<PORT>/api/v1/health`, printing the version + commit the running server reports (and warning if that commit differs from the checkout). The nvm-aware Node check is shared with the installer (`scripts/ensure-node.sh`). Wrong privileges fail with the exact command to use ("run: sudo ./update.sh" for a system service; running as the owner without sudo for a per-user unit). If the build fails the service is left stopped with a hint how to start it; if the health check fails the journal tail is printed. `npm run update:app -- …` and `node scripts/update.mjs …` are equivalent. `./install.sh` also still works for updates (it re-runs `npm ci`, keeps `.env`, `data/` and `backups/`, re-registers the service). Take `npm run backup` first when the update includes migrations. The explicit steps below do the same by hand.

**Upgrading to the Spicy build (v0.2.0, 2026-12-27, migrations `0012_spicy.sql` + `0013_spicy_lock_timeout.sql`):** `git pull && ./update.sh` (or `sudo ./update.sh`; `./install.sh` works too). Additive migration: creates `spicy_key` (public KDF parameters + the wrapped Spicy content key), `spicy_items` (encrypted picture metadata) and `spicy_notes` (encrypted shared notes). No existing data changes and no new environment variables. Spicy ciphertext files will live in `DATA_DIR/spicy/` (opaque `.bin`, never plaintext) and `npm run backup` now copies that folder + reports `spicyFiles` and the Spicy table counts in the manifest; install reset moves the whole data directory as before. Remember: **the master password is never stored on the server** — if both people lose it, the Spicy content cannot be decrypted (either person can erase it from Settings → Spicy → Reset Spicy). Spicy needs the app to be opened over **HTTPS** (Web Crypto is unavailable on plain-http LAN origins); `./update.sh` itself is unchanged. See [ADR-0010](./adr/0010-spicy-e2ee.md).

**Upgrading to the Spicy keypad + auto-lock follow-up (2026-12-27, migration `0013_spicy_lock_timeout.sql`):** `git pull && ./update.sh` (or `sudo ./update.sh`; `./install.sh` works too). Additive migration: adds `users.spicy_lock_minutes INTEGER NOT NULL DEFAULT 3 CHECK (spicy_lock_minutes BETWEEN 0 AND 60)` — the per-user away grace period for Spicy (Settings → Spicy → "Auto-lock after leaving (minutes)"; 0 = lock immediately; closing/reloading the app or Lock always locks at once). No new environment variables; existing users get 3 minutes. The lock screen is now a minimal round-button keypad (auto-submit on the 6th digit), and the master-password fields no longer use `type="password"` (no password-manager save prompts; Spicy still needs HTTPS for Web Crypto).

**Upgrading to the Spicy likes build (v0.2.2, 2026-12-27, migration `0014_spicy_likes.sql`):** `git pull && ./update.sh` (or `sudo ./update.sh`; `./install.sh` works too). Additive migration: adds `owner_favorited_at` + `partner_favorited_at` to `spicy_items` so either person can flame/unflame Spicy pictures for themselves and the Spicy Timeline gets the **Liked by you** / **Liked by {name}** filters (both pressed = liked by both, server-filtered `likedBy=me|other|both`). Existing photos start with no likes (nothing to backfill), likes are metadata only and never touch the ciphertext, and there are no new environment variables.

**Upgrading to the fill / distance / countdown build (2026-12-27, migration `0011_countdown.sql`):** `git pull && ./update.sh` (or `sudo ./update.sh`; `./install.sh` works too). Additive migration: creates the single-row `countdown` table (the pair's shared "until we see each other again" countdown: `label`, `target_at`, `set_by`, `created_at`, `updated_at`). No existing data changes; no new environment variables. After the restart, run `npm run backup` first if you like (always wise before a migration). The drawing fill tool / advanced colour picker and the metric distance on Home + the Live map are client-side only (no schema change). New API: `GET/PUT/DELETE /api/v1/countdown`.

**Upgrading to the per-person likes build (2026-12-27, migration `0010_per_person_likes.sql`):** `git pull && ./update.sh` (or `sudo ./update.sh`; `./install.sh` works too). Additive migration: adds `owner_favorited_at` and `partner_favorited_at` to `messages` and `trip_images`, and backfills both from the legacy shared `favorited_at` wherever it was set — every existing heart now counts as **liked by both people**, so nothing disappears from the new "Liked by you" / "Liked by {name}" / both-liked filters. The old `favorited_at` columns stay untouched and are no longer read or written. No new env keys, no dependency changes. Take `npm run backup` first as usual; the migration is forward-only.

**Upgrading to the timeline/media/colour build (2026-12-27, migration `0009_media_timeline_colors.sql`):** `git pull && ./update.sh` (or `sudo ./update.sh`; `./install.sh` works too). Additive migration: `media_cache` table + `media_sha256` index, `users.timeline_window` (default 50), `users.timeline_step` (default 25), `users.accent_color` (NULL → role default), and `users.include_trip_media` backfilled to 1 (trip media now shows in the timeline by default; anyone can switch it off again in Settings → History). No new required env keys — the optional `MEDIA_DERIVATIVE_MAX_EDGE` / `MEDIA_CACHE_HITS_PER_DAY` / `MEDIA_CACHE_TTL_DAYS` default to 1200 / 2 / 5. Existing pictures (legacy WebP masters) keep working and also get on-the-fly WebP derivatives; new uploads are stored as JPEG (`-full.jpg`). The cache directory is created on first use; it is included in install-reset backups (whole data dir) and can be deleted at any time (it rebuilds). `npm run backup` still backs up the DB + `uploads/`.


```bash
cd /opt/annoy
git fetch --tags && git checkout v1.x.y
npm ci
npm run backup                 # always before an update that has migrations
npm run build
sudo systemctl restart annoy
curl -fsS https://annoy.example.com/api/v1/health
```
- Migrations are forward-only SQL files applied at boot in a transaction; never edit an applied file; test migrations against a copy of the production DB in M7.
- **Rollback:** stop → check out the previous tag → `npm ci && npm run build` → if the new release had migrations, restore the pre-update backup first (old code may not understand new schema) → start → health check. PWA clients pick up new assets on next load (`controllerchange` prompt / auto-reload).
- VAPID rotation: see [08 §10](./08-security-privacy.md#10-incident-runbook-quick-reference).

---

## 9. Optional: self-hosted ntfy (future)

Only when the ntfy add-on is implemented (not v1). Sketch:

```yaml
# docker-compose addition on push.example.com
ntfy:
  image: binwiederhier/ntfy
  command: serve
  environment:
    NTFY_BASE_URL: https://push.example.com
    NTFY_LISTEN_HTTP: 127.0.0.1:2586
    NTFY_BEHIND_PROXY: "true"
    NTFY_AUTH_DEFAULT_ACCESS: deny-all
    NTFY_CACHE_DURATION: 12h
    NTFY_CACHE_FILE: /var/lib/ntfy/cache.db
    NTFY_AUTH_FILE: /var/lib/ntfy/user.db
  volumes: [ "ntfy-data:/var/lib/ntfy" ]
  ports: [ "127.0.0.1:2586:2586" ]
```
Then: reverse proxy/Tunnel for `push.example.com`, create user + access token (`ntfy user add`, `ntfy token add`), set `NTFY_*` env on the app server, install the ntfy Android app on his phone, subscribe to the random topic with instant delivery. Measure battery over a normal day (the chat's 0–1 %/17 h figure is the ntfy author's own measurement, not a guarantee).

---

## 10. Runbook: common problems

| Symptom | Likely cause | Fix |
|---|---|---|
| `node`/`npm` not recognized (dev) | Node dir not on PATH | `$env:Path = "C:\Program Files\nodejs;$env:Path"` or add it permanently |
| App starts then exits: config error | Missing `ORIGIN`/VAPID keys | Fill `.env` per `.env.example`; the log names the variable |
| `POST /media` → 413 | adapter-node body limit (`request_too_large`) or the file is over its own limit (`payload_too_large`) | Set `BODY_SIZE_LIMIT=100M` in `.env` (`./update.sh` raises the old 13M default automatically) and restart. The PWA reads the live limit from `/me` (`config.bodySizeLimitBytes`) and warns before uploading with a "This media is too big" dialog (`Increase compression` / `Ignore and upload anyway` / `Cancel`); the server limits are image ≤ 12 MB, video ≤ 90 MB, poster ≤ 4 MB; Cloudflare also caps any request at 100 MB |
| Video upload says "Couldn't read that video" | The browser cannot decode that codec (e.g. HEVC `.mov` on Chrome/Firefox, or a corrupt file) | Use Safari/iOS for HEVC, or export/share the clip as H.264 MP4 (or WebM) — the server accepts MP4, MOV and WebM but does not transcode |
| "Request rejected as cross-origin" (403) | `Origin` ≠ `ORIGIN`: wrong host/port (www vs apex, http vs https, `localhost` vs `192.168.x.x`, `0.0.0.0`, or a proxy host). Production only accepts the exact `ORIGIN`. | Set `ORIGIN` to the exact public URL and restart. In **dev** any origin with the same host as the request works — use the LAN links `npm run invite` prints, and don't set `ORIGIN` to `0.0.0.0`. The `csrf_rejected` log line shows `originHost` and `requestHost`. |
| "Notifications need HTTPS" notice | Page opened over plain `http://<lan-ip>` (not a secure context) | Expected — push/geolocation/SW need HTTPS. Use a Cloudflare Tunnel or the deployed https site. |
| 524 from Cloudflare | A request is somehow long (shouldn't happen) or origin is down | Check the server is running/reachable from `cloudflared`/proxy; all app requests are short by design |
| No push on Android | Notifications not granted / subscription missing / Chrome restricted | Home notice or Settings → Notifications: turn on push, Send test; Chrome site settings → Notifications → Allow; battery unrestricted for Chrome/app |
| No push on iPhone | Not installed to Home Screen, iOS < 16.4, permission not granted from a tap | Install via Safari Share → Add to Home Screen, reopen from icon, enable notifications from a tap (Home notice or Settings → Notifications), check iOS Settings → Notifications |
| Owner sends from Home but she gets no push | Partner has no push subscription (plain Safari tab / not installed / notifications not enabled), or the message is a Quiet note | Check Home shows "Notifications are on" (no notice) on her installed app; Settings → Notifications → Send test; silent notes never push |
| Picture saved with no location | Toggle was off, or the photo had no EXIF GPS and the browser had no geolocation (plain-http LAN, permission denied, timeout) | Expected — the hint under the switch and the toast "Couldn't get your location — sending the picture without it." say so. Use HTTPS for device geolocation, or a photo that carries GPS tags |
| History map is empty but the timeline has pictures | Pictures were sent without a location | Expected — the map footer says "0 of N pictures have a location"; toggle "Save location with this picture" on when sending |
| Old `/inbox` or `/sent` bookmark | Inbox/Sent were merged into Home | They redirect to `/?m=<seq>` / `/`; update the bookmark (notification links already use `/?m=<seq>`) |
| Reset install fails: "Could not move the data directory into the backup (is another process using it?)" | `npm run reset` while the app server still holds the data directory (Windows locks open files) | Nothing was changed: stop the server and run `npm run reset -- --yes` again — or use Settings → Data & backups → **Reset install…** inside the running app (it closes its own DB handle safely) |
| "A new version is ready" banner on an open app | A new build's service worker took over this page (the page was still running the previous build) | Tap **Reload** — or dismiss and reload later. If the banner never appears after a deploy on an app left open for hours, bring it to the foreground (the layout checks `registration.update()` on return, max once per 30 min) or reload once |
| Home popped "Your invite link expired" / "Your invite link was replaced" | The 24-hour person link ran out, or a newer invite link for the same account was created (another device, the CLI, or after a reload), which deletes the older unused link | Expected — only the newest link works. Tap **Create a new 24-hour link** in the popup and send the new URL. If user two already joined, the popup never shows (the card is gone) |
| `/join` no longer offers "You're first" / someone else took the first account | An account already exists (both claimed, or one joined first via a CLI link) | That is the pair lock: open your invite link, or on the server run `npm run invite -- --role owner|partner` (a person invite only while both are unclaimed; a device link once joined). To start completely over, **Reset install** |
| An old invite link says "This invite won't work" after a reset | The reset created a new database — old invite codes are gone (kept only inside the backup) | Open `/join` and create the first account → new 24-hour link; or `npm run invite` on the server |
| Want to wipe test data but keep the install | — | Use a throwaway `DATA_DIR` (and `BACKUP_DIR`) for tests, or delete single messages in the app; **Reset install** is the supported full wipe and always writes a backup first |
| `./install.sh` exits: "Node.js 26+ is required, but 'node' was not found on PATH" / "v22.x is first on PATH" | The shell running the installer cannot find Node 26+, and nvm was not found either (or nvm's latest LTS is still below 26 — the output says so) | With nvm installed (`NVM_DIR`, `~/.nvm`, `/usr/local/share/nvm`, Homebrew) `./install.sh` installs the latest LTS via nvm and sets it as the nvm default automatically; under `sudo` it uses the invoking user's nvm. Otherwise install nvm + `nvm install --lts`, or Node 26 (`deb.nodesource.com/setup_26.x`, `brew install node@26`), then run `./install.sh` again — nothing was changed |
| `sudo ./install.sh` stops with "Node at … lives in root's home, which the service user … cannot run" | Root's `node` came from a root-only nvm (`/root/.nvm`), and the systemd unit runs as the checkout owner | Install Node 26 for that user (nvm) or system-wide, or run `./install.sh` without `sudo` for a per-user service |
| Installer error "Installing a system service needs root" / "systemd (systemctl) was not found" | `--service systemd` needs root + systemd; containers/WSL often have no systemd | Run without sudo (per-user service), or `sudo ./install.sh …`, or `--no-service` and start with `npm start` |
| Service is `activating (auto-restart) … status=1/FAILURE` right after `sudo ./install.sh` (often `EACCES: permission denied` on `.env`, `data/app.db` or `build/` in `journalctl -u annoy-me`) | Older installers ran `npm ci`/build/DB setup as root while the service runs as the checkout owner → root-owned `data/`, `.env` (0600) or `build/` | `git pull && sudo ./install.sh --origin https://…` (the installer now hands those files to the service user before starting the unit), or manually: `sudo chown -R $USER: build node_modules data .env && sudo systemctl restart annoy-me` |
| Service registered but not active ("did not become active") |
| `systemctl status annoy-me` says "Unit annoy-me.service could not be found", or the tunnel returns 502 after you log out | `./install.sh` ran without `sudo`, so it installed a **per-user** service (`~/.config/systemd/user/annoy-me.service`) — per-user units do not show in the system-wide `systemctl` list — and without lingering a per-user service stops when the SSH session ends | `systemctl --user status annoy-me` · `journalctl --user -u annoy-me -n 50 --no-pager`; enable linger once with `sudo loginctl enable-linger $USER`, or install a system-wide unit with `sudo ./install.sh --origin https://…` → `/etc/systemd/system/annoy-me.service`, visible in `systemctl status annoy-me` |
| Service is active and `curl http://127.0.0.1:3000/api/v1/health` answers, but the tunnel shows 502 | Tunnel target wrong: `localhost:3000` can resolve to IPv6 `::1` while the app listens on IPv4 `127.0.0.1`; or a different port; or `cloudflared` runs in another network namespace/container | Use `service: http://127.0.0.1:3000` in the tunnel ingress (see [`deploy/cloudflared-config.yml.example`](../deploy/cloudflared-config.yml.example)), check `ss -ltnp | grep 3000` and `cloudflared` logs, restart `cloudflared` |
| Installer exits after "Consistent build" / before "Service registered" | It stopped at the failing step; the error line above names the command (`npm ci … failed`, build error, …) | Re-run `./install.sh --origin https://…` and read the last `Error:` line; nothing is left half-registered (re-running is safe) |
| Restarted the service after `git pull`, but the app (and Settings → Version) still shows the old build | A service restart runs the existing `build/`; it does not rebuild | Run `git pull && ./update.sh` (or `sudo ./update.sh` for a system-wide service) — it stops the service, runs `npm ci` if the lockfile changed, rebuilds, starts it again and health-checks it. `npm run build` then restart also works. Settings → Version shows "The server checkout is ahead of its running build" (pill "Server needs a rebuild") until the rebuild happens; after it, open apps show "New version on the server" within a minute |
| Phone keeps showing an old version while the server is updated | Installed PWA resumed from the background with the old bundle / service worker | Tap **Reload** on the "A new version is ready" banner (or Settings → Version → **Reload to update**). The open app polls `/api/v1/health` every 60 s, so it notices the new server build on its own; a cold start fetches the new bundle |
| Settings → Version says "Built without git info" / shows no commit | The build ran where `git` was not found (tarball, or git not on `PATH`) | Rebuild on the git checkout (`./install.sh`). On Windows `scripts/build-info.mjs` / the version service fall back to the standard Git for Windows install paths, so a checkout with git installed still gets its commit |
| Changed the tunnel hostname → 403 "Request rejected as cross-origin" | `ORIGIN` still has the old hostname (quick tunnels change every run) | `./install.sh --origin https://new-host` (updates `.env` + restarts) — existing cookies are per-origin, so phones sign in again via a device link |
| Push jobs failing `unauthorized` | VAPID keys/subject wrong or rotated | Fix env, restart, `npm run push:reset`, clients resubscribe on next launch |
| Subscriptions disabled (`gone`) | PWA uninstalled / browser data cleared | Client re-registers automatically on next launch; otherwise open app → Settings → enable notifications |
| Location not updating | Owner's PWA not open/visible, permission denied, GPS timeout, sharing off | UI states explain; check Chrome location permission; keep the app open; tap "Share now" |
| `Referrer-Policy` changed to `same-origin` / `no-referrer` | The origin-only referrer privacy property from DR-09 is lost (earlier OSM raster tiles also returned 403 without a Referer; the OpenFreeMap vector map itself does not require one) | Keep `Referrer-Policy: strict-origin-when-cross-origin` in `hooks.server.ts`; don't switch it to `no-referrer`/`same-origin` ([13 DR-09](./13-design-review.md)) |
| Map shows no basemap (pins still visible on a plain background) | CSP or network blocking `tiles.openfreemap.org`, WebGL unavailable/blocked, or the MapLibre worker asset failed | Verify CSP `connect-src https://tiles.openfreemap.org` and `worker-src 'self'`; the browser needs WebGL2; check the console for worker/tile errors and any ad-blocker/DNS block; tiles are third-party (OpenFreeMap) — the rest of the app works without them |
| Map style looks wrong / layered oddly after an upgrade | Stale service worker cache or an old build | Reload twice (the new `annoy-shell-<buildId>` cache activates), confirm `node build` was restarted, and re-run `npm run build` if the map chunk/worker asset is missing |
| Old quiet notes or notifications disappeared | Interaction retention: only the newest `MESSAGE_RETENTION_COUNT` text interactions are kept (default 200; `0` = keep all). Pictures and drawings are never pruned | Expected. Change `MESSAGE_RETENTION_COUNT` in `.env` and restart; the hourly maintenance tick (and every new message) applies the new limit |
| Headings look like the wrong (system) font in prod | CSP blocking `data:` fonts (Vite inlines Fredoka subsets) | Keep `'font-src': ['self', 'data:']` in `vite.config.ts` CSP ([13 DR-12](./13-design-review.md)) |
| "Turn on notifications" spins forever / sign-out hangs | No service worker registered (dev mode) or a browser that never resolves the permission prompt | Use the production build for notifications; buttons time out after 20 s and reset with an error |
| `npm run dev` shows no service worker / no offline page | Expected — SW is registered only in production builds | Test PWA behaviour with `npm run build && npm start` |
| A person's marker isn't on the Live map | Their Location sharing is off (paused), they never shared a spot, or geolocation failed (needs HTTPS/localhost + permission) | Expected; the map says "{name} isn't sharing their location." or "No location from {name} yet." Ask them to turn on Settings → Sharing or press **Request update!** |
| Request update! does nothing on the other phone | Their app is closed or notifications are off; or push isn't configured (`400 push_disabled` → "Notifications are not set up on this server.") | The toast says "Couldn't send — {name} has notifications off." when they have no subscription. When the push arrives the other app samples only if it is open (or when they tap the notification to open it) and their location sharing is on. Requests are rate-limited to 5/min |
| History map shows fewer photos than the timeline | The History map only shows the newest `historyMapLimit` located photos (default 30, per person) | Change Settings → History → "Photos on the map (1–100)" and Save; the footer says "newest X of Y located pictures (change the limit in Settings)" |
| The other person's status card shows "No location yet" / battery "—" even though they are online | They haven't sent a location spot yet (sharing off on their device, permission denied, or plain-http LAN where geolocation is unavailable), or their browser doesn't expose battery | Both people share the same way — check Settings → Sharing on that person's device; on plain-http LAN only messaging/maps/picture-EXIF work, not device geolocation. Battery needs `navigator.getBattery()` (e.g. Android Chrome) |
| After upgrading, the partner's status card or sharing switches look missing on the other phone | The other phone is still running the old bundle | Reload / reopen the app so the new service worker (`annoy-shell-<buildId>`) takes over; both people now have the same status card, live map and Settings cards |
| Status card says "Sharing is paused" for the other person | That person turned their own Location sharing off (or paused it) | Their choice; ask them to turn it on in Settings → Sharing. The owner's own sharing switches no longer control the partner's card |
| Partner removed the Home Screen icon → signed out | iOS clears Home Screen web app storage on removal | She creates a device link from Settings → Add a device on another signed-in device; if none, run `npm run invite -- --role partner` on the server (after she joined it prints a **device** link — person invites are locked). Remove the old device if it is still listed |
| "… has already joined. You can only create links to add devices to your own account." (409) | Trying to invite the partner again after she joined — person invites are one-time, ever | Expected. Create a device link for your own account, or use the server CLI for a recovery device link on her account |
| "You can only create device links for your own account." (403) | Someone tried to mint a device link for the other person's account via the API | Expected. Device links for the other account come only from that person (or the server CLI) |
| Left device stays signed in forever | Sessions never expire by design | Settings → Devices (owner: all devices; partner: Your devices) → remove the device; it is rejected on the very next request. Signing out on the device also works |
| `npm run invite -- --role partner --kind person` exits with "already joined" | Person invites are locked once the person has joined | Use the default (device link) or `--kind device` |
| Old `/map` tab is gone | The live map is now a page | Open it from Home ("Open the map" / "Your live map") or Settings → Sharing → "Open your live map"; the bottom nav is Home · History · Settings (plus **Spicy** since v0.2.0) |
| Forgot owner access / new phone | Owner invite needed on the new device | `npm run invite -- --role owner` on the server, redeem on the new phone, remove old device later |
| Disk filling up | Pictures / backups | Check Settings → Data; prune old backups; location samples don't matter (tiny, auto-purged) |
| Lost phone | | Settings → Devices → Remove device; rotate ntfy token if used |
| Database locked | Another process holding a long write / antivirus on Windows dev | Single process only; `busy_timeout`; in dev stop second `npm run dev` instance; move project out of cloud-synced folders |
| Service worker serves stale app | Old cache | Every build has a new `__BUILD_ID__` → new `annoy-shell-<id>` cache; old caches are deleted on `activate`. Hard-reload once; verify `/service-worker.js` is not cached by Cloudflare (Bypass cache rule) |


---

## Addendum — folded operations/deployment changes v0.2.3–v0.2.21

> Synced from change notes through `6ac8fc0`.

### Data directory, storage & backups

- `DATA_DIR` now also contains **`chat/`** (temporary encrypted Chat relay blobs `<chb_id>.bin`), scanned as its own `chat_bytes` bucket by `services/storage.ts` (Settings → Data & backups shows Uploads / Spicy / Chat / Cache / Database / Other + Recompute; list buckets include Chat since 0019).
- `scripts/backup.mjs` copies `data/chat/` ciphertext blobs alongside `uploads/` and `spicy/` (manifest `chatFiles`; console summary includes `N Chat relay file(s)`). Backups live in `BACKUP_DIR` (outside `DATA_DIR` by default, not part of data-folder storage usage). Chat backup files are ciphertext only; relay rows are consistent with the copied SQLite DB.
- `scripts/backup.mjs` copies the SQLite DB (including the relay tables) and now also copies `data/chat/` ciphertext blobs (`chatFiles` in the backup manifest and console summary; the manifest's table counts follow the script's table list). The hourly `jobs.ts` maintenance tick now also calls `cleanupChatRelay()` (7-day envelope TTL, 24 h orphan blobs).
- Migrations at this release: **19** (`0014_spicy_likes` → `0019_chat_relay`); installer/tests expect 19. Upgrades from v0.2.2 apply 0015–0019 automatically at boot; 0016/0017 rebuild `messages`/`push_jobs` preserving rows/sequence/push jobs. `BODY_SIZE_LIMIT=100M` unchanged (Chat video blobs up to 61 MB, Picture/Spicy videos up to 90/60 MB).

### Config / env

- No new required env vars. Push features (Spicy/Chat) reuse existing `PUSH_ENABLED`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`. Chat relay limits/concurrency use constants (`LIMITS.chatMaxEnvelopeBytes=64KB`, `chatMaxBlobBytes=61MB`, `chatMaxBlobsPerEnvelope=4`, `chatEnvelopeTtlDays=7`, `chatOrphanBlobHours=24`, `chatPresencePingMs=8000`, `chatPresenceTtlMs=20000`).
- `Permissions-Policy` response header now `geolocation=(self), camera=(self), microphone=(self), payment=(), usb=()` (voice recording needs `microphone=(self)`); no env change.
- ORIGIN/Host strictness, installer/update service management and `.env`/`data/`/`backups/` preservation are unchanged; `./update.sh` still required to apply new build/migrations.

### Runbook additions

- **Storage growth:** Settings → Data & backups → Server storage shows `Total` + buckets and **Recompute**; `POST /api/v1/storage/usage/recompute` (30/h/user) refreshes. Delete old media via the app; prune old backup sets; `data/chat` is transient (auto-swept after delivery/TTL).
- **Chat relay not delivering:** Chat only relays while both sides open Chat; envelopes wait until every active device of both people acks or 7 days. Stale/unacked envelopes are cleaned hourly; Chat history is on-device only (backups include ciphertext chat rows/blobs, not local IndexedDB history in readable form).
- **Chat key issues/lock:** Lock Chat is manual (lock button); unlock needs the device 6-digit code or master password; forgetting the device or rotating the E2E vault requires master password to derive a new Chat key. Chat and Spicy keys are separate derived subkeys; Spicy auto-lock (`spicyLockMinutes`) applies only to Spicy.
- **Voice/video uploads:** uploads timeout 180 s in the client; server accepts video ≤90 MB for Picture/trips and ≤61 MB ciphertext for Spicy; `BODY_SIZE_LIMIT=100M` must reach adapter-node (installer/updater set it).
- **Diagnostics:** Chat/Spicy/notifications use existing `/api/v1/health` + `/api/v1/version` and service worker update prompt; no new external services.

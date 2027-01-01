<div align="center">

# Annoy Me

**A tiny, private, self-hosted PWA for two.**

Send a buzz, a doodle, a photo or a flight number. Share a live map, a countdown to the next visit, a game of battleship, and a completely encrypted corner of the internet — all running on one small server you own.

[![CI](https://github.com/lele394/annoy-me/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/lele394/annoy-me/actions/workflows/ci.yml)
[![Version](https://img.shields.io/github/package-json/v/lele394/annoy-me?style=flat-square&color=ff6b5c&label=version)](package.json)
![Node](https://img.shields.io/badge/Node-26%2B-3c873a?style=flat-square&logo=node.js&logoColor=white)
![SvelteKit](https://img.shields.io/badge/SvelteKit-3-ff3e00?style=flat-square&logo=svelte&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?style=flat-square&logo=typescript&logoColor=white)
![PWA](https://img.shields.io/badge/PWA-offline--ready-5a0fc8?style=flat-square)
![Self-hosted](https://img.shields.io/badge/self--hosted-one%20server-6b9bff?style=flat-square)

</div>

<p align="center">
  <img src="docs/screenshots/home.png" width="380" alt="Home — countdown, status card with live-map preview, widgets" />
  <img src="docs/screenshots/live-map.png" width="380" alt="Live map — two pins and the distance apart" />
</p>
<p align="center">
  <img src="docs/screenshots/history.png" width="380" alt="History — day-grouped memories with hearts and likes" />
  <img src="docs/screenshots/flights.png" width="380" alt="Flights — every tracked route on one map" />
</p>
<p align="center">
  <img src="docs/screenshots/trip.png" width="380" alt="Trip page — map, notes and photos" />
</p>

<p align="center"><sub>Dark mode, demo data. More in <a href="design_docs/14-feature-reference.md">the feature reference</a>.</sub></p>

---

## ✨ What's inside

- 🏠 **Home, together** — one shared dashboard for both people: the next-visit **countdown** ticking on the server clock, the other person's **status card** (online, last spot, battery), a live-map preview with the **distance apart**, the newest photo and the messages thread.
- ✉️ **Send something** — a buzzing **notification**, a **photo / camera snap / video** (EXIF-aware location toggle, on-device compression, duplicate detection), a **doodle** with pen, paint-bucket fill, eraser and custom colours, or a **voice note**.
- 💬 **End-to-end encrypted Chat** — replies, reactions, edits, albums, stickers, voice notes, typing indicator, read receipts and an offline outbox. The server only ever holds ciphertext until every device acknowledges it.
- 🎮 **Mini-games** — **Tic-Tac-Toe, Power 4, Checkers & Battleship**, refereed by the server with redacted boards, turn push notifications and switch-game votes.
- ✈️ **Flights** — add a flight number or enter a route manually; follow takeoff, landing and the live position in real time; see every route you two tracked on one map, coloured by who added it. Free, no-key data sources.
- 📸 **History & trips** — a Locket-style timeline grouped by day, per-person hearts and like filters, a photo map, and **trips** with notes, photos, videos and their own map.
- 🗺️ **Live map & status** — latest spots only (no track history), metric distance apart, **Request update!** push, per-person sharing switches, battery and presence heartbeat.
- 🔥 **Spicy** — an end-to-end encrypted vault behind a **6-digit round-keypad lock**: encrypted photos, videos and shared notes, 0–5 ratings, flame likes, auto-lock grace period. No plaintext ever reaches the server.
- 🔔 **Push + offline PWA** — VAPID Web Push (including Safari Declarative Web Push), installable on iOS/Android, app shell caching, offline fallback and durable send/chat outboxes, and a built-in update prompt.
- 🔒 **Private by construction** — exactly two accounts ever, pair-locked invite links, hashed tokens, HttpOnly session cookie, CSP with hashes, origin + JSON CSRF guard, rate limits, no analytics and no third-party accounts.

<details>
<summary><b>More details: E2E encryption, offline & platform notes</b></summary>

- **Chat key:** derived one-way from the E2E vault key, cached on the device; the server sees opaque envelopes/blobs and deletes them once every active device has acknowledged (or after 7 days). Push previews are encrypted too — the service worker decrypts them locally.
- **Spicy key:** master password → PBKDF2 → content key; a per-device 6-digit code wraps it locally. Losing the master password means the content cannot be recovered; **Reset Spicy** erases it for both people.
- **Photos:** normalised to a kept-EXIF JPEG server-side, served as a smaller on-the-fly WebP derivative (cached on disk once hot) and a metadata-free thumbnail; `?variant=original` serves the master for saving. GPS can be stripped per picture before upload.
- **Offline:** Send and Chat queue in IndexedDB and deliver in order when the connection returns; telemetry samples do the same. Live updates arrive over one SSE stream per tab (content-free hints + ephemeral encrypted typing), with polling as a fallback.
- **Platform notes:** iOS needs **Add to Home Screen** for push and notifications; geolocation, service worker, Web Crypto and install need HTTPS (or `localhost`). HEIC photos work in Safari; the iOS photo picker can strip GPS unless *Options → Include Location* is on.

</details>

---

## 🚀 Quick start

**Requirements:** Node.js **26+**, npm, and an **HTTPS** address for the installable PWA, push notifications and geolocation — a Cloudflare Tunnel in front of the app is the happy path ([sample config](deploy/cloudflared-config.yml.example)).

**Production (Linux / macOS, one command):**

```bash
git clone https://github.com/lele394/annoy-me.git && cd annoy-me
./install.sh --origin https://annoy.example.com
```

That checks Node, installs dependencies, writes `.env` from `.env.example` (fresh VAPID keys, `ORIGIN`, `PORT`/`HOST`, `BODY_SIZE_LIMIT=100M`), creates the database, builds the app, registers it as a service (systemd system or per-user unit, or launchd on macOS) and starts it. On Windows: `node scripts/install.mjs --origin https://… --no-service`, then `npm start`.

Point your Cloudflare Tunnel at `http://127.0.0.1:3000`, open your origin, create the first account, and send the 24-hour invite link to your person. **Updating later:** `git pull && ./update.sh` (or `sudo ./update.sh` for a system-wide service).

**Local development:**

```bash
npm install
npm run setup     # .env with VAPID keys, data/app.db, two empty accounts
npm run dev       # http://localhost:5173 → "You're first. This is your account."
```

`npm run dev` has no service worker on purpose; test the installable/offline/push app with `npm run build && npm start`.

> **Full runbook** — tunnel setup, env vars, backups/restore, updates, logs, troubleshooting: [`design_docs/10-operations-deployment.md`](design_docs/10-operations-deployment.md).

---

## 🏗️ How it works

```text
Your phone (PWA) ─┐
                  ├─ HTTPS (short GET/POST + one SSE stream) ─▶ Cloudflare ─▶ Node 26 · SvelteKit adapter-node
Their phone (PWA) ┘                                                             │
                                                                                ├─ SQLite (node:sqlite) + local media files
                                                                                └─ Web Push (VAPID, aes128gcm) ─▶ the other phone's service worker
```

- **One server, one process.** The server is the source of truth; both PWAs are the same installable SvelteKit SPA shell. Push payloads are only hints — the app fetches real content with its session cookie.
- **No inbound connections to phones, no WebSockets, no third-party services.** Optional external calls: free flight data APIs (adsbdb.com, adsb.lol) and OpenFreeMap map tiles.
- **Two people, ever.** The first account created on a fresh install becomes user one and gets an invite link for user two; afterwards each person can only add device links for their own account.

---

## 🧱 Stack

| Layer | Choices |
|---|---|
| Runtime | **Node 26**, SvelteKit 3 (adapter-node), Svelte 5 runes, TypeScript strict |
| Data | `node:sqlite` (SQLite + WAL) with versioned SQL + data migrations, files on disk for media |
| UI | Tailwind CSS 4, "Sticker & Ink" design system (light/dark), hand-drawn icons, MapLibre GL + OpenFreeMap |
| Media | `sharp`, `exifr`, `piexifjs` — JPEG masters with EXIF, WebP derivatives/thumbs, on-device compression |
| Crypto | Web Crypto API (AES-256-GCM, PBKDF2) for Chat & Spicy; `web-push` (VAPID) for notifications |
| Quality | Vitest (491 tests), Biome, svelte-check, GitHub Actions CI |

---

## 🛠️ Development

```bash
npm run check    # svelte-kit sync + svelte-check (0 errors / 0 warnings)
npm run lint     # Biome (TS/MJS sources, scripts, tests)
npm test         # Vitest — services, API routes + hooks, client IDB, shared helpers
npm run build    # production build → build/ (adapter-node)
```

CI runs the same four steps on every push and pull request. Every commit bumps the patch version automatically (`.githooks/pre-commit`) and bakes the commit hash into the build, so **Settings → Version** can tell you what this phone and the server are running.

| Command | What it does |
|---|---|
| `./install.sh` · `npm run install:app` | Production install + service registration (`--origin`, `--port`, `--host`, `--service`, `--name`, `--skip-install`, `--skip-build`) |
| `./update.sh` · `npm run update:app` | Update after `git pull`: stop, install if needed, rebuild, restart, health-check |
| `npm run dev` / `npm run build` / `npm start` | Dev server / production build / run the build with `.env` |
| `npm run setup` | Create `.env`, DB and the two placeholder accounts |
| `npm run invite -- --role owner\|partner` | Print a one-time invite URL (person or device link) |
| `npm run backup` / `npm run reset -- --yes` | Consistent backup (keeps 14) / reset install into a backup set |
| `npm run push:reset` / `npm run map:style` / `npm run hooks:install` | Push cleanup / regenerate map styles / enable commit version bump |

The complete command reference and project layout live in [`design_docs/14-feature-reference.md`](design_docs/14-feature-reference.md).

---

## 📚 Documentation

The repo is documented like a small product, not a code dump — decisions, data model, API, security and the visual system all live in [`design_docs/`](design_docs/README.md).

| Doc | What's in it |
|---|---|
| [`design_docs/README.md`](design_docs/README.md) | Index, decision log (D1…), scope, document map |
| [`14-feature-reference.md`](design_docs/14-feature-reference.md) | Detailed feature tour, command reference, project map |
| [`01-product-scope.md`](design_docs/01-product-scope.md) · [`13-design-review.md`](design_docs/13-design-review.md) | Product scope, user stories, design critiques & fixes |
| [`02-architecture.md`](design_docs/02-architecture.md) · [`03-data-model.md`](design_docs/03-data-model.md) · [`04-api-specification.md`](design_docs/04-api-specification.md) | Architecture, schema, every `/api/v1` endpoint |
| [`05-pwa-client.md`](design_docs/05-pwa-client.md) · [`06-notifications-and-push.md`](design_docs/06-notifications-and-push.md) | Client behaviour, service worker, offline, push |
| [`07-telemetry-map-heart-rate.md`](design_docs/07-telemetry-map-heart-rate.md) · [`08-security-privacy.md`](design_docs/08-security-privacy.md) | Sharing/map/threat model, authorization, crypto, hardening |
| [`10-operations-deployment.md`](design_docs/10-operations-deployment.md) · [`12-visual-design.md`](design_docs/12-visual-design.md) | Runbook, backups, troubleshooting · "Sticker & Ink" visual system |
| [`changes/`](design_docs/changes/) | Dated change notes — one per fix/feature commit, including the 2027-01 hardening pass |

---

## 🚧 Not built (yet)

- A native Android companion (needed for all-day background location and home-screen widgets).
- A data-export command (`npm run backup` covers backups today).
- The optional self-hosted **ntfy** push provider (spec only; Web Push works out of the box).
- COROS heart-rate import (UI hidden; schema slot kept).

---

<div align="center">
<sub>Made for two. Self-hosted, no App Store, no third-party accounts.</sub>
</div>

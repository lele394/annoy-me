# ADR-0002 — Node.js + SvelteKit (adapter-node) + SQLite via `node:sqlite`

- **Status:** Accepted
- **Date:** 2026-12-25
- **Related:** [02 §4](../02-architecture.md#4-technology-stack) · [03](../03-data-model.md)

## Context

The original chat proposed Python + FastAPI, SQLite, Kotlin, SvelteKit-or-React. The current brief says **Node.js is already installed** (verified: v26.15.1 with npm 11.21.3) and the product is a single PWA. The app needs: server-rendered or static pages, JSON API, a service worker, file uploads, Web Push sending, SQLite storage, and a zero-friction developer experience on Windows for development and Linux for production. The dataset is two users and at most tens of thousands of rows.

## Decision

1. **Runtime:** Node.js 26 LTS. Use built-ins where they are sufficient: `node:sqlite` (SQLite 3.54.1 verified working, including `backup()`), WebCrypto (`crypto.subtle`), `crypto.randomBytes/randomUUID`, `fetch`.
2. **Application framework:** **SvelteKit 3** with **`@sveltejs/adapter-node`**, Svelte 5, Vite 8, TypeScript 6–7 — one project that serves both the PWA (SPA shell, `ssr = false`) and the `/api/v1` endpoints (`+server.ts`), built into a single `build/` directory run with `node build`. Framework options (adapter, CSP, production-only service worker) live in `vite.config.ts`; server/shared modules are imported through the package's `#lib/*` subpath imports with explicit `.ts` extensions.
3. **Styling:** Tailwind CSS 4 with CSS custom properties for theming; no runtime CSS-in-JS, no external fonts.
4. **Validation:** Zod 4 schemas shared by client and server in `src/lib/shared/`.
5. **Database:** SQLite file `DATA_DIR/app.db` through `node:sqlite` (`DatabaseSync`), WAL mode, foreign keys, numbered SQL migrations, small repo modules (no ORM). Media files in `DATA_DIR/uploads`.
6. **Service worker:** hand-written `src/service-worker.ts` using SvelteKit's built-in service-worker support (`$app/manifest` precache lists) — no `vite-plugin-pwa`/Workbox. Registered only in production builds (`serviceWorker.register: isProd`); dev runs without one.
7. **Supporting libraries:** `web-push` 4 (Web Push/VAPID, ESM named exports), `sharp` 0.35 (image re-encode), `maplibre-gl` 6.23 (vector maps, lazily imported through `#lib/client/map/mapkit.ts`, worker asset via Vite `?url`; replaced `leaflet` 1.9 on 2026-12-26 — see [ADR-0008](./0008-vector-map-openfreemap.md)), `idb` 8 (IndexedDB), `@fontsource-variable/fredoka` (self-hosted display font), `vitest` 5 (tests; Playwright planned for M6). Logging is a ~30-line built-in JSON logger — no `pino`. Nothing else unless a concrete need appears.

## Consequences

**Positive**
- Single process, single build, single deployable; API and UI share types and schemas.
- No Python service, no ORM/native SQLite addon; `node:sqlite` removes `better-sqlite3`'s native build step (a real risk on brand-new Node majors and Windows).
- SQLite is synchronous here, which removes async transaction hazards and is plenty fast for 2 users.
- Svelte produces small bundles, which matters on mobile.
- One backup = the SQLite backup API + the uploads folder.

**Negative / accepted costs**
- Tied to the SvelteKit ecosystem; framework majors move fast. Mitigation: few dependencies, M0 verifies APIs against installed versions, no PWA plugin layer.
- `adapter-node`'s `BODY_SIZE_LIMIT` defaults to 512 KB — must be raised (`100M`: 12 MB images + trip videos up to 90 MB, under Cloudflare's 100 MB request cap).
- Sync `DatabaseSync` blocks the event loop during queries; acceptable at this scale (all queries indexed, tiny data). Long-running jobs (push sends, image processing) are async I/O.
- No ORM means hand-written SQL and mapping; kept manageable with a few repo modules.
- `sharp` ships native binaries; verify the prebuilt binary for Node 26 on the dev and deploy OS at M0 (fallback: `@napi-rs/image`).

## Alternatives considered

| Alternative | Why not |
|---|---|
| Node + Fastify/Express API + separate Vite/React SPA | Two builds/two servers to wire and deploy; more boilerplate for auth, SSR-less shell and cookies; no benefit at this size |
| SvelteKit + `better-sqlite3` | Mature, but needs a native addon build for Node 26; built-in `node:sqlite` covers the same synchronous API surface |
| SvelteKit + Postgres | Extra service to run and back up for ≤ 20k rows; no benefit |
| Next.js / Remix / Astro + Node | Viable; SvelteKit was explicitly floated in the chat, and is lighter and simpler for this size |
| Python/FastAPI as originally discussed | Superseded by the Node.js brief |
| `vite-plugin-pwa` / Workbox | Convenient precache defaults, but adds a plugin whose SvelteKit 3 compatibility must be tracked, while our service worker needs custom push handling anyway |

# 11 — Risks, Open Questions & Glossary

---

## 1. Risk register

| # | Risk | Likelihood | Impact | Mitigation / response | Owner of the risk |
|---|---|---|---|---|---|
| R1 | **No 24/7 background GPS in a PWA** — the "full day of 5-minute samples" goal is not met by v1; if he closes the app, there are no points | High (certain) | Medium (product expectation) | State it in the UI; sample immediately on open; keep API/schema ready for a native companion; decide after v1 whether the native tracker is worth it | Product decision (open question Q3) |
| R2 | **iOS Web Push pitfalls**: must be installed to Home Screen (16.4+), permission only from a tap, deleting the icon clears data/session, no push in a Safari tab; WebKit silently drops push subscriptions (no `pushsubscriptionchange` on iOS) and can require the app to be opened again | Medium | High (notifications are the core) | Install-first onboarding with standalone detection; never request permission outside a tap; `/help` troubleshooting; re-invite recovery; **v0.3.13:** foreground/boot `syncPush` resync + stale-`gone` endpoint replacement + Declarative Web Push envelope (iOS 18.4+ shows immutable notifications natively without the SW; Chat mutable fallback) + transient push failures retried for 24 h without disabling the subscription. Residual risk: WebKit bugs/OS updates can still drop a subscription while the app is closed until the next open; iOS ≤ 17.4 has a "only arrives while open" WebKit bug fixed in 17.5 | Design mitigated |
| R3 | **Android push reliability** varies with OEM battery savers; delayed notifications possible | Medium | Medium | Help page (unrestricted battery); push is a hint only — messages always sync; test notification; failure surfaced in Settings | Ops runbook |
| R4 | **COROS heart rate not accessible** via a self-serve API | High | Low (nice-to-have) | Slot only in v1; manual entries; COROS Partner API application or manual FIT import later | Deferred (F-21) |
| R5 | **Drawing feature drift** — drawing was tied to the dropped widget; keeping the canvas adds scope | Medium | Low | Stretch phase M5b behind a feature flag; cut first | Roadmap cut line |
| R6 | **ntfy adds complexity without removing the PWA push dependency** | Medium | Low | Optional future provider behind `PushProvider`; not in v1 critical path | ADR-0004 |
| R7 | **Very fresh toolchain** (SvelteKit 3.7, Svelte 5.63, Vite 8.4, TypeScript 6.0, Zod 4, Tailwind 4, Node 26) — tutorial/API drift, plugin incompatibility | Medium → **realised, handled** | Resolved in M0 by verifying against installed packages and documenting the differences ([13 DR-11](./13-design-review.md)): `#lib/*.ts` imports, `$app/manifest`, `vite.config.ts` config, `Handle` from `@sveltejs/kit/hooks`, `replace: true`, Svelte 5 `{const x = $derived(…)}` and class ternaries. Keep minimising deps (no PWA plugin) and pin versions | Done (M0) |
| R8 | **`sharp` native binary** missing/failing on Windows dev or the Linux target | Low | Low | **Verified** on Windows + Node 26 (JPEG/PNG/WebP round-trips in tests); Docker uses Debian slim for prebuilt binaries | Closed |
| R9 | **Location privacy incident** (oversharing, leaked backup, map tiles revealing location, lock-screen preview) | Low–Medium | High | Opt-in prompt, pause/delete, 30-day retention, server-side clipping of samples (latest spot only exposed), EXIF stripping, private media, preview toggle, backups on controlled storage; incident runbook | Design + ops |
| R10 | **Data loss** on a single self-hosted disk | Low–Medium | High | Nightly `backup()` + off-box copy + restore drill in M7; WAL; documented restore | M7 |
| R11 | **Clock skew / stale samples** from device timestamps | Medium | Low | Clamp future timestamps, store `received_at`, reject > 7-day-old samples, order by `recorded_at, id` | Design mitigated |
| R12 | **Scope creep** (voice notes, reactions, E2EE, multi-pair, widgets) | Medium | Medium | Explicit non-goals in [01 §9](./01-product-scope.md#9-out-of-scope-explicit-non-goals-for-v1); backlog only. (Reciprocal messaging, picture location and History were explicitly requested and shipped.) | Product discipline |
| R13 | **Session loss on iOS** (icon deletion) or user clearing Safari data | Medium | Medium | Device link from another signed-in device (Settings → Devices → Create device link), or CLI `npm run invite` (server admin); a full wipe is `Reset install` / `npm run reset` (backs up first); device list lets him clean up old devices | Onboarding/runbook |
| R14 | **Map tile host usage / availability** (OpenFreeMap, free & keyless) | Low | Low | Low volume, attribution shown, no prefetching, style bundled locally; if the host is down or changes, pins still render on the themed background and the map can move to another OpenMapTiles-schema vector source or self-hosted pmtiles (`npm run map:style` + CSP update) | Design + ops |
| R15 | **Her phone older than iOS 16.4** | Low | Medium (no push to her, but she doesn't receive push in v1; PWA features still work on older iOS with some limits) | Check her iOS version before launch; PWA install/canvas/photos still work on older iOS; only Web Push (not used for her in v1) needs 16.4+ | Launch check |
| R16 | **Windows dev friction** (PATH, line endings, antivirus locking SQLite) | Medium | Low | Documented PATH fix, `.gitattributes` LF, single dev process, `busy_timeout` | M0 |
| R17 | **Partner sending sensitive photos over a server he runs** — trust is inherent | Low | Medium | Private media, TLS, no third-party access, delete own messages, explicit note that server can read stored content | Informed by design |
| R18 | **Map referrer / CSP drift** — earlier OSM raster tiles answered 403 when the Referer was stripped; MapLibre also needs `connect-src`/`worker-src` allowances | Was realised in testing (raster OSM) | Medium (map unusable) | `Referrer-Policy: strict-origin-when-cross-origin` kept; CSP allowlists only `https://tiles.openfreemap.org` in `connect-src`; worker is a same-origin asset; verified in a production build with zero console CSP violations ([13 DR-09](./13-design-review.md), DR-47) | Dev + ops |
| R19 | **CSP breaking inlined assets** — Vite inlines small font subsets as `data:` URIs; `script-src` needs a hash for SvelteKit's bootstrap | Was realised in prod testing | Medium | SvelteKit `csp` config generates the hash; `font-src 'self' data:`; checklist item to check the production console | Closed (verify on deploy) |
| R20 | **Real-device behaviour not yet exercised** — iOS Home Screen push, HEIC photo round-trip, Android background throttling, safe areas | Medium | High | Manual checklist in [09 §4.4](./09-roadmap.md) is the M7 gate; browser-verified flows cover desktop Chromium only so far | Open (M7) |
| R21 | **Old browsers without WebGL2 / MapLibre worker support** | Low | Low (no basemap) | MapLibre GL requires WebGL2 (iOS 15+, current Chrome/Firefox/Safari all qualify; the app already targets iOS 16.4+ for push); when WebGL fails, `MapView` shows its "Couldn't load the map" / empty state while the location facts stay available in text | Design |
| R22 | **Interaction retention surprises** — notes older than 200 vanish while images stay | Low | Low | Limit is explicit
| R23 | **Spicy master password lost** — content is unrecoverable (no escrow by design) | Medium | High (Spicy data) | Settings copy warns at setup; either person can Reset Spicy to start fresh; master password can be shared across devices by re-entering it; docs/runbook in [08 §10](./08-security-privacy.md) |
| R24 | **Spicy 6-digit code is a local gate** — a thief with the unlocked device's IndexedDB can brute-force the 1 000 000-code space offline (PBKDF2 250 000 iterations); UI 5-try / 30 s cool-down is not a crypto control | Low–Medium | Medium | The real boundary is the master password (PBKDF2 600 000) + device security; the 6-digit code is tapped on a no-input round keypad (auto-submit on the 6th digit; 5 wrong tries → 30 s cool-down); refresh/app close/Lock drop the key immediately, while leaving `/spicy` or switching apps (camera) keeps it for the per-user grace period (`spicyLockMinutes`, default 3 min, 0–60 — set 0 for immediate lock); decrypted data is memory-only and blob URLs are revoked on unmount; "Forget this device" + "Reset Spicy" available; documented in [ADR-0010 §6](./adr/0010-spicy-e2ee.md) |
| R25 | **Spicy metadata & traffic analysis** — server/thief sees vault existence, item ids, uploader role, timestamps, ciphertext sizes, **per-person like timestamps (which role flamed which opaque item id — likes are plaintext metadata like History/trip likes, needed for server-side `likedBy` filters)**, counts; Cloudflare sees timing/sizes. **Password change keeps the same CEK** (old ciphertext + old password stays decryptable; cached device codes keep working) | Medium | Low–Medium | Metadata is intentionally minimal (likes reveal preference only, never content, and never touch ciphertext); no content/keys ever sent; true re-key = Reset Spicy (erases) until a re-encrypt feature exists; documented in [ADR-0010 §5–6](./adr/0010-spicy-e2ee.md) and [08 §3 T14–T16](./08-security-privacy.md) | in `.env` (`MESSAGE_RETENTION_COUNT`, default 200, `0` = off), documented in README/docs and in the operational troubleshooting table; pictures/drawings are never pruned and never counted | Design + ops |

---

## 2. Open questions & recommended defaults

Each has a default so implementation is never blocked; confirm any you care about.

| # | Question | Recommended default | Why |
|---|---|---|---|
| Q1 | Real public domain and where will it be hosted (home server + Cloudflare Tunnel vs VPS)? | Home server + Cloudflare Tunnel; placeholder `annoy.example.com` | Zero open ports, no cert management; easy to move to a VPS later |
| Q2 | App name, icon and colour direction | "Annoy Me" working title; playful coral/teal, system fonts | Matches the vibe; easy to rename later |
| Q3 | Accept foreground-only GPS in v1 (all-day 5-minute history only with a future native companion)? | **Yes** — ship v1, then decide on the native companion once the PWA is in daily use | Unblocks everything; the API is already native-ready |
| Q4 | Keep the drawing canvas (stretch M5b) now that the widget is dropped? | Build after M5 if time allows; it is the first cut | Cheap once media exists; she may still enjoy sending doodles as messages |
| Q5 | Should he be able to reply from his side? | No in v1; schema supports it (`sender_id`) | The chat defined the product as one-way her → him; add later if wanted |
| Q6 | Should she see "Read" receipts on her sent messages? | Yes, subtle "Read" state (derived from `read_at`); no toggle in v1 | Natural expectation; data already needed for unread badge |
| Q7 | Default notification preview (text on lock screen vs generic)? | Full text by default, per-message toggle to hide | She chooses per message; he can hide at OS level |
| Q8 | Location history and retention | **Resolved 2026-12-26:** live-map tracks/history dropped — only each person's latest spot is shared (no history window); samples still auto-purged after 30 days; "Delete location history" clears own samples | Balances usefulness with privacy; the picture History map is a separate, per-user capped (newest 30 located photos) memory wall |
| Q9 | Enable ntfy (Google-free alerts for his phone) in v1? | No — Web Push first; ntfy is an optional add-on after v1 | PWA can't subscribe to ntfy in the background; ntfy adds a server + app to maintain |
| Q10 | Heart rate: manual "log HR" convenience in Settings, or hide the row until COROS exists? | Keep the row (shows "—") and an optional manual input in Settings | Lets us test the slot; no harm |
| Q11 | Minimum iOS version to support | iOS 16.4+ (Web Push); check her device before launch | Web Push on iOS requires it |
| Q12 | Backup destination off the server | Any second machine / NAS he already owns; optional `age` encryption | Single-disk backups fail R10 |
| Q13 | Should the owner's desktop browser be allowed to pair as an owner device? | Yes (invite `role: owner` from CLI) | Handy for settings/debugging; same API |
| Q14 | Language / copy tone | English, playful ("Annoy Me", "Quiet note", "Notify") | Matches the chat's tone; centralize strings for easy edits |

---

## 3. Glossary

| Term | Meaning |
|---|---|
| **Annoy Me** | Working product name for this project (`gem-annoy-me`). |
| **Pair** | The single two-person deployment: one owner, one partner. |
| **Owner** (`usr_owner`, role `owner`) | Him. Runs the server, receives messages, shares telemetry, manages devices. |
| **Partner** (`usr_partner`, role `partner`) | Her. Invited via one-time link; sends messages, views shared status/map. |
| **PWA** | Progressive Web App: installable website with manifest + service worker. Her install = Safari → Add to Home Screen; his = Chrome → Install app. |
| **Service worker (SW)** | Background script in the browser; handles caching, offline fallback, `push` events and notification clicks. |
| **Web Push** | Standard push protocol (VAPID + `aes128gcm` payload encryption). Browser routes through Apple/Google/Mozilla push services; no Firebase project needed. |
| **VAPID** | Voluntary Application Server Identification — key pair that authenticates our server to push services. |
| **Hint** | Push payload that only tells the client a message exists (`seq`, kind, short text, deep link). Content is fetched from the API. |
| **Message kinds** | `silent` (quiet note, no push), `notify` (regular notification), `picture` (image + optional caption), `drawing` (stretch; canvas PNG). |
| **Preview** | Per-message choice whether text/caption is shown in the notification or replaced by generic copy. |
| **Sharing settings** | Per-person switches: `locationEnabled`, `shareBattery`, `shareHeartRate` (one row per user; `shareHistory`/`historyHours` were dropped with live-map tracks). |
| **Sample** | One location point (`recordedAt`, `lat`, `lon`, accuracy, …) stored in `location_samples`, deduped by `(deviceId, clientId)`. |
| **Outbox** | IndexedDB queue on the owner's device holding unsent/unacked location samples. |
| **Heartbeat** | `POST /devices/self/heartbeat` every 60 s while visible; updates presence, battery and returns current sharing settings. |
| **Presence window** | 90 s: "Active now" only if foreground heartbeat within 90 s; otherwise "Last seen …". |
| **Sync cursor (`lastSeq`)** | Highest message `seq` the client has merged; used as `after` when polling `/messages`. |
| **Invite code** | One-time random URL code (256-bit, hashed at rest, 24 h default) that creates a device + session when redeemed. |
| **ntfy** | Self-hostable pub/sub notification server. Optional future channel: server publishes sealed envelopes, ntfy Android app shows alerts. |
| **Sealed envelope** | AES-256-GCM JSON wrapper `{v,kid,alg,nonce,ct}` used for ntfy payloads so the ntfy server sees ciphertext only. |
| **Foreground-only telemetry** | v1 sampling model: geolocation is collected only while the owner's PWA is visible; background/closed = paused. |
| **Native companion** | Future Kotlin Android app for 24/7 background location and the home-screen drawing widget; same API. |
| **COROS slot** | `heart_rate_samples` table + `POST /telemetry/heart-rate` + status-card row; no automated COROS ingestion in v1. |
| **ADR** | Architecture Decision Record — short document capturing a decision and its trade-offs (`adr/` folder). |
| **M0–M7** | Roadmap milestones in [09](./09-roadmap.md). |


---

## Addendum — risks & open questions after v0.2.21

> Synced from change notes through `6ac8fc0`. Earlier risk rows remain; these are the new/updated ones.

| ID | Risk / limit | Likelihood / impact | Mitigation / status |
|---|---|---|---|
| R26 | **Chat local plaintext at rest** — decrypted messages and media live in browser IndexedDB (`chat_messages`, `chat_blobs`); a compromised unlocked device/browser profile can read them. | Medium / Medium (by design: no code lock on Chat) | E2E protects transit/relay only; Chat lock is a manual UI/key-memory gate (persisted `chatLocked`); `clearLocalData()` wipes Chat stores + notify key on sign-out/session expiry/install reset; device code/master still protect Spicy key material; local device security is the boundary. |
| R27 | **Old in-flight Chat envelopes after key split** — envelopes encrypted with pre-v0.2.21 raw CEK cannot be decrypted with derived Chat key and stay unacked until 7-day TTL cleanup (banner "Some messages couldn't be decrypted yet — retrying."). | Low / Low (2.5 s polling normally drains quickly; both devices update together) | TTL cleanup removes them; local history unaffected; future improvement: key-version field/fallback. |
| R28 | **Chat push preview subkey at rest + no separate Chat opt-out** — raw HKDF notify subkey in `annoy-me-notify` IDB (one-way; only decrypts notification preview lines) and Chat pushes use existing push permission; no Chat notification toggle. | Low / Low | Subkey cannot decrypt Spicy/Chat content; removed on sign-out/reset/forget; user can disable notifications at OS/browser level; Chat-open presence suppresses pushes. |
| R29 | **Chat push requires Chat-open presence correctness** — presence is single-process in-memory; a server restart/missed pings defaults to notifying; presence is per-user (multi-device hiding one device keeps another active). | Low / Low | Fail-open toward notifying; 8 s heartbeat / 20 s TTL; pending jobs cancelled on active presence; monitor via push jobs if needed. |
| R30 | **Chat key derivation / rotation edge** — existing devices need one last code/master unlock to derive Chat key; vault key rotation drops Chat key + device code cache and requires master password (6-digit code invalid after rotation). | Medium / Low | Clear gate copy ("Use your master password. Spicy stays locked."); `keyId` stored with Chat key; tests cover derivation isolation. Master password change (same CEK) does not rotate Chat key. |
| R31 | **Chat relay abuse / storage** — authenticated pair member can upload many ≤61 MB blobs (rate limit 300 blobs/h) until delivery/TTL; Chat blobs in DATA_DIR counted in storage usage; backup copies them. | Low / Medium (self-hosted pair) | Auth + per-user limits, 61 MB/blob, ≤4 blobs/envelope, 7-day TTL/24 h orphan cleanup, hourly sweep, storage visibility/backups; no public signup. |
| R32 | **Mobile keyboard / visualViewport edge cases** — real iOS Safari/Android keyboard animation, Safari toolbar height differences, home-indicator safe area, hardware keyboards; keyboard detected by visual viewport inset >120px. | Medium / Low–Medium UX | visualViewport resize/scroll tracking, fixed composer above inset, dock hidden, anchor restore, section swipe suspended; simulated desktop checks passed; **real-device verification still required**. |
| R33 | **Chat/video device limits** — large 60 MB Spicy/Chat video encryption/decryption memory on low-memory phones; encrypted videos download whole ciphertext (no range); no server transcode (HEVC/.mov compatibility); real APNs/FCM delivery/merge not tested locally. | Medium / Medium UX | Chunked AES-GCM bounds memory ~1 chunk; size caps; user-visible limits; real-device checklist open. |
| R34 | **Voice/video plaintext on server** — unlike Spicy/Chat media, Picture videos, voice notes and trip media are stored/streamed as plaintext files (pair-only auth); voice/video have no E2E. | Low / Medium (existing media model) | Same threat model as photos: HTTPS + private DATA_DIR + session auth + nosniff/attachment for ciphertext parts; E2E only for Spicy/Chat. |
| R35 | **Reaction/reply snapshot edge** — reactions and quotes persist locally; regular reply preview is a snapshot (original may be outside window). "Answer in chat" quotes embed a rich `sentItem` snapshot (message/trip metadata + same-origin media URLs), so inline media and the card still work if the original is deleted (card shows a deleted notice on 404); opening a legacy `sent`-only quote resolves via cached/loaded messages. Double-tap heart is pointer-only shortcut with picker fallback. | Low / Low | Strict wire validation (bounded snapshot fields, allowlisted media URLs, id-matching); accessible picker/reply button/open-card button; rollback on send failures; plain deep-copy snapshots (no nested proxies) and deleted-item fallback. |
| R36 | **Side-swipe navigation conflicts** — horizontal gestures could conflict with future horizontal controls or browser edge-back gestures. | Low / Low | Exclusions for `[data-chat-id]`, controls, dialogs, map, scrollers, composer, dock, screen edges (20 px), keyboard-open; 64/70 px thresholds + dominance + momentum lock; live-tested vs swipe-to-reply. |
| R37 | **Storage usage snapshot drift** — cached total is a point-in-time scan (SQLite WAL changes after write; files can change before Recompute). | Low / Low | Explicit "Computed X ago" + Recompute button; docs note snapshot semantics. |
| R38 | **Spicy/Chat shared CEK reset semantics** — `DELETE /api/v1/spicy` now clears Spicy content only and keeps the shared key/Chat; full test/reset helper `resetSpicy()` removes key. Operators expecting "Reset Spicy" to rotate keys should use full E2E reset/forget flows. | Low / Low | Documented copy ("master password, E2E key and Chat are not touched"); Spicy device code/master password can still be changed; key rotation behavior tested. |

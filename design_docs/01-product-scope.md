# 01 — Product Scope

## 1. Problem & context

She is shy about texting first ("you have lots on your plate"). She enjoys annoying him. He wants a private, self-hosted place where they can:
- see that he's okay and where he is (a map + a few status facts),
- send each other small annoyances — quiet notes, real notifications, pictures, doodles — that land on the other's phone, and
- keep every picture they send each other, with its location when they chose to keep it, on a shared timeline and map (History).

Constraints from the real world:
- She uses an **iPhone**. He will not build, sign or distribute a native iOS app and she should not need an Apple Developer account, TestFlight, or App Store review.
- He uses **Android**. He wants everything on his own server behind Cloudflare, with as little third-party infrastructure as possible.
- The server is **Node.js** on a machine he controls.

## 2. People and roles

The deployment is a single **pair** (one owner, one partner). The database still keys everything by user so the code never hard-codes assumptions about names or genders.

| Role | Who | Device / install | Can do | Cannot do |
|---|---|---|---|---|
| `owner` | Person A (server admin, e.g. Android/Chrome desktop) | Android phone, Chrome → **Install app**; desktop browser for setup/settings | Exactly the same day-to-day app as the partner: send & receive every message kind, push notifications, the other person's status card + live-map preview on Home, share own location/battery and control own sharing, view History, delete any message, create own-account device links, remove any device; plus admin-only: invite the partner once while they have never joined, see every device/invite | — (pair lock refuses a second account; admin endpoints still require the `owner` role) |
| `partner` | Person B (e.g. iPhone/Safari) | iPhone, Safari → **Add to Home Screen** | Exactly the same day-to-day app: send & receive every message kind, push notifications (iOS 16.4+ Home Screen app), the other person's status card + live-map preview on Home, share own location/battery and control own sharing, view History, delete any message, create own-account device links, remove own devices | Create device links for the other person's account; invite a new person (one-time person invites are only for an account that has never joined); admin-only endpoints |

**Pair lock:** there are exactly two people in a deployment, ever. Each person joins once (`users.claimed_at`); after that, links can only add devices to an existing account — never a new person, and never a rename or settings change. The server admin (CLI) can still mint device links for either account (recovery).

**Same experience for both people:** Home, History, Live map, Settings, sharing controls, delete controls and push behave identically for both — the other person's status card ("how they're doing") and live-map preview appear on Home for **both**, both share location/battery with each other under their own switches, and either can delete any message/picture. Only background admin affordances differ (seeing all devices/invites, the one-time partner invite while unclaimed, data/backup notes). All UI copy is gender-neutral ("they/them/their"; names come from `displayName`).

## 3. Scope decisions

| Decision | Status |
|---|---|
| One PWA serving both roles | **In v1** |
| Android home-screen widgets | **Dropped for now** (explicit brief). Needs native Kotlin; parked in future backlog together with the native telemetry companion |
| Drawing canvas | **Shipped** (Phase M5b): composer **Draw** tab + "Draw" tile on Home (both people); produces a `drawing` message through the picture pipeline |
| Web Push notifications to either phone | **In v1** — both people can receive pushes when the other sends a non-silent message |
| Optional self-hosted ntfy channel + AES-256-GCM envelope | **Designed, not built in v1** (provider interface + spec ready) |
| Foreground-only location sharing (5-min default) — **both people share with each other** | **Shipped** — each person has their own switches (location/battery), samples only while their app is open, and sees the other person's status card + latest spot on the live map under the other's switches. **Live-map location history (tracks) was dropped**: the live map shows only the latest spot of each person, plus a **Request update!** button that pushes "*{name} has requested a location update*" to the other person so their app takes a fresh fix |
| History map limit | **Shipped** — the History map (pins + rail) shows only the newest **30** located pictures by default; configurable 1–100 per person in Settings → History (`users.history_map_limit`, migration 0005) |
| 24/7 background location + daily 5-min history | **Future** native companion on the same API |
| Battery level in status card | **Shipped for both** — heartbeat carries the battery level where the browser exposes `navigator.getBattery()` (Android Chrome; hidden as "—" elsewhere) |
| Heart rate in status card | **Backend slot retained, UI hidden for now** (status-card tile, "Share heart rate" switch and manual log removed from the screens at the owner's request); COROS ingestion **future** |
| Reciprocal messaging (both people send and receive every kind) | **Shipped** — one combined **Home** tab merges Inbox + Sent for both roles; each message has one recipient (`read_at`), unread counts are per user, push jobs fan out to the recipient's subscriptions |
| Picture location toggle | **Shipped** — composer switch (default ON): EXIF GPS from the photo, else the device's current location; OFF strips all location; neither available → sent without location (toast) |
| Picture History (timeline + map) | **Shipped** — `/history` for both roles: every picture from both senders as Locket-style square tiles grouped by month ("December 2026") + map of located pictures with a horizontal photo rail → detail sheet |
| Pair lock — invite each other once, then only add your own devices | **Shipped** — each person joins once (`users.claimed_at`, `invites.kind = 'person'`); after a claim, any further person invite is refused (`409 already_claimed`), also for the CLI with `--kind person`; both people can only create `device` links for their **own** account (never rename / change settings; `403 forbidden` for the other account); the server CLI can add device links for either account |
| Logins never expire | **Shipped** — sessions are revoked only by sign-out, device removal or admin revoke; the cookie is re-issued for the browser's maximum 400 days whenever the app is used (sliding, at most once a day) |
| Home **Latest** strip + 3-tab navigation | **Shipped** — the 3 newest messages sit at the top of Home; the bottom nav is Home · History · Settings for both roles; the live map is a page reached from the Home map preview and Settings → Sharing |
| **Symmetric experience + gender-neutral copy** | **Shipped** — status card ("how they're doing") + live-map preview for the other person on Home for both; both share location/battery under own switches; Live map shows both people (You = sky, the other person = coral) with the same "Share now"/sharing card for both; unified Settings (Sharing · Notifications · Devices · History · Your name · Data & backups · Help & about) for both; either person can delete any message/picture; all he/she/his/her/him copy replaced with they/them/their (app, help, prompts, errors) |
| Multi-pair / public registration | **Out** — single pair, invite-only |

## 4. Product principles

1. **Three taps to annoy.** Open the link → Add to Home Screen → tap "Send". Onboarding must never mention certificates, servers, or accounts.
2. **Self-hosted by default, zero accounts.** The only credentials are one-time invite links; no email, no passwords, no third-party sign-in, no analytics, no CDN fonts.
3. **Server holds the truth; push is a doorbell.** A lost or delayed notification never loses a message.
4. **Share only what you choose - both ways.** Each person has their own switches for location and battery, and sees the other's visible state ("Sharing paused", "Updated 4 min ago"). The live map shows only each person's latest spot (no track history; "Request update!" asks the other person for a fresh one). (The heart-rate switch exists server-side but its UI is hidden for now.)
5. **Same app for both people.** Every day-to-day screen, capability and delete control is identical for both; copy is gender-neutral and uses the other person's name from `displayName`.
6. **Small and boring to operate.** One Node process, one SQLite file, one uploads folder, one backup script.
7. **Mobile-first, thumb-friendly, fast.** It is used on phones, often one-handed; the map library is the only heavy dependency and loads only on the map screen.

## 5. Feature list

Priority: **V1** = required for launch · **S** = stretch · **F** = future (designed for) · **X** = out of scope.

| ID | Feature | Pri | Notes |
|---|---|---|---|
| F-01 | **Pair lock**: first-account onboarding + one-time person invites + own-account device links | V1 | **First-run:** fresh install → `/join` "You're first. This is your account." → `POST /auth/first-account` creates user one (`owner`) and a 24-hour single-use invite link for user two (`GET /auth/state`); CLI `npm run invite -- --role owner\|partner [--kind person\|device]`; each person joins once (first join sets `claimed_at`); while the other person has never joined, a signed-in caller can mint one person invite for them (a newer one replaces an older unused one; after the claim every attempt → `409 already_claimed`); afterwards both roles create **device links for their own account** only (never rename, never change settings; `403` for the other account); `GET /api/v1/auth/invite?code=` lets the join page show "Add this device" vs "You've got an invite"; the join form captures the new person's display name (optional) |
| F-02 | Session cookies, device list, revoke device, logout | V1 | `__Host-session`; **logins never expire** (ended only by sign-out, device removal or revoke); the cookie is re-issued for 400 days (browser max) at most once a day on use; the owner (admin) sees all devices, everyone else sees and removes their own |
| F-03 | Installable PWA shell + offline page + install/notification help | V1 | Manifest, icons, hand-written service worker, iOS/Android instructions |
| F-04 | Shared **Home** `/` (both roles): **Latest** strip, composer tiles, combined thread, notices; the other person's status card ("how they're doing") + live-map preview — identical for both | V1 | One tab merges Inbox + Sent; the 3 newest messages sit at the top under "Latest"; the status card shows the other person's presence, last spot and battery under their sharing switches |
| F-05 | Silent message (`kind: silent`) | V1 | Stored + visible in the shared thread on next sync; **no push** |
| F-06 | Regular notification (`kind: notify`) with preview toggle | V1 | Push hint to the recipient; preview on → text in notification, off → "Sent you something" |
| F-07 | Picture message (`kind: picture`) with optional caption, preview toggle, and location toggle (EXIF GPS → device fallback → none) | V1 | Camera or library; resized client-side; server re-encodes; private |
| F-08 | Shared thread history + read state (both roles) | V1 | Combined Home list, "Read"/"Sent" on your own messages, unread dot on incoming ones |
| F-09 | Message detail, unread badge, media viewer, mark read, delete any message (both people) | V1 | Deep link `/?m=<seq>` from notifications (old `/inbox?m=<seq>` redirects); bottom nav for both = Home · History · Settings; both people have the same Delete control in the detail sheet |
| F-10 | Web Push registration, delivery, test notification, failure cleanup (both roles) | V1 | VAPID; jobs go to the recipient's subscriptions (partner → owner, owner → partner); job queue with retries; auto-disable on 404/410; Home notice + Settings controls for both |
| F-11 | Sharing controls (both people — own settings) | V1 | Location master switch, share battery, pause, delete own location history, "Open the live map" (share-heart-rate switch exists server-side, hidden in the UI for now); each person's switches only affect their own card/spot. No track-history switch/window (tracks dropped) |
| F-12 | Presence heartbeat + battery reporting (both people) | V1 | Heartbeat every 60 s while visible (battery fields accepted for either person's device); 90 s presence window |
| F-13 | Foreground location sampling + offline outbox + batch upload (both people) | V1 | 5-min default while that person's PWA is open and their sharing is ON; uploads/dedupe/epoch are per user |
| F-14 | Status card data (presence, last known position + age, battery, HR slot) — symmetric | V1 | `GET /api/v1/status` → `{ self, other, unreadCount }`; `self` raw, `other` always filtered by that person's sharing (paused hides location, battery, HR and count); Home shows the other person's card for both |
| F-15 | Live map page: **latest location only** — your marker (sky) + the other person's shared marker (coral), accuracy circles, refresh while visible; **no tracks/history** | V1 | **MapLibre GL + OpenFreeMap vector tiles** in the app's own reskinned "Sticker & Ink" style (light/dark, [ADR-0008](./adr/0008-vector-map-openfreemap.md)), loaded dynamically; precise teardrop pins (tip on the exact coordinate + ground dot); both pins framed on first view with ~15% padding on each side; data from `GET /status` (`self.location` / `other.location`); same "Sharing is on / Share now" card for both; concise copy |
| F-30 | **Request update!** | V1 | Button on the Live map (both people): `POST /telemetry/request` → pushes "Location request / *{requester} has requested a location update*" to the other person's subscriptions (rate-limited 5/min). Their app (if open, or when they tap the notification to open it) takes a fresh location fix + heartbeat so the map updates; if their sharing is off nothing is sent; no notifications on → toast |
| F-31 | **Interaction retention** (text interactions capped, images kept forever) | V1 | Only the newest `MESSAGE_RETENTION_COUNT` interactions are kept — default **200**, set in `.env` (0 = keep every interaction). Interactions = quiet notes + notifications (`silent`/`notify`); pictures and drawings (saved images) are kept forever and never count. Enforced on every new message and hourly + at boot; older text messages disappear from the shared thread; push jobs for pruned messages cascade away |
| F-32 | **First-run onboarding** (first account = user one, 24 h invite link for user two) | V1 | `GET /api/v1/auth/state` → `{ firstAccountAvailable }`; `POST /api/v1/auth/first-account` (fresh install only, `409 already_claimed` afterwards) sets user one's own display name, creates the device + never-expiring session and — in the same transaction — a `person` invite for user two valid 24 h (a newer link replaces an older unused one). Home shows an "Invite your person" card with the link (Copy / Share; regenerate while unclaimed) until user two joins, then refreshes and toasts "{name} joined! 🎉". If the link held on Home expires or is replaced on the server, Home pops "Your invite link expired / was replaced" (once per dead link, with "Create a new 24-hour link"); when the URL is no longer in memory but a link is live, the card says "A link is already active — it expires in …". Settings → Devices shows the invite block to either person while the other is unclaimed. `Me.partner.invite` carries only the live invite's id + expiry |
| F-33 | **Reset install** (backup first, then fresh state) | V1 | Owner-only `POST /api/v1/admin/reset { confirm: "RESET" }` (Settings → Data & backups → "Reset install…" sheet) and `npm run reset -- --yes` (CLI: asks for confirmation without `--yes`): checkpoint + close the DB, move the whole `DATA_DIR` (`app.db` + WAL/SHM + `uploads/`) to `${BACKUP_DIR}/reset-<stamp>/data` with `manifest.json` (counts, mediaFiles), then bootstrap a fresh install (migrations, two unclaimed placeholder accounts, sharing rows). `.env` untouched; all sessions and push rows gone, so every device is signed out; reset sets are never auto-pruned |
| F-16 | Retention purge (location samples, push log) | V1 | Hourly in-process job + on boot |
| F-17 | Backup script + restore runbook | V1 | `node:sqlite` `backup()` + uploads copy |
| F-18 | Drawing canvas → drawing message (`kind: drawing`) | V1 | Paper/Night background, 7 colours, eraser, undo, clear; 1024 px PNG export → WebP on the server; caption + preview toggle |
| F-19 | Optional ntfy provider with AES-256-GCM envelope | F | Spec in [06 §7](./06-notifications-and-push.md) |
| F-20 | Native Android companion: background 5-min GPS + home-screen drawing widget | F | Same API; Kotlin + foreground location service + AppWidgetProvider |
| F-21 | COROS heart-rate ingestion | F | Partner API (if approved) or manual FIT import; see [07 §7](./07-telemetry-map-heart-rate.md) |
| F-22 | Reactions / E2EE stored messages / self-hosted tiles | F | Non-goals for now (two-way replies shipped — see F-04/F-08) |
| F-23 | Android home-screen widgets (any kind) | X | Dropped for now |
| F-24 | Native iOS app, App Store / TestFlight distribution | X | Never needed for this plan |
| F-25 | Public registration, multiple pairs, password login, email | X | Not a product goal |
| F-26 | Picture location toggle | V1 | Composer switch **Save location with this picture** (default ON): EXIF GPS from the photo if present, else the device's current location; OFF strips location data; if neither is available the picture is sent without a location (toast) |
| F-27 | **History**: Locket-style picture timeline + photo map | V1 | `/history` for both roles: square thumbnail tiles grouped by month ("December 2026"), tap → detail sheet; Map tab with a themed MapLibre + OpenFreeMap vector map, teardrop photo pins (tip = the picture's location, thumb in the head) + a horizontal rail for the **newest `historyMapLimit` located pictures** (default **30**, 1–100, Settings → History; footer says "newest X of Y located pictures" when capped); tap a pin or a card → detail sheet with an OSM link; `Load older`; `GET /api/v1/history/photos` |
| F-28 | Home **Latest** strip | V1 | The 3 newest messages of the shared thread sit at the top of Home (kind tile, sender, snippet, time, unread dot / Read-Sent receipt, location pin; tap → detail sheet, marks incoming as read); "All messages ↓" jumps to the full thread |
| F-29 | Live map **page** (no longer a tab), symmetric | V1 | `/map` "Live map" (eyebrow "live location") with a back link to Home, reached from the Home live-map preview and Settings → Sharing → "Open the live map"; a **MapLibre GL map on OpenFreeMap vector tiles reskinned to Sticker & Ink** (light/dark palette from the app tokens, no POI clutter, Noto Sans labels, ink-outlined butter/coral main roads, mint parks, sky water), **precise teardrop pins** (You sky, the other person coral; tip + ground dot exactly on the coordinate), accuracy circles, **both pins framed with ~15% padding on every side** (plus pin-head room on top), a legend, **Request update!**, and your own sharing card ("Sharing is on" + "Share now" / "Your location is off") for both people. Copy reviewed and kept short (no tracks, no filler) |

## 6. User stories & acceptance criteria

### US-1 — First person sets up the server and becomes user one (owner)
**Given** a fresh deployment with `.env` generated and nobody joined yet, **when** I open the app (it lands on `/join`), enter my name and device name and tap **Create account & get invite link**, **then** I am user one: a device + session are created, an HttpOnly cookie is stored, I land on **Home**, and I immediately see a **24-hour single-use invite link for user two** (Copy / Share) in the "Invite your person" card. `GET /auth/state` now reports `firstAccountAvailable: false`; a second `POST /auth/first-account` → `409 already_claimed`, so no second first account can ever be created. (`npm run invite -- --role owner` remains available as an admin bootstrap/recovery path.)

### US-2 — User two joins from their invite link
**Given** user one sent the 24-hour invite link from Home (or Settings → Devices), **when** the other person opens it (Safari on iPhone), enters their own name (optional) and device name and taps **Join**, **then** they are signed in and land on Home (status card, map preview, send tiles, shared thread); user one's Home drops the invite card on its next poll and toasts "{name} joined! 🎉". The install card walks them through **Share → Add to Home Screen → Open** (iOS) and the notifications notice asks for permission only from a tap. Their first invite is the **only** person invite for their account: once they join, Settings shows both accounts as locked and only device links remain.

### US-3 — Checking on each other (both people)
**Given** the other person has sharing on and a location sample exists, **when** I open Home, **then** the status card ("how they're doing") shows their name, presence ("Active now" / "Last seen 5 min ago"), their last known position with age ("Updated 4 min ago"), and their battery % (if shared and supported) as a full-width tile. (The heart-rate tile is hidden for now.) This card is for the other person for **both** people — the owner sees the partner's card and the partner sees the owner's. The "Open the live map" card on Home leads to the **Live map** page (`/map`), which shows a themed MapLibre GL + OpenFreeMap vector map with your own latest spot (sky) and the other person's latest shared spot (coral) — markers + accuracy circles only, no tracks/history — plus a **Request update!** button. There is no Map tab in the bottom navigation. If the other person paused sharing, their card reads "Sharing is paused" with no coordinates, battery or HR, the map omits their marker and the page says "{name} isn't sharing their location."

### US-4 — Silent note (partner → owner)
**Given** someone sends a silent note, **then** it is stored with `kind: silent`, **no push job is created**, nothing pops up on the other phone; when the recipient next opens/foregrounds the app or a visible-tab refresh fires, the message appears in the shared thread and their unread badge increments.

### US-5 — Regular notification (either direction)
**Given** someone sends a notify message with preview ON, **when** the other person's PWA is closed/locked, **then** a notification appears with the sender's name and text within typical push latency; tapping it opens/focuses `/?m=<seq>`, opens the message, marks the other person's messages up to it read (high-water mark), and it disappears from the recipient's unread count. With preview OFF the notification body is generic ("Sent you something") while the app still shows the full text. Sending the same `clientId` twice creates one message.

### US-6 — Picture (either direction)
**Given** someone picks a photo (camera or library) or takes one, optionally adds a caption, chooses preview, and chooses whether to keep its location, **when** they tap Send, **then** the image is downscaled on-device (≤ 2560 px long edge), uploaded, re-encoded server-side as WebP with metadata stripped, and a `picture` message referencing the media is created; the other person gets a push ("📷 Sent you a picture" or caption if preview ON), and the viewer loads the image only with a signed-in session. A stranger without a session gets 401/404. Max upload 12 MB; non-image or oversized files are rejected with readable errors.

### US-12 — Reciprocal thread + push both ways
**Given** both people are signed in, **when** either sends any message kind (quiet note, notify, picture, drawing), **then** both see it in the same Home thread (newest first, day-grouped) with the sender labelled "You" or the other person's name, the recipient sees an unread dot/pill and the "Read"/"Sent" receipt appears on the sender's copy once opened, and non-silent messages enqueue push jobs **only** for the recipient's subscriptions (partner → owner, owner → partner). Old `/inbox?m=<seq>` links redirect to `/?m=<seq>` and `/sent` redirects to `/`.

### US-13 — Picture location toggle
**Given** the composer's Picture tab, **when** **Save location with this picture** is ON and Send is tapped, **then** the app uses the GPS tags found in the original photo (hint "Found in the photo: 48.8500, 2.3500 — it will be saved with the picture."; `source: "exif"`, no accuracy) if present, otherwise asks the device for its current location (`source: "device"` with `accuracyM`, button "Finding location…"); if neither is available it sends the picture without a location and shows "Couldn't get your location — sending the picture without it." When the switch is OFF the hint reads "Location data is stripped from this picture.", no location lookup happens, and the message is stored with `location: null`. The saved location shows in the message detail and in History.

### US-14 — Picture History (timeline + map)
**Given** pictures have been sent by either person, **when** I open History (`/history`), **then** the Timeline tab shows square thumbnail tiles in a 3-column grid (4 columns from 520 px wide), grouped by month with headings like "December 2026" (Locket-style), newest first with "Load older" paging; each tile has a coral unread dot when it is an incoming unread picture and a small pin badge when a location was saved. Tapping a tile opens the picture detail sheet (full image, caption, location box with "From the photo's own GPS tags" / "From the sender's device location · ± N m", "Map ↗" OSM link, read state, Save image, Delete when allowed); opening an incoming unread picture marks the other person's messages up to it read. The Map tab shows a themed MapLibre + OpenFreeMap vector map with a teardrop photo pin (tip = the picture's location) for each of the newest `historyMapLimit` located pictures (default 30, 1–100 in Settings → History) and, under it, a horizontal rail of those same cards: tapping a pin highlights it and brings its card into view, tapping a card opens the detail sheet; when more located pictures exist than the limit, the footer reads "newest X of Y located pictures (change the limit in Settings)". Pictures sent with the toggle off or without location still appear in the timeline (without a pin badge or a card in the map rail).

### US-15 — Pair lock: invite each other once, then only add your own devices
**Given** both people have joined, **when** the owner opens Settings → Devices, **then** the partner block reads "<name> has joined — the partner account is locked." and there is no button to create another partner invite (the API answers `409 already_claimed` to any attempt, and the CLI refuses `--kind person` too). Either person can create a device link for **their own** account ("Create device link"); opening it shows "Add this device." with no name field, adds one device to the same account and leaves the display name unchanged (a `displayName` sent with a device link is ignored), and the API answers `403 forbidden` when either person tries to mint a device link for the other's account. Only one unused person invite exists per account at a time (creating a new one invalidates the old link). Settings → Devices lists the caller's own devices (the owner, as server admin, sees every device) and lets each person remove their own (the owner can remove any). A lost phone is recovered with a device link from another signed-in device of the same person, or from the server admin via CLI.

### US-16 — Logins never expire
**Given** a signed-in device, **when** it is used at any time in the future, **then** the session still works — sessions are ended only by "Sign out on this device", removing the device, or an admin revoke. The cookie (`__Host-session` in prod) is re-issued for 400 days (the browser maximum) whenever the session has not been used for a day, so in normal use it never lapses; a browser that clears cookies is re-enrolled with a device link.

### US-17 — Latest on Home + a calmer navigation
**Given** at least one message exists in the shared thread, **when** I open Home, **then** the 3 newest messages appear under a **Latest** heading directly below the header (above notices and the other person's status card), each showing sender, kind, snippet, time, unread dot or Read/Sent receipt, and a pin when a location was saved; tapping one opens the same detail sheet and marks incoming messages up to it read. "All messages ↓" scrolls to the full thread. The bottom navigation has three tabs for both roles — Home · History · Settings. The live location map is no longer a tab: it lives at `/map` ("Live map", with a Home back link), opened from the "Open the live map" card on Home and Settings → Sharing → "Open the live map".

### US-7 — Sharing controls (both people, own settings)
**Given** I'm on Settings → Sharing, **when** I toggle Location off, **then** my client stops sampling immediately, no further samples are sent, and the other person's view of me shows "Sharing is paused" with no position/battery/HR. When I turn it back on, the next sample arrives within the sampling interval (or immediately via "Share now"). "Delete location history" removes only my samples server-side (my epoch bumps; the other person's data and settings are untouched) and the other person's map loses my spot. Share battery is independently toggleable (the share-heart-rate switch is hidden in the UI for now, still on server-side); there is no track-history switch or window. This card is identical for both people and only ever edits the caller's own switches.

**Given** either person opens Settings → History, **when** they set **Photos on the map** to a number 1–100 and tap Save, **then** `PATCH /me { historyMapLimit }` updates only their own config and the History Map tab (pins, photo rail, tab badge and footer) shows at most that many of the newest located pictures — default 30. The timeline is not limited.

### US-8 — Foreground telemetry (both people)
**Given** my Location sharing is ON and my PWA is visible, **then** a sample is taken immediately on enabling/foregrounding (if older than the interval) and every 5 min after; samples are written to an IndexedDB outbox and flushed in batches under my own telemetry epoch; failed uploads retry with backoff; the server dedupes by `clientId`. When the tab is hidden or closed, sampling stops (this is expected v1 behaviour and is stated on the Live map/Settings screen). Heartbeat + battery (where the browser supports `getBattery()`) are posted every 60 s while visible by both people.

### US-9 — Install & notification recovery
**Given** push permission was denied or notifications don't arrive, **when** either person opens Help, **then** platform-specific steps are shown (Android: Chrome site settings → Notifications; iOS: must be installed to Home Screen, iOS 16.4+, Settings → Notifications → the web app). Either person can send a test notification from Settings, and Home shows a notice explaining what is missing (HTTPS, installed app, blocked, …).

### US-18 — Same experience for both people, gender-neutral copy
**Given** either person is signed in, **when** they compare Home, History, Live map and Settings with the other person's, **then** the screens and actions are the same: the other person's status card + live-map preview on Home, Latest, composer and thread; the same Sharing card (own switches), Notifications, Devices, History, Your name, Data & backups and Help & about sections; the same "Sharing is on / Share now" card, both-people latest-spot map and Request update! button on the Live map; and the same Delete control in every message/picture detail sheet. The Home status card reads "how they're doing" and all copy uses they/them/their (or the other person's display name) — no he/she/his/her/him anywhere in the UI.

### US-19 — Request update! (ask for a fresh spot)
**Given** I'm on the Live map, **when** I tap **Request update!**, **then** `POST /telemetry/request` pushes a notification to the other person's devices reading "Location request / *{my name} has requested a location update*". If their app is open and visible, it takes a fresh location fix + heartbeat right away (when their location sharing is on) and my map picks it up on the next 30 s poll (I also refresh once after 8 s); if their app is closed, tapping the notification opens it and the app samples immediately. The button shows "Sending…" then "Request sent" for 15 s; if they have notifications off I get "Couldn't send — {name} has notifications off.", and if push isn't set up on the server I get "Notifications are not set up on this server." The server rate-limits requests to 5 per minute per person.

### US-20 — Themed vector maps, precise pins, both pins in frame
**Given** either person opens the Live map, **then** the basemap is rendered from OpenFreeMap vector tiles in the app's own "Sticker & Ink" style (cream paper land, white/butter/coral ink-cased roads, mint parks, sky water in light mode; midnight-paper land and soft neon accents in dark mode, following `prefers-color-scheme`), navigation labels in Noto Sans, attribution shown, and the zoom control restyled as a sticker. The two people are precise teardrop pins whose tips land on a small ground dot at the exact coordinate, with accuracy circles around them. On first display the camera is fitted so **both pins are visible with ~15% padding on each side** (top padding is at least the pin height so the head is never clipped); if a pin appears later the map refits; the recenter button re-runs the same fit. The History Map tab uses the same themed map with photo pins (the picture thumbnail sits in the pin head, the tip is the spot) and frames the mapped pins with the same ~15% padding.

### US-21 — Interaction retention (last 200 text interactions, images forever)
**Given** the server runs with `MESSAGE_RETENTION_COUNT=200` (default), **when** a person sends more than 200 quiet notes/notifications in total, **then** only the newest 200 of those text interactions are kept — older ones are deleted on insert and by the hourly maintenance job — while every picture and drawing remains in the thread and History forever. Setting `MESSAGE_RETENTION_COUNT=0` keeps every interaction; changing it takes effect on restart (and for the hourly sweep).

### US-22 — Fresh install: first account = user one, then invite user two
**Given** a fresh install (or one just reset) where nobody has joined, **when** anyone opens the site, **then** `/join` shows "You're first. This is your account." with **Your name** and **Name this device**; submitting creates user one and returns a 24-hour single-use invite link for user two, shown on Home with Copy / Share. Home keeps a visible invite card (with a "New invite link" button that replaces the old unused link) until user two joins. If the first account already exists (or user two joined via a CLI link), `/auth/first-account` is refused with `409 already_claimed` and `/join` shows the usual invite-link screen.

### US-23 — Reset the install (backup, then start fresh)
**Given** an install with accounts, messages and pictures, **when** the owner opens Settings → Data & backups → **Reset install…**, types `RESET` and confirms (or the admin runs `npm run reset -- --yes` with the server stopped), **then** the whole data directory is moved into `${BACKUP_DIR}/reset-<stamp>/` (`data/app.db`, `data/uploads/`, `manifest.json` with old row counts) — never deleted — and a fresh install is bootstrapped: migrations applied, two unclaimed placeholder accounts, no devices/sessions/invites/messages/media. Every session is ended (other devices get `401` on their next call and return to `/join`), `.env` is untouched, and the next visitor sees "You're first. This is your account." again.

### US-10 — Retention & backups (owner)
**Given** the server runs, **then** location samples older than `LOCATION_RETENTION_DAYS` (30) are purged hourly; only the newest `MESSAGE_RETENTION_COUNT` (default 200) text interactions are kept, while pictures/drawings are saved forever; `npm run backup` produces a consistent SQLite backup plus uploads copy; the restore steps in the runbook reproduce a working server; and a **reset** (owner Settings → "Reset install…" or `npm run reset -- --yes`) moves the DB + uploads into a `reset-<stamp>/` backup set and returns the app to the fresh "You're first. This is your account." state with `.env` intact.

### US-11 — Drawing (stretch)
**Given** someone opens the Draw sheet, **when** they draw, erase, undo, pick a colour and tap Send, **then** the canvas exports a PNG/WebP and goes through the same media pipeline as a picture, producing a `drawing` message; the other person's notification says "✏️ Sent you a drawing".

## 7. Non-functional requirements

| Area | Requirement |
|---|---|
| Performance | API p95 < 200 ms on the origin for normal calls; first visit JS ≤ ~120 KB gzip (excluding the lazily-loaded MapLibre GL + style chunk ≈ 270 KB gzip and its worker asset); map routes lazy-load MapLibre GL + the bundled vector style; images served as WebP thumbnails in lists |
| Mobile UX | Mobile-first 360–430 px layouts, ≥ 44 px tap targets, safe-area insets for iOS standalone, dark and light themes following `prefers-color-scheme`, reduced-motion respected |
| Browser support | Both people get the same app on any modern browser: iPhone/iPad iOS/iPadOS **16.4+** Safari Home Screen web app (Web Push requirement), Android current Chrome, desktop Chromium/Firefox/Safari. Dev: desktop Chromium + WebKit |
| Accessibility | Target WCAG 2.2 AA: contrast, labels, focus states, keyboard-usable composer on desktop, status communicated by text not colour alone |
| Security | HTTPS only; HttpOnly session cookies; **pair-locked accounts** (each person joins once; then only same-account device links that never rename); **never-expiring sessions** that are revocable per device; strict role authorization on every endpoint; private media; CSP; rate limits ([08](./08-security-privacy.md)) |
| Privacy | No analytics, no third-party scripts/fonts; **OpenFreeMap vector tile/glyph requests (`tiles.openfreemap.org`) are the only third-party requests** when a map is opened (the style itself is bundled and reskinned by us); messages/location stay on the server; EXIF stripped from stored images; photo GPS is kept only when the per-picture toggle is ON (in `messages.photo_*`, never in push payloads); location retention default 30 days; text interactions capped at newest 200 (`MESSAGE_RETENTION_COUNT`), images kept forever |
| Reliability | SQLite WAL + nightly backup; push failures retried then surfaced; messages never depend on push delivery; app degrades to cached read-only data offline |
| Operability | Single process; env-var config validated at boot; `/api/v1/health`; structured logs without sensitive payloads; forward-only SQL migrations; one-command production install (`./install.sh`: Node check, `.env`, DB, build, systemd/launchd service; behind a Cloudflare Tunnel sample); one-command reset that always backs up first (CLI + owner Settings); CI (check + tests + build) |

## 8. Success criteria for v1

- Either person completes install + join in **under 2 minutes** without help beyond a link.
- A regular notification reaches the other person's **closed** PWA and opens the right message.
- A silent message produces **no** notification and shows up on next sync.
- A photo from either phone arrives as a downscaled WebP and is unreadable to anyone without a session; with the location toggle on it carries the photo's GPS (or the device location fallback), with it off it carries none, and it shows up in both people's History timeline and (when located) on the History map.
- Both people can send every message kind from Home, both see the same thread with per-user unread counts, and a non-silent message from either side wakes the other person's phone.
- The pair is locked: after both people have joined, no in-app or CLI path (without an explicit new person invite, which the server refuses) can create a second partner/owner account or rename someone through a device link; only same-account device links can be minted.
- Sessions never expire on their own — a session still resolves long after a former expiry date — while removing a device signs it out immediately.
- With either person's PWA open and sharing ON, the other person's status card and live map show last position, battery, presence and the last 24 h track; pausing or deleting clears that person's layer from the other's view; both people have the same sharing controls.
- Both people see the same Home status card ("how they're doing") and live-map preview, the same unified Settings sections, the same Live map layers/controls and the same delete controls; no UI copy uses he/she/his/her/him.
- A fresh install needs no terminal: the first account created at `/join` is user one and immediately offers a 24-hour invite link for user two; after both joined, no third account can be created by any path.
- Resetting the install moves the DB and uploads into a timestamped backup set and returns the app to the first-account screen; `.env` is unchanged.
- Lighthouse installability passes; the app shell loads offline.
- Server data is fully captured by one backup command; location rows older than the retention window are gone.

## 9. Out of scope (explicit non-goals for v1)

- Home-screen widgets of any kind, and any native mobile app
- 24/7 background location tracking, live continuous tracking, geofencing
- Automated COROS heart-rate sync
- End-to-end encryption of stored messages/media (server sees plaintext; TLS + disk + access control protect it)
- Voice notes, video, reactions, typing indicators (two-way messaging itself is **in** — see US-12)
- Multi-pair tenancy, sign-ups, password/email accounts, account recovery beyond re-invite
- App Store / TestFlight / Play Store distribution
- Offline message composition (only read-only cache + telemetry outbox)
- Location tracking of pictures other than the location the sender chose to save with a picture (no background photo-location history)

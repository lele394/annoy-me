# 05 — PWA Client

The PWA is the **only** client in v1: one SvelteKit app shared by both people, with the **same experience for both** — Home (Latest strip, the other person's status card + live-map preview, shared thread + composer), History (Locket-style timeline + photo map), Live map (both people's positions/tracks + your own sharing card) and Settings (Sharing · Notifications · Devices · Your name · Data & backups · Help & about). The only differences are server-admin affordances: the owner sees all devices/invites and gets the one-time partner invite while the partner has never joined. All UI copy is gender-neutral ("they/them/their" or the other person's display name). Everything below assumes the API in [04](./04-api-specification.md) and the data model in [03](./03-data-model.md).

**Sign-ins never expire** ([01 US-16](./01-product-scope.md)): the session cookie is re-issued by the server for 400 days whenever the app is opened after a day away; only "Sign out on this device", removing the device or an admin revoke ends a session. The device lists in Settings are where you sign a device out.

---

## 1. Routes & navigation

| Route | Access | Role | Purpose |
|---|---|---|---|
| `/` (`?m=<seq>`) | session (else redirect `/join`) | both | **Home**: header, "Invite your person" onboarding card while the other account is unclaimed, **Latest** (3 newest messages), notifications notice, install notice, the other person's status card + live-map preview, send tiles, shared message thread + detail sheet; `?m=<seq>` deep link from notifications |
| `/join` | public | — | Fresh install: **"You're first. This is your account."** setup form (name + device name → user one + 24 h invite link for user two). Otherwise: paste an invite link/code → `/join/<code>` |
| `/join/[code]` | public | — | Invite landing + redeem form. A **person invite** asks for an optional name + device name and says "You've got an invite."; a **device link** says "Add this device." (no name field). Shows clear errors for used/expired/claimed links |
| `/inbox` (`?m=<seq>`) | session | both | **Legacy redirect** → `/?m=<seq>` (or `/`) so old links/notifications still open the right message |
| `/sent` | session | both | **Legacy redirect** → `/` (Sent is merged into Home) |
| `/history` | session | both | **History**: every picture from both people — Timeline (square tiles, **day groups**, sliding window 50/25, Favorites filter, trip photos/videos merged in by default), Map (photo pins + horizontal photo rail → detail sheet) and **Trips** (trips list, New trip sheet; `?tab=timeline|map|trips`) |
| `/trips/[id]` | session | both | **Trip page**: name + kind + owner, map of geolocated trip photos grouped by spot (`TripMap`), "What happened" notes (editable by owner(s), unlimited), photo & video wall grouped by the day each item was taken (oldest/newest preference from Settings → History, sliding window 50/25), add photos & videos (multi-select / camera, EXIF-only location toggle, duplicate popup), edit sheet, delete photo/trip (owner(s) only) |
| `/map` | session | both | **Live map** page (not a tab; Home back link): themed vector map with latest spots only (You and the other person in each person's chosen accent colour; defaults sky/coral), Request update!, your own "Sharing is on / off" card — same for both people |
| `/settings` | session | both | One layout for both: Sharing (own switches), Notifications, Devices (invite your person while unclaimed + own device links; owner sees all devices, everyone sees their own), History (map limit, trip order, timeline window/step, include trips ON by default), Your name, **Your color** (presets + custom picker), Data & backups (+ owner-only **Reset install**), Version, Help & about, Sign out |
| `/help` | public | — | Install + notification troubleshooting for iOS Safari and Android Chrome |

Bottom navigation (inside the authenticated shell, safe-area aware, icons + labels) — **identical for both roles, three tabs**:

- `Home` (`/`, with the unread-count bubble) · `History` (`/history`) · `Settings` (`/settings`)

`/map` is reached from Home ("Open the live map" card) and from Settings → Sharing → "Open the live map"; while on `/map` the Home tab stays highlighted and the page has a "‹ Home" back link. There are no role redirects in the `(app)` layout. Unauthenticated `/` → `/join`, which asks `GET /auth/state`: on a fresh install it shows **"You're first. This is your account."** (create user one → 24 h invite link for user two kept in memory and shown on Home), otherwise the invite-link form ("You need an invite link"). After `/auth/first-account` or `POST /auth/redeem` the app boots `/me`, asks the service worker to register, and routes to `/`.

---

## 2. Screen specifications

### 2.1a `/join` — fresh install setup / paste a link

- Centred brand column above a `.card-pop` card. On mount: `GET /api/v1/auth/state`. While checking, the card shows a small spinner "Checking this install…".
NaN
- If the call returns `409 already_claimed` (someone else just created the first account), the card switches to the invite-link form with a butter notice: "This install already has its first account. Open your invite link or ask for a new one."
- **Existing install** (`false`, or the state call failed / offline): eyebrow "invite only", **"You need an invite link"**, paste field + Continue → `/join/<code>` (same extractor as before: full URL or bare code).

### 2.1 `/join/[code]` — invite landing
### 2.1 `/join/[code]` — invite landing

- Centred brand column (Pip → wordmark → tagline) above a `.card-pop` form card.
- On mount the page calls `GET /api/v1/auth/invite?code=…` to learn the link kind. If the code is expired/used/unknown (or an account is already claimed): Pip switches to `sleepy`, title "This invite won't work", friendly explanation + "Use another link".
- **Person invite** (first join, once ever): eyebrow "you're invited", title "You've got an invite.", copy "No account. No password. Pick a name for this device and you're in — there's only ever one of you." Fields: **Your name** (optional, 1–40 chars, sent as `displayName` — this is what the other person sees on notifications/Home; [13 DR-02](./13-design-review.md)), **Name this device** (prefilled "My iPhone" / "My phone" / "This device" by platform, editable), **Join** button (spinner + "Joining…" while submitting).
- **Device link** (adds a device to an existing account): eyebrow "you're already in", title "Add this device.", copy "This link adds this device to your account. It can't change your name or settings." Only **Name this device** is shown; **Add this device** submits without `displayName` (the server would ignore it anyway).
- Button reads "Checking link…" (disabled) while the preview call is in flight. `POST /auth/redeem` → cookie set → redirect `/`. `session.clear()` runs first so the new session boots cleanly.
- **After joining there is no blocking onboarding wizard.** The install hint and the notifications notice live on Home for **both** roles:
  - Home shows a dismissible "Keep me on your Home Screen" notice (iOS: Share → Add to Home Screen → Add; Android: "Install app" via the captured `beforeinstallprompt`, or browser menu hint) until the user taps *Later* (`partnerInstallAck` in IndexedDB — the key name is historical and now applies to both roles). On iPhone it explains that notifications need the Home Screen app instead of asking for permission in a Safari tab.
  - `PushNotice` on Home shows "Get a buzz when they message you → Turn on notifications" when permission is `default`, or the relevant readiness explanation (needs HTTPS / needs the installed app / iOS Home Screen / blocked / unsupported — §5).
- `/help` has the illustrated step-by-step for both platforms, and its platform tabs default to the detected device.

### 2.2 Home `/` — shared thread + composer (both roles)

Order top → bottom (single scroll, max-width 560 px centered on tablets/desktop):

1. **Header:** eyebrow "hey there", display title "annoy <other person's displayName>" (name in **their chosen accent colour** from `me.partner.accentColor`; default coral), Pip-face button top-right → `/settings`.
2. **Latest** (both roles, shown once there is at least one message): heading "Latest" + a quiet **All messages ↓** button that smooth-scrolls to the Messages section. Under it, the **3 newest messages** of the shared thread (same `MessageListItem` rows: kind tile, sender "You"/other name, kind, unread dot / Read-Sent receipt, clock time, snippet, map-pin marker for located incoming pictures). Tapping one opens the detail sheet and marks incoming messages up to it read (high-water mark). Sending a new message updates Latest immediately.
3. **Notifications notice** (`PushNotice`): the "Turn on notifications" card or a readiness explanation for this browser (hidden when permission is granted — Settings then shows "Notifications are on"). Both roles.
4. **Install notice** (if not standalone and not dismissed): see §2.1. Both roles.
5. **Status card — the other person** (component `StatusCard`, a `.card-pop`; shown for **both people**, fed by `GET /status` → `other`, already filtered by the other person's sharing): eyebrow "how they're doing" + their name preceded by a dot in their chosen accent colour + presence pill: mint "Active now" (pulsing dot) when `appState === 'foreground'` and `lastSeenAt ≤ 90 s`; otherwise a soft pill "Last seen 5 min ago" (ticking label updated client-side every 15–30 s; never "offline").
   - Last known spot row (map-pin tile in their accent colour): formatted coordinates + "Updated 4 min ago" (+ "± 250 m" when accuracy > 100 m), or "No location yet" — "It appears here once their app shares a position."
   - Dashed divider, then a full-width battery tile (butter battery icon) `78%` (+ ⚡ if charging); missing/unshared values show "—". **The heart-rate tile is hidden for now** ([13 DR-25](./13-design-review.md)); the API field still exists.
   - When their `locationEnabled === false`: the whole card becomes a "Sharing is paused" notice ("They're not sharing their location or status right now.") and location, battery and HR are hidden (the API already nulls them — [13 DR-04](./13-design-review.md)).
   - Loading skeleton while `/status` is pending; if it fails: sleepy Pip, "Can't check on them right now" (offline) / "Couldn't load their status".
6. **Live-map preview card (both people):** a sticker link card (no map library on this route): a 64×56 sky-soft doodle tile with a dotted route in your colour and dots in the other person's colour + butter, "Open the live map", subtitle "Updated 4 min ago" / "Sharing is paused" / "No location yet" / "See where you both are", chevron → `/map`. Keeps MapLibre GL + the vector styles off the home bundle.
7. **Send something** ("pick your weapon"): a 2×2 grid of sticker row-tiles for **both roles** — **Quiet note** (butter send icon, "no buzz"), **Notify** (coral bell, "buzz their phone"), **Picture** (sky image icon, "share a moment"), **Draw** (mint pencil icon, "doodle for them", gated by `config.drawingEnabled`). Each opens the composer on that tab.
8. **Messages** — the shared thread (both roles):
   - Heading "Messages" + coral `{n} new` pill when `unreadCount > 0` + "Mark all read" button (when online and unread > 0); subtitle "Everything you two send each other lands here." (offline: "Saved messages — reconnect to sync.").
   - Newest first, grouped by day (`TODAY`, `YESTERDAY`, date); each row is a `MessageListItem` (KindTile, a small dot in the sender's chosen colour before the sender name "You" or the other person, kind label, coral unread dot on incoming unread, clock time, snippet — caption or "Sent a picture"/"Sent a drawing"; your own messages show "Read" with a check or "Sent"; incoming located pictures show a small map-pin marker).
   - Tap a row → detail sheet (`MessageDetail`, title "Message"): image viewer (full variant), caption/body, location box when present, read-state pill ("Read 11:15 PM" / "Sent — not read yet" / "Unread"), preview pill, "Save image", and **Delete** — shown for **both people on every message** (either can delete any message in the shared thread). Opening an incoming unread message marks the other person's messages up to its `seq` read (high-water mark) optimistically and posts `POST /messages/read {upTo: seq}`.
   - Deep link `/?m=<seq>`: after initial sync, open the detail for `seq` (fetching `GET /messages/{seq}` if it's older than the loaded page), mark it read if incoming, then clean the URL with `replaceState`. The legacy `/inbox?m=<seq>` page redirects here.
   - "Load older" → `GET /messages?before=<oldest>&limit=50`. Empty state: sleepy Pip, "Nothing here yet" — "Send the first note — quiet, loud, a picture or a doodle — and it will show up here."
9. Footer: "made for two · self-hosted with love".

**"Invite your person" onboarding card** (top of Home, right under the header; only while `me.partner.claimed === false`, online): coral heart tile + eyebrow "one more step" + **"Invite your person"** + "You're in. Send this one-time link to your person so they can join and pick their own name. It's valid for 24 hours." Shows the newest fresh person link (`freshInvites`, from first-account setup or created here) in a butter `.card-pop-sm` box with **Copy link** / **Share…** (dev: URL rewritten to the LAN origin), "expires in N h", and the note that it is shown once and a new link replaces the old one; button **"Create 24-hour invite link"** / **"New invite link"** (`POST /invites { role: otherRole, kind: 'person', expiresInHours: 24 }`). While the account is unclaimed the 30 s poll also re-reads `/me`: when the other person joins, the card disappears, the fresh link is cleared and a toast says "{name} joined! 🎉". The header title reads "annoy your person" until then. **If the URL is no longer in memory** (reload) but `me.partner.invite` shows a live link, the card shows a dashed note instead of the link box: "**A link is already active** — it expires in N h. A link can only be shown once, so if you need to send it again, make a new one below." and the button reads "New invite link". **Invalidation popup:** Home reconciles the link it holds (`freshInvites`, person kind) and the last live invite it saw (`me.partner.invite`) on mount, on every `/me` refresh and — for the expiry clock — on the 15 s `nowMs` tick (a `$effect` clears the held link once `expiresAt` has passed). When the link the user held is no longer the live one (expired, or replaced by a newer link created elsewhere), Home opens a `Sheet` popup: title **"Your invite link expired"** ("The 24-hour link you made for your person has run out and they haven't joined yet. Make a new link and send it to them.") or **"Your invite link was replaced"** ("A newer invite link was created for your person, so the old one no longer works. Make a new link if you need to send it again — only the newest link works."), with **Create a new 24-hour link** (primary; creates a link, closes the popup, the URL appears in the card), **Not now** (dismiss), and the footnote "Only the newest link works, and a link can only be shown once." Each dead link pops at most once (keyed by id). Replacing a link on purpose from this app (card button, Settings) marks the old id as superseded in `freshInvites`, so it never triggers the "replaced" popup. While the popup is open or the link is being recreated the sheet's buttons follow `creatingInvite`. The popup is independent of the card's own button (which stays "New invite link" whenever a live link exists).

Refresh: Home syncs messages on mount, on visibility → visible, on `online`, on SW `push-received`, and every 30 s while visible (`after=lastSeq` live sync loop, `GET /messages?limit=50` for the first page); both people also poll `GET /status` on mount, on visibility/online and every 30 s while visible for the other person's status card and live-map preview (`unreadCount` comes from `/messages`). While a request is in flight, don't stack timers; abort on hide. Offline: the cached `messages_cache` renders read-only with a banner (sending/deleting/marking read disabled); Latest hides only while the initial load is pending, otherwise it mirrors the cached thread.

### 2.3 Composer sheet

Bottom sheet, full-height on small phones, with four segmented sticker tabs (short labels so they fit one row): **Quiet · Notify · Picture · Draw**. Available to **both roles** from Home's send tiles. Tab state and draft text live in memory, so they survive accidental dismissal while the app stays open (drafts and the canvas are not persisted across reloads in v0.1.0; the canvas clears after a successful send). The lock-screen preview uses the signed-in sender's real display name.

| Tab | Fields | Behaviour |
|---|---|---|
| Quiet (`silent`) | Textarea (autogrow, 2000 max, counter from 1800), Send | Note: "Arrives quietly — no notification." Optimistic "sending" state; on success toast "Sent quietly 🤫" + sheet closes + thread refreshes |
| Notify (`notify`) | Textarea, switch **Show text in notification** (default ON → `preview: true`) | Hint: "Buzzes their phone." Preview box "ON THEIR LOCK SCREEN": "<sender> · <text / Sent you something 🙃>" (preview off shows "Annoy Me · Sent you something 🙃") |
| Picture (`picture`) | Empty state: "Pick a picture to send" ("Private to the two of you · max 12 MB · you choose what happens to its location below") with **Choose photo** (`accept="image/*"`, no `capture` so both camera and library appear on iOS) and **Take photo** (`capture="environment"`). After choosing: preview ("Preparing…" overlay), **Choose again** / **Retake**, optional caption (500 max), switch **Show caption in notification** (default ON → caption shown if present, else "📷 Sent you a picture"), and the location block: switch **Save location with this picture** (default ON) + dynamic hint (see below); Send | The original file's EXIF GPS is read with `exifr` (`import('exifr')` → `gps(file)`, dynamic import so it stays out of the initial bundle) **before** the canvas downscale strips metadata. On Send with the toggle ON: if EXIF GPS exists → `location = { lat, lon, accuracyM: null, source: 'exif' }`; otherwise ask the device (`navigator.geolocation.getCurrentPosition`, high accuracy, 8 s timeout, `maximumAge: 60_000`) → `{ lat, lon, accuracyM, source: 'device' }`; if that fails or geolocation is unavailable → show toast "Couldn't get your location — sending the picture without it." and send without `location`. With the toggle OFF nothing is read or stored ("Location data is stripped from this picture."). Then: downscale (see §7) → `POST /media` → `POST /messages` with `mediaId`, caption, preview and optional `location`. Progress states: "Preparing photo…", "Finding location…" (button label), "Uploading…", "Sending…". Toggling the location switch resets `pendingClientId` so a retry becomes a fresh message. On failure keep the draft and offer Retry. **Duplicate picture:** if `POST /media` answers `409 duplicate_media`, the composer stays open and a popup `Sheet` **"Duplicate picture"** shows "1 duplicate image found and skipped" + "Already uploaded by Léo / Gem / you." (`duplicate_uploader` details) + OK |
| Draw (`drawing`) | `DrawingCanvas` component (square, aspect 1:1): Paper/Night background toggle, 7 colour swatches (ink, coral, butter, mint, sky, cherry, white), Eraser, Undo, Clear, optional caption, "Show caption in notification" switch, Send | Pointer events with capture (`touch-action: none`); strokes stored in a 1000-unit logical space; eraser paints the current background colour; background switches repaint existing strokes in the new background colour; overlay hint uses fixed colours (dark ink on Paper, white on Night) because the canvas is white/black in both themes. Send exports a 1024×1024 PNG → `POST /media` → `POST /messages {kind:'drawing', mediaId, preview, body?}` → toast "Doodle sent ✏️", canvas cleared. Changing the drawing resets the idempotency `clientId`/uploaded media so a new doodle is a new message. Drawings never carry a location |

**Picture location hints** (under the switch):
- Toggle OFF → "Location data is stripped from this picture."
- Toggle ON + EXIF GPS found → "Found in the photo: 48.8500, 2.3500 — it will be saved with the picture."
- Toggle ON, no EXIF, geolocation available → "No location in the photo — your current location will be used when you send."
- Toggle ON, no EXIF, no geolocation API → "No location in the photo, and this device can't share its location here — it will be sent without a location."

Rules:
- Disable Send when invalid (empty text for silent/notify, no image for picture, request in flight).
- Generate `clientId = crypto.randomUUID()` once per send attempt and reuse it on retries (idempotent).
- Errors map to inline messages (rate-limited: "Slow down a little — try again in 30 s"; upload too large: "That image is too large"; offline: "You're offline — try again when connected"). Outbox for messages is **not** in v1.
- After success: update in-memory message list, clear draft, close sheet, show toast, `navigator.vibrate?.(10)` (Android only).

### 2.4 Legacy redirects — `/inbox` and `/sent`

Inbox and Sent were merged into the shared **Home** thread (§2.2) when messaging became reciprocal. The old routes remain only as thin redirect pages (showing "Opening your messages…" briefly):

- `/inbox?m=<seq>` → `/?m=<seq>` (preserving the deep link); `/inbox` → `/`.
- `/sent` → `/`.

Old service-worker notifications and bookmarked links therefore still open the right message on Home.

### 2.5 `/map` — Live map (page, not a tab; latest spots only)

- Page title "Live map" (browser title "Live map · Annoy Me"), eyebrow "live location", "‹ Home" back link; the bottom dock stays visible with Home highlighted. Reached from the "Open the live map" card on Home and Settings → Sharing → "Open the live map".
- **Same page for both people.** Presence pill for the other person (when they share), then one short sentence: "{name}'s last spot: 48.8600, 2.3600 · 20 min ago" / "{name} isn't sharing their location." (their Location sharing is off) / "No location from {name} yet."
- **Themed vector map:** `MapView` dynamically imports `#lib/client/map/mapkit.ts` on mount (never in the initial bundle) — MapLibre GL JS 6 + the bundled "Sticker & Ink" style (`style-light.json` / `style-dark.json`, generated by `scripts/build-map-style.mjs`; OpenFreeMap vector tiles + glyphs over `https://tiles.openfreemap.org`). The style follows `prefers-color-scheme` (`watchColorScheme` → `setStyle`); attribution (`OpenFreeMap © OpenMapTiles Data from OpenStreetMap`) sits bottom-left, the restyled zoom control bottom-right; MapLibre's worker is a Vite `?url` asset wired with `setWorkerUrl` (CSP `worker-src 'self'`, `connect-src https://tiles.openfreemap.org`). `MapView` takes `layers` and draws **markers only** — no tracks/history: **You** (sky) from `status.self.location` and **{otherName}** (coral) from `status.other.location`. Each marker is a precise **teardrop pin** (44×56 SVG, ink outline, hard sticker shadow, tip at the bottom centre → `Marker({ anchor: 'bottom' })`) landing on a small **ground dot** (`Marker({ anchor: 'center' })`) at the exact coordinate; the accuracy circle is a 72-point GeoJSON polygon in an `accuracy` source/fill/line layer (re-added after every style load). **Initial framing:** `fitMapPadded` calls `fitBounds` with **15% padding on every side** plus top headroom for the pin head (`max(15% height, pin height + 10 px)`) and `maxZoom: 15` (a single pin is centred at z15); it refits when the `fitKey` changes or a pin that wasn't on the map before appears, so both pins are always visible without hugging the frame. Recenter re-runs the same fit (animated). No markers → overlay "No positions yet."; loading skeleton; error with no data → "Couldn't load the map" + Try again; the page footer credits OpenFreeMap.
- **Legend:** two ghost pills — "You · 2 min ago / off / no spot yet" (sky dot) and "{name} · 1 min ago / off / no spot yet" (coral dot).
- **Request update!** (both people): a compact row under the legend — "Sends {name} a notification to share a fresh spot." + sky button **Request update!** (`POST /telemetry/request`). On success: toast "Request sent", the button becomes "Request sent" (disabled) for 15 s and the page refreshes once after 8 s; when the push arrives the other app samples immediately (if open and visible) or when they tap the notification to open it. Their side has no notifications on → toast "Couldn't send — {name} has notifications off."; push not configured → "Notifications are not set up on this server."; rate limit 5/min → standard 429 message.
- **Your sharing card (both people, under the map):** when `self.sharing.locationEnabled` — "Sharing is on", "Updates every 5 min while this app is open. {name} can see your location.", **Share now** (immediate fix), short geolocation hint when blocked/unavailable/timeout/error, and "Only while this app is open · N spots in the last 24 h · M waiting to upload." When paused — butter pause tile "Your location is off" / "{name} can't see your location. Turn it on in Settings → Sharing to share again." Link "Sharing settings" → `/settings`.
- **Refresh:** `GET /status` on mount, on visibility/online and every 30 s while visible (plus the one-off 8 s refresh after a request); `telemetry.applyExternalSharing(self.sharing)` keeps this device in sync. Footer: "Map data © OpenStreetMap contributors. Locations refresh only while each person's app is open."
- Location data stays in memory only; never written to IndexedDB/localStorage.

### 2.6 `/settings` — one layout for both people

Header: eyebrow "the controls", title **Settings**, Pip icon (no "his side"/"her side" pill). The same **nine cards** in the same order for both people; the server scopes device/invite lists (owner as server admin sees all devices/invites, everyone else sees their own):

1. **Sharing** — the caller's own switches, identical for both: Location sharing (master; "Off = nothing is collected or shared."), Share battery ("Shown on {otherName}'s status card.") — Share heart rate stays server-side, hidden in the UI; state pill "Sharing active"/"Paused"; "Updated X ago"; **Delete location history** (danger, confirm: "Delete your location history? {otherName} won't see your spots anymore." — deletes only your samples and bumps only your epoch); link "Open the live map" → `/map`. Each change `PATCH /settings/sharing` (own row only). No track-history switch or window (live-map tracks were dropped).
2. **Notifications** — same intro for both ("Turn this on to get a buzz when {otherName} sends you something. Quiet notes never buzz. On iPhone, add the app to your Home Screen first.") + `PushControls` (turn on / "Notifications are on for this device" + **Send test** / readiness notices — §5; `onchanged` refreshes the device list).
3. **Devices** — intro "Only the two of you, ever. Each person joins once; after that, links can only add a device to your own account — they never change a name or settings." While the other account has never joined (`me.partner.claimed === false`, either role): a coral block **"Invite your person"** + **Create invite link** (`POST /invites { role: otherRole, kind: 'person', expiresInHours: 24 }`, 24 h); after the claim a dashed note "**{name} has joined — both accounts are locked. Nobody can create another account on this install.**" Then the device list from `GET /devices` (platform icon tile in that person's accent colour, name, owner/other tag, "this device", last seen, push health pill "Notifications on / No push here / Push failing: …"; owner sees all devices, everyone sees their own; trash button with confirm — removing this device signs out), **Add a device to your account** block (one-time **Create device link**, never renames or changes settings), the fresh link card (Copy / Share, shown once, expires in N h), and the last ≤ 5 invites with labels "Your device link / Their device link / Invite for your person" and status. The fresh link is shared app-wide through `freshInvites` (Home + Settings).
4. **History** — "Photos on the map (1–100)" — number input + **Save**; helper "Only the newest photos with a location appear as pins on the History map." Saves `PATCH /me { historyMapLimit }` (only your own config; toast "Saved"). Below it, **"Order photos in trips"**: helper "Days on a trip's photo wall, and the photos inside each day. Photos are grouped by the day they were taken (from each image's own date)." and a two-button sticker choice **Oldest first** (default) / **Newest first** (`role="group"`, `aria-pressed`; auto-saves `PATCH /me { tripPhotoOrder }`, updates `session.me`, toasts "Trip photos: oldest first" / "Trip photos: newest first"). Then **"Include trips in the timeline"** — helper "Also show the photos and videos you added to trips in the History timeline, grouped by the day they were taken. On by default." + a coral `Switch` (`aria-label="Include trip photos & videos in the timeline"`, **default on**; saves `PATCH /me { includeTripMediaInTimeline }`, updates `session.me`, toasts "Trip photos & videos will show in the timeline" / "Trip photos & videos hidden from the timeline"). Below it, a two-column **timeline window** block: **"Images loaded at once (10–200)"** (number input, default 50, `PATCH /me { timelineWindow }`) and **"Load / unload per scroll (5–100)"** (number input, default 25, `PATCH /me { timelineStep }`), each with helper copy and its own Save button (invalid values → error toast "Pick a number from 10 to 200." / "Pick a number from 5 to 100.").
5. **Your name** — `PATCH /me { displayName }`; label "Shown to {otherName} and on their notifications".
6. **Your color** — the person's own accent colour: intro "The colour that shows up as you — your status card, your map pin, your messages and trip uploader dots. {otherName} sees it too."; header swatch showing the current choice; **8 preset swatches** (Sky, Coral, Mint, Butter, Lavender, Rose, Teal, Orange; each a `button` with `aria-pressed`, label "Use Lavender (#b18cff)", ink text on the colour, check icon when active; tapping saves immediately) and a **Custom color** form (native `<input type="color">` + monospace hex readout + Save; submits `PATCH /me { accentColor }`). Saving updates `session.me` (toast "Your color was saved") so the greeting/status card/map pins/dots refresh at once; the other person picks it up on their next `/me` poll (Home/Map every 30 s, History/Settings on load).
7. **Data & backups** — the same neutral note for both: location spots auto-delete after the retention window (30 days by default); pictures and messages stay until either of you deletes them; backups run on the server with `npm run backup` (deleted data can linger in old backups up to ~4 weeks); everything lives on your server (one SQLite file + uploads folder). **Owner only — "Start over":** copy explaining the reset + danger button **Reset install…** → `Sheet` titled "Reset this install?" with the explanation (DB + pictures moved to a timestamped backup folder, fresh install with no accounts, both signed out everywhere, `.env` unchanged), a field **"Type RESET to confirm"**, Cancel / **Reset install** (disabled until the text is exactly `RESET`). Confirm → `POST /admin/reset { confirm: "RESET" }` → stop telemetry, clear fresh link + session + local data → toast "Install reset — old data saved in {backupPath}" → `/join` (which shows the first-account setup again). Errors stay in the sheet.
8. **Version** — what is running, side by side, so an update can be checked from the phone: **This app · on this device** (`APP_BUILD`, baked in at build time: "v{version} · {short commit}", the commit subject, "Built with uncommitted local changes" when built dirty) and **Server · running build** from `GET /api/v1/version` ("v{version} · {commit}", subject, "Built {date}"). Status pill: **"Up to date"** (mint) when `version.running.buildId === APP_BUILD.buildId`, **"New version on the server"** (coral) when they differ, or **"Server needs a rebuild"** (butter) when the running build is behind the repo checkout (`rebuildNeeded`). Server build differs → butter card "A newer version is on the server" ("This app is running {this}, the server is on {that}. Reload to pick up the new version (your session stays signed in).") + **Reload to update**, and the app-wide "A new version is ready" banner is raised too. Checkout ahead of the running build → cherry card "The server checkout is ahead of its running build" (repo checkout commit + subject vs running build, and `git pull && ./install.sh`). No git checkout on the server → quiet note "Server checkout: not checked…". Polls `/api/v1/version` every 20 s while the page is visible and on `online`. Footer note: "The version bumps automatically with every commit (pre-commit git hook, `npm run hooks:install`); the short commit hash and subject are added at build time. The app checks the server build while it is open and offers Reload when it changes."
9. **Help & about** — "Install & notification help" → `/help`, "Live map & sharing status" → `/map`, row "Annoy Me" / "made for two" (the version lives in its own card now).

Both people end with **Sign out on this device** (`POST /auth/logout`, clears local caches) and the note "Signing out ends this device's session. To come back, open a device link from another signed-in device (or ask the server admin for one)."

The push UI is two shared components: `PushNotice.svelte` (Home card for both roles: enable button or readiness explanation) and `PushControls.svelte` (Settings: on/off state, Send test, "I've installed it" / "Check again"; optional `onchanged` callback so the device list refreshes after a test).

### 2.7 `/history` — picture & drawing timeline + photo map (both roles)

Every **picture and drawing** message from either person, from `GET /api/v1/history/photos?limit=<timelineWindow>` (notes and notifications are not included; default 50), plus — when the caller's **Settings → History → "Include trips in the timeline"** (`Me.config.includeTripMediaInTimeline`, **on by default**) is on — trip **photos and videos** from `GET /api/v1/history/trips?limit=<timelineWindow>`. Both streams are merged into one list sorted newest first (messages by send time, trip items by `takenAt ?? createdAt`) and grouped by local calendar day. Header: eyebrow "your memory wall", title **History**, soft pill "{n} memories" (`+` while more exist; counts the loaded items), sentence "Every picture and doodle you send each other, grouped by day — pictures with a saved location are pinned on a map too." or, with trips included, "Every picture and doodle you send each other — plus the photos and videos from your trips — grouped by day. Pictures with a saved location are pinned on a map too."

- **View switch** — three sticker tabs in a `role="tablist"`: **Timeline**, **Map** (small count of mapped pictures when > 0) and **Trips** (count pill once loaded; see §2.7a). `?tab=map` / `?tab=trips` opens that tab directly.
- **Timeline (Locket-style grid)** — newest first, **grouped by local calendar day** via `groupByDay(visibleTiles, tile => tile.date, nowMs)` (`src/lib/shared/day-group.ts`, labels from `tripDayLabel`: **"Today"**, **"Yesterday"**, **"Sat, Dec 5"**, with the year when it differs; unusable dates → "Unknown date"). Each day is a CSS grid of **square photo tiles**: 3 columns on phones, 4 columns from 520 px. A tile is an `aspect-square` button with `data-timeline-key` showing the 72-px-level thumbnail cropped with `object-cover` (`media.thumbUrl`), 2 px ink border, 16 px radius, 2 px offset shadow and press physics; overlays: a coral unread dot (top-right) when the item is incoming and `readAt === null`, a **coral heart badge** (top-left) on hearted items (`favorite`), a small map-pin badge (bottom-left) when `location !== null`, or a mint **pencil badge** (bottom-left) on drawings (which never carry a location). With trip media included, trip tiles sit in the same day grid on the day they were taken (thumb/poster image, play badge for videos, heart badge when favorited, pin badge when the trip photo has its own EXIF GPS); tapping one opens the **trip-media sheet** (title "Photo" or "Video", trip title + "from trip · Duo/Personal · added by …", "Taken …" or "Date unknown", full image or `<video controls playsinline poster>`, Saved location box when present, **Favorite/Favorited**, **Save image/Save video**, **Open trip** → `/trips/{tripId}`). **Sliding window:** at most `Me.config.timelineWindow` tiles are rendered at once (default **50**, 10–200). When the loaded metadata ends at the window's end and more exists on the server, scrolling to the bottom fetches the next `timelineStep` (default **25**, 5–100) items from each active stream (`GET /history/photos?before=<oldest seq>&limit=<step>` and `GET /history/trips?before=<cursor>&limit=<step>`, or their `favorite=1` variants), then shifts the window forward by `step`: the next `step` tiles enter at the bottom and the top `step` leave the DOM (unloaded). Scrolling back to the top shifts the window the other way (previous `step` tiles return at the top, the bottom `step` unload). The page anchors the first visible tile (`data-timeline-key`) and restores its viewport position after each shift, so the page does not jump; a scroll-direction arming rule stops one gesture from cascading several pages. While the list is larger than the window a status line reads "Showing {start}–{end} of {n}{+} · scroll for the next {step} (the top {step} unload)"; a fallback **Show older** button under the grid calls the same step for keyboard users. Kinds of popups/sheets opening pause window shifts. **Drawings appear on the timeline exactly like pictures** — same square tiles, day groups, unread dots, windowed paging and detail sheet (`MessageDetail` in a sheet titled "Picture", or **"Doodle"** for drawings): framed image (WebP derivative from `fullUrl`), caption, **Saved location** box for located pictures (coordinates, "From the photo's own GPS tags" or "From the sender's device location · ± N m", and a **Map ↗** link to OpenStreetMap in a new tab), read-state pill, "Save image" (downloads `originalUrl` — the stored JPEG as `.jpg`, legacy WebP as `.webp`), and **Delete** when allowed (confirm "Delete this picture for good?"). Opening an incoming unread item marks the other person's messages up to its `seq` read. Accessible label per tile: `Picture from you/Sam on Today at 11:15 PM` (or `Doodle from …` for drawings; day label instead of month), plus ` · favorite` when hearted; trip tiles: `Photo|Video from trip {title}, taken {day}`. The trip-media sheet Save link also downloads `originalUrl` (JPEG or video). **Hearts:** the detail sheet (`MessageDetail`, used from Home and History) shows a **Favorite / Favorited** heart button (`aria-pressed`; coral when active) for pictures and drawings; clicking calls `PATCH /api/v1/messages/{seq}/favorite` and updates the lists/open sheet (shared pair state — either person can heart/unheart). A trip photo/video is hearted the same way from its trip sheet (Trip page or timeline) via `PATCH /api/v1/trips/{id}/images/{imageId}/favorite`. Offline → toast "You're offline — favorites need a connection."
- **Favorites filter** — above the day grid (when there is anything to show, or while active): a heart button **Favorites** (`aria-pressed`; active label **Showing favorites** + helper "Hearted pictures, doodles, trip photos & videos"). Turning it on resets the window and fetches separate server-filtered `favorite=1` streams: `GET /api/v1/history/photos?limit=<timelineWindow>&favorite=1` and (with trips included) `GET /api/v1/history/trips?limit=<timelineWindow>&favorite=1` — separate from the unfiltered lists so the Map tab keeps using the full list. Scrolling/Show older pages within the filter (`?favorite=1&before=…` for both streams), the 30 s sync refreshes the active lists, and the empty state is **"No favorites yet"** ("Tap Favorite on a picture, video or doodle and it will show up here." + **Show all memories**). Offline filters the cached messages locally. Hearting/unhearting updates both the unfiltered and favorite lists (an unhearted item leaves the filtered view; the open sheet stays until closed).
- **Map** — `PhotoMap` (same MapLibre GL + OpenFreeMap themed vector map via `mapkit.ts`, loaded dynamically here and never in the initial bundle): **precise photo pins** — `.photo-pin`, a 52×64 teardrop anchored by its tip (`anchor: 'bottom'`) on the picture's coordinate, ink outline + hard shadow, the 30 px circular thumbnail (`media.thumbUrl`) sitting in the pin head; the selected pin gets a coral outline and scales up from the tip (so the pointed location never moves). One pin for each of the **newest `historyMapLimit` pictures with `location !== null`** (Settings → History; default 30, 1–100) and a **horizontal photo rail** of those same located pictures (snap-scroll cards, 152 px wide: thumb 4:3, "You/Sam · just now", caption, coordinates). The map is 56 dvh (max 600 / min 340 px); initial fit and the fit-all button use `fitMapPadded` with **15% padding each side**, top headroom for the 64 px pin head and `maxZoom: 14` (one pin → z14); the fit re-runs when the mapped set of seqs changes. Hint "Tap a pin or a picture to open it." Tapping a pin highlights it and calls `scrollIntoView` on its rail card; tapping a rail card opens the detail sheet. The Map tab badge shows the mapped count (`min(located, limit)`). Footer: "Map data © OpenStreetMap contributors · Tiles by OpenFreeMap · X of Y pictures have a location", or when capped "… newest X of Y located pictures (change the limit in Settings)". The Timeline is not limited in total and still lists every picture (through its window). Opening the Map tab tops the message list up to the newest 100 items (`?before=<oldest>&limit=100`) so the map has the same pool as before.
- **States** — loading skeletons; error card "Couldn't load the history" + **Try again**; empty timeline "Nothing here yet" (wink Pip, "Send a picture or a doodle from Home and it will live here — with its location, if you keep it." — or, with trips included, "Send a picture or a doodle from Home — or add photos and videos to a trip — and it will live here." — button "Send a picture"); favorites filter with nothing hearted → "No favorites yet"; Map tab with no pictures at all → "No pictures yet"; map with pictures but none located → "No locations saved yet" (sleepy Pip, explains the "Save location with this picture" switch). The map footer counts **pictures only** ("1 of 2 pictures have a location" — drawings are not counted). Changing the limit in Settings updates the map, rail, badge and footer on the next visit/sync.
- **Refresh & offline** — initial load fetches `limit=<timelineWindow>` from each active stream (plus `/me` so the other person's name/colour stays fresh), then a 30 s visible-tab sync refreshes the newest page of each active stream (`limit=<timelineWindow>`, keeping older loaded pages, re-anchoring the window on the first visible tile and re-matching the open detail/selection); on `online` it resyncs. Offline (or read-only session): falls back to the cached `messages_cache` filtered to `kind === 'picture' || kind === 'drawing'`, banner stays in the app shell, deleting/marking read disabled.

Picture locations shown here are **message data**, not telemetry: they are not affected by either person's sharing switches or "Delete location history"; a picture's location disappears only when that picture message is deleted. The map is capped to the newest `historyMapLimit` (default 30) located pictures — see §2.7.

### 2.7a Trips (History → **Trips** tab + `/trips/[id]`)

- **Tab:** History has three sticker tabs — **Timeline**, **Map**, **Trips** (suitcase icon, count pill). `?tab=trips|map` opens that tab directly. Header pill reads "{n} trips" on the Trips tab and the subtitle becomes "Trips you've taken — on your own or together — each with its own photo & video wall, notes and map." Intro row: "Create a trip for a getaway or a day out. Add photos and videos — photos with a location light up on the trip's map." + coral **New trip** button.
- **List** (`GET /api/v1/trips`, polled every 30 s while the tab is visible): **ordered chronologically — newest on top, oldest at the bottom** — by the date each trip's latest item was taken (`lastTakenAt`; trips with no dated items fall back to when they were created). Cards: a 92 px cover tile (newest item, or suitcase icon when empty; item-count badge bottom-right), title, kind pill (**Duo** coral `users` / **Personal** sky `user`), a soft **time-window pill** (`clock` icon + `tripTimeWindow(firstTakenAt, lastTakenAt)`: "MM/YY - MM/YY" when the first and last dated items span more than one month, otherwise "MM/YY"; hidden when the trip has no dated item, items without a date never widen it), the meta line "by you / by {name} · {mediaCountLabel} · M on the map", a 2-line notes preview ("No notes yet." when empty) and a chevron. Empty state: happy Pip, "No trips yet", the intro copy, **Create a trip**. Error: sleepy Pip + Try again; offline shows "You're offline — trips need a connection."
- **New trip sheet:** "Trip name" (1–80), "Who's it for?" two radio cards — **Personal** ("Just yours — only you can add photos and edit it.") and **Duo** ("Both of you can add photos and edit it."), "What happened? (optional — you can edit it later)" textarea (no maxlength), **Create trip** → `POST /api/v1/trips` → toast "Trip created" → `/trips/<id>`.
- **Trip page** (`/trips/[id]`): back link "‹ Trips" → `/history?tab=trips`; eyebrow "duo trip" / "personal trip"; title (30 px) with a pencil button for owners; pills Duo/Personal, "{n} photos" or the natural mixed label from `mediaCountLabel(imageCount, videoCount)` ("1 photo · 2 videos", "2 videos", "3 photos"), and a **time-window pill** (`clock` icon + `tripTimeWindow(firstTakenAt, lastTakenAt)` — e.g. "07/26 - 09/26" when the first → last dated item spans more than one month, "08/25" when all dated items fall in one month, or just one date; `aria-label="Trip time window: …"`; hidden when no item has a date; undated items never widen it); "made by you / by {name} · Dec 26, 2026". Loads `GET /api/v1/trips/{id}` and refreshes on mount, visibility/online and every 30 s while visible; 404 → "Trip not found" card with a link back; open sheets stay in sync with refreshes.
- **Map** (when at least one photo has a location): `TripMap` (320 px high) shows every geolocated photo; photos within ~40 m of each other are grouped into one pin (`clusterTripImages`): a single photo uses the photo pin, a group uses a butter teardrop with the newest taken thumb (by `takenAt`, else upload time) and a coral **count badge**. Tap a single pin → the photo sheet; tap a group pin → the **"Photos here"** sheet (grid of that group's thumbs → photo sheet). Fit shows all pins (~15 % padding, pin-head headroom); recenter button top-right. Footer: "Map data © OpenStreetMap contributors · Tiles by OpenFreeMap · N of M items on the map". **Items without a geo-tag are never pinned — videos never have one** (browsers cannot read video GPS): when some items lack a location, a dashed pill under the map reads "**{n} image(s) with no geo-tag**"; when none are located, the map is replaced by a dashed card with the same heading + "Pins come only from each photo's own GPS info, never from where you are when uploading — and videos don't carry a usable geo-tag — so there's nothing on the map." The note is not rendered when every item has a geo-tag.
- **Notes card ("What happened"):** read-only text with line breaks preserved; owners get an **Edit** button opening the "Edit trip" sheet (name + notes; textarea has **no maxlength**; "No length limit — write as much as you like."). Non-owners on a personal trip see a lock note: "This is a personal trip — only {name} can edit it or add photos." The header pencil opens the same sheet.
- **Photos & videos:** heading "Photos & videos" + a line saying who can add ("Both of you can add photos and videos to this duo trip." / "Only you can add photos and videos to this personal trip." / "Personal trip — only {name} can add photos and videos."). Owners get **Add photos & videos** (hidden `<input type=file accept="image/*,video/*" multiple>`) and **Take photo** (`accept="image/*,video/*"`, `capture="environment"`) buttons, a **"Save location with these photos"** switch (default ON; "From each photo's own GPS tags when the file has them — never your current location. Videos stay off the map. Off = no location saved.") and a progress line "Adding 2 of 5… keep this screen open." **Every item keeps its own metadata, never the user's current location or time.** *Photos:* before the canvas downscale strips metadata, `readTripImageMeta(file)` (`readExifMeta` via `exifr.parse` → GPS tags + `DateTimeOriginal` → `CreateDate` → `DateTimeDigitized` → `ModifyDate`; if there is no EXIF date, the file's own `lastModified` date is used when plausible; otherwise the date stays unknown) reads the file; `downscaleImage` → `POST /api/v1/media` (field `file`) → `POST /api/v1/trips/{id}/images { mediaId, takenAt: ISO | null, location?: { lat, lon, accuracyM: null, source: "exif" } }` (location only when the switch is on and the file has GPS tags). The client never calls `getCurrentPosition` and never sends the upload time as the photo's date. *Videos* (MP4/MOV/WebM, ≤ 90 MB via `LIMITS.maxVideoUploadBytes`): `isVideoFile(file)` → `readTripVideoMeta(file)` (recording time from the MP4/QuickTime `moov/mvhd` header via `parseMp4CreationTime`, stepping over top-level boxes with `File.slice`; else the file's own `lastModified` date; never "now"; no GPS) → `createVideoPoster(file)` captures a JPEG frame (≤ 1280 px) from a muted `<video>` element ~1 s in → `FormData { file: original video, poster: poster.jpg }` → `POST /api/v1/media` (server stores the original bytes ≤ 90 MB + WebP poster) → `POST /api/v1/trips/{id}/images { mediaId, takenAt }` (no location). A video the browser cannot decode (e.g. HEVC on Chrome) shows "Couldn't read that video — try another one (MP4, MOV or WebM)."; one over 90 MB says "That video is too large (max 90 MB)." Toasts: "Photo added" / "Video added" / "N photos added" / "N videos added" / "N photos & videos added" / partial "Added X — Y failed". **Grid:** square tiles (3 columns, 4 from 520 px) grouped by the local day each item was **taken** — a date heading in text ("Today", "Yesterday", "Fri, Jul 10", with the year when it differs; "Unknown date" for items without a date) → items → next date. Grouping/ordering is the pure `groupTripImagesByDay(images, order, nowMs)` (`src/lib/shared/trip-order.ts`): `order` is the user's `Me.config.tripPhotoOrder` (`oldest` first by default = story order, or `newest` first, set in Settings → History); items with no date always go last. Tiles show the thumb/poster `<img>`, a centered play badge on videos, the location-pin badge only when the photo has its own geo-tag, and on duo trips a small dot in **each person's chosen accent colour** (defaults sky you / coral them) for who added it; aria-label "Open photo|video taken {day label} — added by you/{name}". The wall uses the same **sliding window** as the History timeline, in the wall's own order: at most `timelineWindow` tiles (default 50) across day groups; a status line "Showing {start}–{end} of {n} · scroll for the next {step} (the top {step} unload)" appears when the trip has more items than the window; scrolling to the bottom shifts the window forward by `timelineStep` (default 25) — rendering the next `step` tiles and unloading the top `step` — and the last window clamps to the final `timelineWindow` tiles (e.g. "Showing 11–60 of 60"); scrolling to the top shifts back. The first visible tile (`data-trip-key`) is anchored so the page does not jump. Sort order changes live when the setting changes (derived from `session.me`). Empty trip: Pip + "No photos or videos in this trip yet" ("Add the first one — photos with GPS info in the file show up as pins on the map; videos and the rest join the wall by the day they were taken."). **Duplicate pictures:** each photo upload goes through `POST /media`; a `409 duplicate_media` is not an error — the file is skipped and counted, and after the batch a popup `Sheet` **"Duplicate image skipped" / "Duplicate images skipped"** shows "{n} duplicate image(s) found and skipped" with one row per uploader ("Already uploaded by Léo / Gem / you" + count) and "The same picture(s) are already saved in your shared history or trips, so it/they were not uploaded again." + OK. Toasts report mixed results ("Added 2 — 1 duplicate skipped").
- **Photo / video sheet:** title **"Photo"** or **"Video"** (play tile icon for videos); trip name, "added by you/{name}", "Taken {Weekday, Mon D, YYYY} · {time}" from the item's own date (or "Date unknown"). Photos show the full image from `fullUrl` (WebP derivative ≤ 1200 px; the stored JPEG is only downloaded by Save photo); **videos render a `<video controls playsinline preload="metadata" poster={thumbUrl} src={fullUrl}>`** (the poster is the WebP thumb, the video streams from `/api/v1/media/{id}` with Range support; black frame). Saved location box for geotagged photos (coords, "From the photo's own GPS tags", sky **Map ↗** to OpenStreetMap) or "This photo|video has no geo-tag — it stays off the map."; **Favorite / Favorited** (heart, `aria-pressed`, coral when active; `PATCH /api/v1/trips/{id}/images/{imageId}/favorite`; the wall tile shows a coral heart badge when favorited); **Save image** / **Save video** (`download` from `originalUrl` as `.jpg` — legacy rows `.webp` — or `.mp4`/`.mov`/`.webm`); for owners **Delete** (confirm "Delete this photo|video from the trip for good?" → `DELETE /api/v1/trips/{id}/images/{imageId}` → toast "Photo deleted").
- **Delete trip** (owners only, bottom): dashed row + danger **Delete trip** → confirm naming the mixed count (`mediaCountLabel`, e.g. "Its 1 photo · 2 videos will be removed for both of you.") → `DELETE /api/v1/trips/{id}` → toast "Trip deleted" → `/history?tab=trips`.
- **Permissions mirror the server:** `canEdit` from the API decides whether any Add/Edit/Delete control is rendered (personal trip → creator only; duo trip → both). The server enforces it too (`403 forbidden`).

### 2.8 `/help` — install & notification troubleshooting

Static, illustrated with simple numbered steps (no screenshots needed):

- **iPhone (iOS 16.4+):** open in **Safari** → Share button → **Add to Home Screen** → Add → open from the **Home Screen icon** → tap **Turn on notifications** → Allow. Why: Web Push on iOS only works for Home Screen web apps. If notifications stopped: Settings → Notifications → Annoy Me → Allow; or delete the icon and ask for a new invite (removing the icon clears the app's data).
- **Android (Chrome):** Chrome menu ⋮ → **Install app** (or address-bar install icon) → open the installed app → **Turn on notifications** → Allow. If the prompt doesn't appear or was denied: Chrome → lock icon → Permissions → Notifications → Allow. If notifications are delayed: Settings → Apps → Annoy Me/Chrome → Battery → Unrestricted.
- **Both:** push is best-effort; messages are never lost — open the app to sync.

---

## 3. Web App Manifest

`static/manifest.webmanifest` (served at `/manifest.webmanifest`, linked from `app.html`):

| Field | Value |
|---|---|
| `id` | `/` |
| `name` | `Annoy Me` |
| `short_name` | `Annoy Me` |
| `description` | `A tiny private place to annoy each other.` |
| `start_url` | `/` |
| `scope` | `/` |
| `display` | `standalone` |
| `orientation` | `portrait` |
| `background_color` | `#131118` (dark paper — matches the design token) |
| `theme_color` | `#131118` (HTML `<meta name="theme-color">` switches: light `#fbf6ec`, dark `#131118`) |
| `icons` | `icon-192.png` (192, `any`), `icon-512.png` (512, `any`), `icon-512-maskable.png` (512, `maskable`, full-bleed, content in the 80 % safe zone); plus `apple-touch-icon.png` (180, full-bleed) and `badge-72.png` (notification badge) linked from `app.html`; `favicon.svg` |
| `categories` | `["social", "lifestyle"]` |
| `lang` | `en` |

`app.html` extras: `<meta name="apple-mobile-web-app-capable" content="yes">`, `<meta name="apple-mobile-web-app-title" content="Annoy Me">`, `<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">`, two `theme-color` metas with `media="(prefers-color-scheme: …)"`, `viewport-fit=cover` for safe-area insets. Icons are generated from one inline SVG (Pip on coral) by `scripts/make-icons.mjs` using `sharp` and committed in `static/icons/`. The visual system behind these values is in [12](./12-visual-design.md).

---

## 4. Service worker

Hand-written at `src/service-worker.ts`, bundled by SvelteKit. In SvelteKit 3 the build manifest module is **`$app/manifest`**: `immutable` (hashed JS/CSS entries), `assets` (everything in `static/`), `prerendered`, `routes`. Cache version = `__BUILD_ID__` (Vite `define`, a base-36 timestamp per build).

**Registration:** only in production builds. `sveltekit({ serviceWorker: { register: isProd } })` in `vite.config.ts` lets SvelteKit auto-register `/service-worker.js` for builds and skip it in dev (where Vite's module graph cannot be evaluated inside a worker and caching would fight HMR). The root layout keeps a guarded fallback registration (`import.meta.env.PROD && 'serviceWorker' in navigator`). `__VAPID_PUBLIC_KEY__` is also injected at build time for `pushsubscriptionchange`.

### 4.1 Caching strategy

| Request | Strategy |
|---|---|
| Build assets (`immutable`) + static assets (`assets`) | Precache at `install` (`cache.add` each; a single failure doesn't abort install); cache-first with `cache.match(pathname)`; old `annoy-shell-*` caches deleted on `activate` |
| Navigations (`request.mode === 'navigate'`) | Network-first; on failure serve the precached `/offline.html` (static, themed, no scripts, "You're offline") |
| `/api/*` | **Returned untouched (network-only, never cached)** by the SW (privacy + freshness); the page handles offline via IndexedDB caches |
| `/media/*` | Network-only in SW (browser HTTP cache handles `private, max-age=86400, immutable`) |
| OpenFreeMap vector tiles, TileJSON + glyphs (cross-origin, `tiles.openfreemap.org`) | Not intercepted; browser HTTP cache only. MapLibre's web worker is a same-origin build asset (precacheable, `worker-src 'self'`) |
| Everything else (same-origin GET) | Cache-first if it was precached, otherwise network with an empty 504 fallback |

`skipWaiting()` on install + `clients.claim()` on activate mean a new deploy activates on the next load. Because the SW only controls pages loaded after activation, a tab that was already open during a deploy becomes controlled on its next navigation/reload.

### 4.2 Events

```ts
// src/service-worker.ts (shape; the real file uses $app/manifest `immutable` + `assets`)
import { immutable, assets } from '$app/manifest';
const VERSION = __BUILD_ID__;
const PRECACHE = [...immutable.map(e => e.path), ...assets.map(e => e.path)];

self.addEventListener('push', (event) => {
  let p = { v: 1, type: 'message', seq: 0, kind: 'notify', title: 'Annoy Me', body: 'Sent you something', url: '/' };
  try { p = event.data?.json() ?? p; } catch { /* keep defaults */ }
  const seq = typeof p.seq === 'number' ? p.seq : undefined;
  const title = p.type === 'test' ? 'Annoy Me' : (p.title || 'Annoy Me');
  const body  = p.type === 'test' ? 'Test notification — it works! 🔔' : (p.body || 'Sent you something');
  const targetUrl = p.url || (seq ? `/?m=${seq}` : '/');
  event.waitUntil((async () => {
    await self.registration.showNotification(title, {
      body, tag: p.tag || (seq ? `msg-${seq}` : 'annoy'), icon: '/icons/icon-192.png', badge: '/icons/badge-72.png',
      data: { url: targetUrl, seq }, timestamp: Date.now(),
    });
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    clients.forEach(c => c.postMessage({ type: 'push-received', seq }));
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = clients.find(c => new URL(c.url).origin === self.location.origin);
    if (existing) { await existing.focus(); existing.postMessage({ type: 'open-message', seq: event.notification.data?.seq }); return; }
    await self.clients.openWindow(url);
  })());
});

self.addEventListener('pushsubscriptionchange', (event) => {
  // Re-subscribe with the build-time VAPID public key and POST to /push/subscriptions.
  // Safari support for this event is inconsistent → the app also re-syncs on every launch.
  event.waitUntil(resubscribeAndRegister(event));
});
```

- `notificationclick` focuses an existing PWA window (posting `open-message` so the open Home page opens that message's detail sheet without a reload) or opens `/?m=<seq>` (payload `url` is always `/?m=<seq>`; the worker's own fallback is `/`).
- If the page is alive, it also refreshes `/messages?after=<lastSeq>` on `push-received` (covers the case where the notification arrives while the app is open and in the foreground) — for both roles.
- `showNotification` options deliberately omit `actions` and `image` (patchy iOS support); the notification is a doorbell.
- **Location requests:** a push with `type: "location_request"` shows the notification (`title: "Location request"`, `body: "<name> has requested a location update"`, `tag: "location-request"`, `data.url: "/"`) and posts `{ type: "location-request" }` to open windows instead of `push-received`; `notificationclick` focuses an existing window (posting `location-request`) or opens `/`. The app shell listens for `location-request` and calls `telemetry.refreshNow()` (fresh heartbeat + location fix if visible; if hidden, it waits until visible).
- `silent` messages never reach the SW.

### 4.2a Update prompt ("A new version is ready")

- The worker calls `skipWaiting()` in `install` and `clients.claim()` in `activate`, so after a new build is deployed the new worker takes control of any open page → the page gets `controllerchange`.
- `src/routes/+layout.svelte` listens for `controllerchange` (prod; same listener is harmless in dev where no worker exists). The **first** worker that takes control on a fresh visit is ignored (`hadController` starts as `Boolean(navigator.serviceWorker.controller)`). After a replacement, the layout asks the new worker which build it is: `controller.postMessage({ type: "get-version" }, [port])` and the worker's `message` listener answers `{ version: VERSION }` on the supplied `MessageChannel` port (`VERSION` = `__BUILD_ID__`, the same build id baked into the page bundle). If the worker's build equals the page's `__BUILD_ID__`, the page is already running the new bundle (e.g. a normal reload that loaded the fresh HTML while the old worker was still in charge) and nothing is shown. Otherwise `update.markReady()` shows the banner.
- Banner (`UpdatePrompt.svelte`, `client/update.svelte.ts`): fixed above the bottom nav (`bottom: calc(92px + env(safe-area-inset-bottom))`, `z-70`), butter `.card-pop-sm` with a sky refresh tile, **"A new version is ready"**, **Reload** (`window.location.reload()`, double-tap guarded) and a dismiss **×**. `role="status"`, `aria-live="polite"`; it slides in with the existing `toast-in` animation (reduced-motion respected by the global rule).
- A long-lived open PWA does not navigate, so the layout also checks for a worker update when the app returns to the foreground (`visibilitychange` → visible): `registration.update()`, at most once every **30 minutes** (prod only). Offline or a restarting server simply makes the check fail silently.
- **Server-build polling (independent of the worker):** `src/routes/(app)/+layout.svelte` calls `GET /api/v1/health` on mount, every 60 s while the page is visible (`createVisiblePoller`) and on `online`; when the reported `buildId` differs from this page's `APP_BUILD.buildId` it calls `update.markReady(health.buildId)`. This catches a new deployment even when the service worker has not swapped yet (an installed PWA resumed from the background can keep the old worker for a while). Settings → Version polls `GET /api/v1/version` every 20 s with the same rule. Dismissing the banner remembers the server `buildId`, so it stays hidden for that build and shows again for the next one.
- **`APP_BUILD`** (`src/lib/shared/version.ts`) is baked into the page, the server build and the service worker at build time by Vite `define` (`vite.config.ts` / `vitest.config.ts`) from `scripts/build-info.mjs`: `version` from `package.json`, `commit` / commit subject / commit date from git, `dirty` from `git status --porcelain --untracked-files=no`, `builtAt`, and the unique `buildId` (`Date.now().toString(36)`). Building without git (tarball) leaves the commit fields empty — the app still shows the version.
- The banner is rendered in the root layout, so it also appears on `/join` and `/help`.

### 4.3 Offline behaviour

The whole PWA is an **SPA shell** (`export const ssr = false` in `src/routes/+layout.ts`): `node build` serves one shell document plus `/api/v1`, and all rendering/auth gating happens on the device. That removes hydration mismatches with browser APIs and keeps the auth gate offline-tolerant:

- **App already open, connection drops:** `online`/`offline` events flip a banner ("Offline — showing saved data", butter pill under the header). API calls fail; pages fall back to cached data — Home renders up to 200 messages from IndexedDB (`messages_cache`) **read-only** and History renders the cached pictures from the same store; sending, deleting and marking read are disabled; the composer/push notices are hidden while offline. The owner's location sampler keeps queueing samples in `telemetry_outbox` and flushes when `online` fires.
- **Cold load with no network:** the navigation fetch fails → SW serves precached `/offline.html` with a "Try again" link.
- **Cached session while offline:** the boot sequence (`session.boot()`) reads `me` and `sharing` from IndexedDB when `/api/v1/me` is unreachable and marks the session `offline` + `readOnly`, so the shell still renders the saved Home thread and History instead of bouncing to `/join`.
- **Only a real `401`** clears local data (`clearLocalData()`), stops telemetry, resets the session and routes to `/join`. The `api.ts` wrapper dispatches `am:unauthorized` on every 401 and the `(app)` layout listener calls `session.expire()` when signed in (so other devices react immediately after an install reset or device removal); `session.boot()` handles 401 itself.
- **Server unreachable and nothing cached:** the shell shows a "You're offline / Try again" card with a link to `/join`.
- No background sync API is used (Safari has none; Chrome's Background Sync would not help geolocation anyway).

---

## 5. Push subscription flow (client side)

Both roles use the same flow: **everyone can receive pushes** when the other person sends a non-silent message. Home shows `PushNotice`; Settings shows `PushControls` (inside the owner's "Devices & notifications" card, and as the partner's "Notifications" section).

1. Boot: `GET /me` → `config.vapidPublicKey`, `config.pushEnabled`.
2. Show the **"Get a buzz when they message you → Turn on notifications"** card on Home (and the turn-on control in Settings) when `Notification.permission === 'default'` and push is available on this device; otherwise show the matching readiness explanation. **Only request permission inside a tap handler.**
3. On tap (any signed-in role, on the device that should receive pushes):
   ```ts
   // readyRegistration(): getRegistration(); null if none (dev/unsupported) — never hangs.
   const reg = await readyRegistration();
   if (!reg) return 'error';
   const perm = await withTimeout(Notification.requestPermission(), 20_000, 'prompt timed out');
   if (perm !== 'granted') return perm; // 'denied' → Settings instructions
   let sub = await reg.pushManager.getSubscription();
   if (sub && !subscriptionMatchesKey(sub, vapidPublicKey)) { await sub.unsubscribe(); sub = null; } // key rotation
   if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) });
   const j = sub.toJSON();
   await api.post('/api/v1/push/subscriptions', { endpoint: j.endpoint, keys: j.keys });
   ```
   Timeouts guard both the permission prompt and the subscribe call: some embedded/unsupported browsers never resolve the prompt, and the button must never stay on "Turning on…" forever ([13 DR-13](./13-design-review.md)).
4. Every launch (and on `visibilitychange → visible` when permission is granted): if a subscription exists, re-POST it (upsert keeps server keys fresh); if it's missing and permission is granted, re-subscribe and POST. This heals lost keys and missed `pushsubscriptionchange` events.
5. Permission states:
   - `default` → card with button.
   - `granted` + registered → Settings shows "Notifications active · Send test".
   - `denied` → card explains how to re-enable (Android: Chrome site settings; iOS: Settings → Notifications → Annoy Me, only available once installed).
6. On logout: get local subscription (`sub.unsubscribe()`), `DELETE /push/subscriptions {endpoint}`, then `POST /auth/logout`, clear IndexedDB.
7. **iOS gate:** on iOS, if not running standalone (`navigator.standalone !== true`), never call `requestPermission` — show "Add to Home Screen for notifications" instructions instead (the Home notice and Settings both explain it). Web Push on iOS exists only for Home Screen web apps (iOS 16.4+); in a Safari tab `PushManager` may exist but pushes won't be delivered for the site.
8. **Partner:** gets the same controls as the owner. On an installed iOS Home Screen app she turns notifications on from the Home notice or Settings → Notifications, sends a test, and receives pushes when the owner sends her a non-silent message. Nothing is requested in a plain Safari tab (iOS gate above).
9. **Readiness states (why the card may be a notice instead of a button):** `pushReadiness(config)` returns `disabled` (no VAPID keys / push off), `insecure` (plain `http://` LAN address — not a secure context), `unsupported` (browser lacks APIs), `ios-install` (iPhone, not standalone), `needs-sw` (dev server or worker not active yet), `default`, `granted`, `denied`. `PushNotice` on Home and `PushControls` in Settings explain each state: "Notifications need HTTPS", "Notifications need the installed app — run `npm run build && npm start` or open the deployed https:// site", "Add to Home Screen for notifications", "Notifications are blocked", the turn-on card, or "Notifications are on for this device · Send test". On first production load the readiness check waits up to 3 s for `navigator.serviceWorker.ready` so a still-installing worker doesn't flash "needs-sw".

Platform permission notes: on Android Chrome, notifications are allowed by default prompt on Android 13+; the prompt can only be triggered by a user gesture through the site's own permission flow (Chrome may show a two-step prompt). Never nag: show the card once per session at most after dismissal. `Notification.requestPermission()` and `pushManager.subscribe()` are wrapped in 20 s timeouts so an embedded browser that never resolves the prompt cannot leave the button stuck on "Turning on…".

---

## 6. Client data layer

### 6.1 IndexedDB (`idb`) stores

| Store | Key | Value | Cleared |
|---|---|---|---|
| `kv` | `me`, `sharing`, `telemetryEpoch`, `pushEndpoint`, `partnerInstallAck` | cached JSON | logout / revoke (`clearLocalData`) |
| `telemetry_outbox` | `clientId` (UUID) | `{ clientId, recordedAt, lat, lon, accuracyM, altitudeM, speedMps, headingDeg, attempts, nextAttemptAt }` (cap 1000, oldest dropped) | batch acked/dropped, on sharing off, on "delete history"/epoch change, logout |
| `messages_cache` | `seq` | `Message` (capped to newest 200) | logout; overwritten as new messages arrive |

Location history for the map, status, and media are **not** persisted in IndexedDB. `localStorage` is not used for anything security-relevant. Composer drafts are in memory only.

### 6.2 Client modules (Svelte 5 runes in `.svelte.ts`)

| Module | Holds / does |
|---|---|
| `client/session.svelte.ts` | `session` singleton: `me`, `loading`, `offline`, `readOnly`, `sharing`; `boot()` (online → `/me`, offline/network error → cached `me`; 401 → `expire()`), `setMe`, `setSharing`, `restoreSharing`, `clear` |
| `client/unread.svelte.ts` | `unread.count` + `navigator.setAppBadge/clearAppBadge` (best effort) |
| `client/invites.svelte.ts` | `freshInvites` store (`fresh: { id, url, expiresAt, kind } \| null`) shared by `/join` (first-account), Home's "Invite your person" card and Settings (person + device links) so a fresh link is shown once and copied/shared from wherever it was created; `id` lets Home match it with `me.partner.invite`; `set()` marks the previous person link as superseded (intentional replacement → no popup); `clearIf(id)` drops a dead link; `inviteUrlForClient(url)` rewrites `localhost` invite URLs to the page's LAN origin in dev only |
| `client/toast.svelte.ts` | `toasts.show(text, tone)` stack (max 3, auto-dismiss) |
| `client/telemetry.svelte.ts` | Sampler for **both people**: location sampling + outbox flush + 60 s heartbeat + battery (where `navigator.getBattery` exists) + `geoStatus`; every role has its own sharing settings/epoch via `session.sharing` and the heartbeat response; `shareNow()` / `refreshNow()` force an immediate sample (the latter from a Request update! push, deferred until visible if backgrounded) |
| `client/push.ts` | `enablePush`, `syncPush` (launch re-register + key-rotation resubscribe), `disablePush`, `permissionState`, platform helpers; never hangs |
| `client/install.svelte.ts` | Captures `beforeinstallprompt` for the Android install button |
| `client/poller.ts` | `createVisiblePoller(fn, intervalMs)` |
| `client/images.ts` | Shared client photo helpers used by the composer (pictures) and Trips: `readExifGps(file)` (exifr, dynamic import), `downscaleImage(file, { maxEdge, maxBytes })` (canvas → JPEG, strips metadata), `currentDeviceLocation()` (geolocation with 8 s timeout) |
| `client/update.svelte.ts` | `update.ready` flag + `markReady(key?)`, `dismiss()`, `reload()`; flipped by the root layout on `controllerchange` (new worker build differs from the page's) and by the `/api/v1/health` build poller (`buildId` differs); a dismissed banner stays hidden for that same server build; rendered by `UpdatePrompt.svelte` |
| `shared/version.ts`, `server/services/version.ts`, `scripts/build-info.mjs` | `APP_BUILD` (version, commit, subject, date, dirty, builtAt, buildId baked in by Vite `define`), `formatBuild()`, `getVersionStatus()` / `readCheckout()` (running build vs `git log -1` in the server checkout, `rebuildNeeded`) |
| `client/api.ts`, `client/idb.ts`, `client/format.ts`, `client/uuid.ts` | Fetch wrapper (`ApiError` carries `details?: unknown` for endpoint-specific payloads such as `duplicate_media.uploadedBy`), IndexedDB helpers, time/coords/bytes formatters, `newUuid()` (`crypto.randomUUID()` when available, otherwise a `crypto.getRandomValues()` UUID v4 — needed on plain-http LAN origins where `randomUUID` is undefined) |
| `shared/accents.ts`, `shared/window.ts`, `shared/day-group.ts`, `shared/duplicates.ts`, `shared/media-cache.ts` | Pure helpers: accent defaults/presets/normalise (`#rrggbb`); sliding-window clamp/slide down/up for the timeline & trip walls; day grouping for timeline tiles; duplicate popup parsing/headline/uploader names; derivative cache policy (`decideMediaCacheHit`, `utcDayKey`, `derivativeCacheKey`) |

Pages own their own lists (`messages` + `status` on Home, `photos` on History) so there is no global message store.

### 6.3 Refresh triggers (`createVisiblePoller`)

Runs `fn` immediately, then every `intervalMs` **only while `document.visibilityState === 'visible'`**; re-runs immediately on `visibilitychange → visible` and `online`; never overlaps runs; clears its timer on `stop()`. Intervals: message sync 30 s (Home, both roles), picture-history sync 30 s (History), status + track 30 s (partner's Home/map), heartbeat + sampler check 60 s / 15 s (telemetry service, both roles), outbox flush check 30 s while visible. Home and History additionally tick relative-time labels every 15 s. No WebSocket, no SSE, no long polling.

### 6.4 API wrapper (`api.ts`)

`fetch` with `credentials: 'same-origin'`, `Accept: application/json`, JSON encode/decode, 15 s default timeout via `AbortSignal.timeout` (60 s for uploads), maps error envelopes to a typed `ApiError { status, code, message, details?, retryAfter }` (`details` carries validation issues or endpoint-specific data like `duplicate_media.uploadedBy`), dispatches `am:unauthorized` on any `401` (the shell then calls `session.expire()`), and exposes `api.get/post/patch/del/upload`. Uploads are `fetch` + `FormData` with a spinner stage (no byte-level progress).

---

## 7. Client-side image pipeline

The helpers below live in `src/lib/client/images.ts` and are shared by the message composer (pictures) and Trips (trip photos); trip clustering lives in `src/lib/shared/trip-cluster.ts` and trip day grouping/ordering in `src/lib/shared/trip-order.ts`. The composer keeps its EXIF-first-then-device-location behaviour for messages; **Trips use only the file's own metadata** (`readTripImageMeta`: EXIF GPS + EXIF/file capture date; `readTripVideoMeta`: MP4/QuickTime `mvhd` recording date or file date, never `currentDeviceLocation` and never the upload time).

**Trip videos (no server transcode, no ffmpeg):**
```
<input type="file" accept="image/*,video/*" multiple>
  → isVideoFile(file) (MIME or .mp4/.m4v/.mov/.qt/.webm)
  → readTripVideoMeta(file): parseMp4CreationTime reads moov/mvhd via File.slice (16 MB cap) → takenAt
  → createVideoPoster(file): muted <video> (blob: URL) → loadeddata → seek ~5 % in → canvas (≤ 1280 px) → JPEG blob
  → FormData { file: original video, poster: poster.jpg } → POST /api/v1/media
  → POST /api/v1/trips/{id}/images { mediaId, takenAt }   (never a location)
```
- Limits: `LIMITS.maxVideoUploadBytes` = 90 MiB (fits under Cloudflare's 100 MB request cap), poster ≤ 4 MB, `BODY_SIZE_LIMIT=100M` on adapter-node (installer/updater set it).
- The server stores the video bytes untouched (`-full.mp4|mov|webm`) and a WebP poster (`-thumb.webp`); tiles, map-less wall, `Save video` and `<video poster>` all use the poster. `GET /api/v1/media/{id}` streams videos with `Range` support.
- CSP includes `media-src 'self' blob:` (same-origin stream + the blob URL used for poster capture). No service-worker caching for `/api/*`, so videos are online-only like other media.

```
<input type="file" accept="image/*">  or  <input type="file" accept="image/*" capture="environment">
  → file (image/heic possible from iOS library)
  → createImageBitmap(file)  (Safari decodes HEIC natively; fallback: HTMLImageElement + object URL)
  → compute scale = min(1, 2560 / max(w, h))   →  canvas.drawImage(bitmap, 0, 0, w*s, h*s)
  → canvas.toBlob('image/jpeg', 0.9)  →  Blob (≤ ~10 MB typically)
  → FormData { file: new File([blob], 'upload.jpg', { type: 'image/jpeg' }) }  →  POST /media
```
- **Server side after `POST /media` (pictures):** magic-byte sniff → `sharp` auto-rotate → resize long edge ≤ 2560 → flatten onto white → JPEG q85 (metadata stripped) → `sha256` duplicate check (pair-wide; `409 duplicate_media` with `uploadedBy` → popup, nothing stored) → store `<key>-full.jpg` + WebP thumb 480 px. `GET /media/{id}` (the `fullUrl` shown in sheets) returns a WebP derivative ≤ 1200 px built on the fly from the stored JPEG; after > 2 hits/day it is cached on disk for 5 days with the timer reset on each cache hit (`DATA_DIR/cache/media`). `Save image` uses `originalUrl` (`?variant=original`) = the stored JPEG.
- Reject client-side if the blob is > 12 MB after downscale (tell the sender to pick another photo).
- `createImageBitmap` with `{ imageOrientation: 'from-image' }` applies EXIF rotation; the server also auto-rotates before stripping metadata.
- If decoding fails (unsupported format), show "Couldn't read that image — try another one." The server independently rejects non-JPEG/PNG/WebP before processing.
- **Location:** the canvas re-encode strips all EXIF, so when a file is chosen the composer reads GPS from the **original file** first with `exifr` (`const mod = await import('exifr'); const gps = mod.gps ?? mod.default?.gps; await gps(file)` → `{ latitude, longitude }`), stores `{ lat, lon }` and shows it in the hint. If the toggle is ON and no EXIF GPS exists, the device location is requested at send time (`navigator.geolocation.getCurrentPosition` with `enableHighAccuracy: true`, `timeout: 8000`, `maximumAge: 60_000`) and sent as `location: { lat, lon, accuracyM, source: 'device' }`. The location is sent as a field of `POST /messages`, never embedded in the image. Plain-http LAN has no geolocation API in browsers (insecure context) → the device fallback returns null and the picture is sent without a location (with a toast unless it has EXIF GPS).

---

## 8. Visual direction & UX details

The full visual system — **"Sticker & Ink"** (clean, minimalistic, cartoony, pure) — lives in [`12-visual-design.md`](./12-visual-design.md). The short version:

- **Mood:** warm, playful, private; flat paper surfaces, 2 px ink outlines, hard offset sticker shadows, round shapes, Pip the blob, sparkle doodles. Not a corporate messenger, no gradients/glass/blur.
- **Colour:** each person picks their own accent in Settings → Your color (defaults: owner sky, partner coral); it is applied inline where a person is shown (greeting name, status-card dot + map-pin tile, live-map pins/ground dots/accuracy circles/legend dots, message sender dots, trip uploader dots, device icons). Semantic accents stay fixed: coral = notify / favorite hearts / primary actions, sky = kind tiles / info / sharing controls, butter (quiet / install / highlight), mint (positive / presence), cherry (danger / error); **ink text on every accent fill** (all pairs ≥ 4.5 : 1). Dark mode is a real theme with near-black sticker outlines and lighter accents.
- **Type:** **Fredoka Variable** (self-hosted) for headings, buttons, pills, labels and eyebrows; system UI stack for body. 16 px base (no iOS focus zoom).
- **Components:** `.card` / `.card-pop` / `.card-pop-sm`, `.btn` (primary/sky/butter/mint/danger/quiet; sm/lg/block; pressed physics), `.pill` tones, `.input`/`.textarea`, `Switch`, `KindTile`, `MessageListItem`, `MessageDetail` (includes the Saved location box + "Map ↗" link), `StatusCard` (the other person's card, both roles), `Composer`, `DrawingCanvas`, `MapView` (marker-only layers: You sky / the other person coral), `PhotoMap` (History thumbnail pins), `PushNotice`, `PushControls`, `Sheet`, `ToastHost`, floating `.nav-dock`.
- **Feedback:** pressing Send shows a spinner in the button ("Uploading…", "Sending…"); success toasts appear top-centre; errors are inline cherry banners; destructive actions use `window.confirm` with an explicit sentence.
- **Touch & safe areas:** ≥ 44×44 px targets, sticky/fixed chrome respects `env(safe-area-inset-*)`, `viewport-fit=cover`, no hover-only affordances.

### Accessibility checklist (WCAG 2.2 AA target)
- Landmarks (`header`, `main`, `nav`), one `h1` per screen, logical heading order.
- Icon-only buttons have `aria-label`; toggles use `role="switch"` + `aria-checked` or native checkboxes with labels.
- Focus-visible outlines on all interactive elements; sheets trap focus and close on `Escape`; background scroll locked while open.
- Live regions: toasts (`role="status"`), unread count changes, sync/offline banner (`aria-live="polite"`).
- Status conveyed by text + icon, not colour alone ("Sharing paused", "Active now").
- Map has a text alternative: the status card always exposes the same last-known-position data in text; the map container has a descriptive `aria-label`.
- Contrast ≥ 4.5:1 for body text, ≥ 3:1 for large text/UI components; test both themes.
- Reduced motion supported; no auto-playing media; no time-limited interactions.

---

## 9. Client-side limits (stated in the UI)

| Limit | Where the user sees it |
|---|---|
| No background location in v1 | Partner map strip: "Live while his app is open" · Owner map/settings: "Location updates every 5 minutes while this app is open" |
| No home-screen widgets | Not shown in the UI; documented in [01 §3](./01-product-scope.md) |
| Live map is the latest spot only (no tracks/history) | Map copy: "Locations refresh only while each person's app is open." · the page shows only markers |
| History map shows the newest 30 located photos by default | Settings → History: "Photos on the map (1–100)" + footer "newest X of Y located pictures (change the limit in Settings)" |
| Live & History maps are vector tiles skinned to Sticker & Ink | MapLibre GL + OpenFreeMap; light/dark styles from the app tokens; teardrop pins with the tip on the coordinate; fit with 15 % padding + pin-head headroom |
| Text interactions capped at the newest 200, images forever | `MESSAGE_RETENTION_COUNT` in `.env` (0 = off); pictures/drawings never pruned |
| Same experience for both people | No copy differs by role except admin-only device/invite lists; status card ("how they're doing"), live map, sharing card, delete controls and Settings sections are identical; all copy is gender-neutral (they/them/their) |
| Only two people ever; each person joins once | Settings → Invite & add devices ("Only the two of you, ever." / "… has joined — the partner account is locked.") · `/help` ("a first-time invite can only ever be used once") |
| One live person invite per account | Settings copy: "fresh partner invite · single use" / creating a newer link invalidates the older one |
| Logins don't expire | No warning copy needed; `/help` explains that a cleared browser needs a device link to re-enrol ("I got signed out") |
| Picture without GPS + no device location → sent without a location | Toast "Couldn't get your location — sending the picture without it." and the hint under the location switch |
| iOS push requires Home Screen install + iOS 16.4+ | Home notice / Settings → Notifications ("Add to Home Screen for notifications") + `/help` |
| Deleting the Home Screen icon clears her session and push data | `/help` and invite flow ("Ask for a new link" path) |

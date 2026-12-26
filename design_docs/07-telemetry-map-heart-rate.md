# 07 — Telemetry, Status Card, Map & Heart Rate

What each person sees about the other, where it comes from, what the PWA can and cannot collect, and how the design leaves room for a richer native collector later. **Symmetric since 2026-12-26:** both people share the same kinds of telemetry with each other, each under their own switches.

---

## 1. Data inventory (per person — identical for both)

| Data | Source in v1 | When | Shared with the other person (default) | Retention |
|---|---|---|---|---|
| Presence ("last seen", app state) | Heartbeat (`POST /devices/self/heartbeat`) | Every 60 s while that person's PWA is visible + foreground/background transitions | Yes — presence is always shown (no raw history) | Device row only (`last_seen_at`) |
| Location samples | `navigator.geolocation.getCurrentPosition` | On enabling sharing, on refocus if stale, on a Request update! push, then every **5 min** while that person's PWA is visible and their `locationEnabled` | **Latest spot only** (`other.location`; live-map tracks were dropped 2026-12-26 — older samples are never returned by the API) | Auto-purged after `LOCATION_RETENTION_DAYS` (30); "Delete location history" clears the caller's samples |
| Battery % / charging | `navigator.getBattery()` (browsers that expose it, e.g. Android Chrome) | With each heartbeat | Yes if `shareBattery` (hidden when older than 30 min) | Current value on device row only |
| Heart rate | `POST /telemetry/heart-rate` (manual / future COROS importer; owner slot, UI hidden) | When a sample is added | Yes if `shareHeartRate` and a sample exists | Kept (tiny) |
| Network / app state | `online` events → heartbeat `appState` | With heartbeat | Only via presence badge | Not stored beyond device row |

No contacts, no microphone, no camera for telemetry, no address book, no analytics. Both people can view the other's shared data and control their own.

---

## 2. Sharing policy (per person)

`sharing_settings` — one row per user, **both active** (see [03 §3.10](./03-data-model.md)). Every switch below applies to the caller's own row and affects only what the other person sees of them.

| Setting | Default | Effect when off |
|---|---|---|
| `locationEnabled` (master) | ON (permission prompt must be triggered by a tap on that device) | That person's client stops sampling immediately; heartbeat response says disabled; any in-flight samples are dropped by the server (`200 {dropped:n, reason:"location_disabled"}`) and the client clears its outbox; the other person sees **"Sharing is paused"** on the status card, no location/battery/HR, and no coral marker on the Live map |
| `shareBattery` | ON | Battery value hidden ("—") on the other person's view of the status card |
| `shareHeartRate` | ON | Heart rate hidden ("—") (UI tile hidden for now anyway) |
| Delete location history (action) | — | `DELETE /telemetry/locations` removes **only the caller's** samples, **increments the caller's `telemetryEpoch`** and returns the caller's updated sharing object; the other person's map loses the caller's spots; the caller's client clears its unsent outbox, and any late upload carrying the caller's old epoch is dropped whole (`reason: "stale_epoch"`) so deleted history can't be resurrected |

**Rules**
- Every toggle is enforced **server-side** in `GET /status` and `GET /telemetry/locations`. The client only renders what the API returns.
- **`locationEnabled=false` pauses the whole card:** in the `other` view, location, battery, charging, heart rate and the 24 h sample count all come back `null`/`0` regardless of the individual share switches (the status card shows "Sharing is paused"). `self` always returns the caller's own raw values.
- Turning `locationEnabled` off does **not** delete existing samples (the person may toggle it back); deletion is an explicit separate action. While paused their client stops sampling immediately, the server drops any batch that still arrives (`reason: "location_disabled"`) and the client clears its outbox.
- **No track/history switches any more (2026-12-26):** the Live map shows only each person's latest spot, so `shareHistory`/`historyHours` and the `GET /telemetry/locations` track endpoint were removed (the legacy DB columns are ignored). Samples still accumulate (only the newest is shown) while `locationEnabled=true`; "Delete location history" clears them and hides the spot until the next sample.
- When paused, the other person's UI must not show stale coordinates from an earlier response after the next refresh. (Location data is in memory only; the 30 s `/status` poll updates it.)
- Either person can also disable notifications entirely at OS level; there is no per-message mute in v1.
- Every sharing change bumps that person's `updatedAt`; their client re-reads its own sharing from each heartbeat response (so a change made on another device is picked up within a minute even without a reload). The other person's switches never appear in that response.

---

## 3. Platform reality: what a PWA can do

| Capability | iOS Home Screen PWA | Android Chrome PWA | Consequence for v1 |
|---|---|---|---|
| Geolocation while page is open/visible | ✅ (permission prompt) | ✅ | **The v1 telemetry model** |
| Geolocation when screen is off / app backgrounded / closed | ❌ | ❌ (throttled/suspended) | Sampling pauses; UI states this clearly |
| Background Sync / Periodic Background Sync | ❌ | Periodic Background Sync exists but cannot obtain geolocation from a service worker, and intervals are OS-controlled | Not used |
| Battery Status API | ❌ | ✅ | Battery shown where the browser exposes it (e.g. Android Chrome) for either person; gracefully absent ("—") elsewhere |
| Heart rate / Health Connect / HealthKit | ❌ | ❌ (no web API) | Manual endpoint + future native importer |
| Push while closed | ✅ installed, iOS 16.4+ | ✅ | Notifications work; used for messages, not telemetry |

**Honest scope statement (shown in the UI for both people):** *"Updates every 5 minutes while this app is open on screen. Close the app and it pauses."* The original goal of a full-day 5-minute track requires the future native companion ([§9](#9-future-native-android-companion-out-of-scope-now)); the API, schema and status card are already designed for it.

---

## 4. Sampling algorithm (both PWAs, identical; v1 foreground-only)

State: `sharing.locationEnabled` (from `Me` → updated by each heartbeat response), `visibilityState`, `outbox`.

```
on enableSharing / visibilitychange→visible / 'online':
    requestWake(): if locationEnabled && visible && (no sample yet || now − lastSampleAt ≥ interval):
        sampleNow()

every 60 s while visible (single timer):            # heartbeat
    POST /devices/self/heartbeat { appState:"foreground", batteryPct?, charging? }
    resp.sharing → if locationEnabled changed: start/stop sampler, clear outbox if now disabled

sampleNow(trigger):
    if !locationEnabled || document.visibilityState !== 'visible' || !navigator.geolocation: return
    navigator.geolocation.getCurrentPosition(
        pos => {
            const s = { clientId: crypto.randomUUID(),
                        recordedAt: new Date(pos.timestamp || Date.now()).toISOString(),
                        lat: pos.coords.latitude, lon: pos.coords.longitude,
                        accuracyM: pos.coords.accuracy ?? null, altitudeM: pos.coords.altitude ?? null,
                        speedMps: pos.coords.speed ?? null, headingDeg: pos.coords.heading ?? null };
            putToOutbox(s); flushOutbox();
        },
        err => showSoftError(mapGeolocationError(err)),   // PERMISSION_DENIED → sharing card explains how to re-allow
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
    );

every interval (5 min, default) while visible: sampleNow('interval')

flushOutbox():
    if flushing || outbox.empty: return
    batch = oldest up to 50 samples whose nextAttemptAt <= now
    POST /telemetry/locations { epoch: sharing.telemetryEpoch, samples: batch }   # idempotent per clientId
      → 200 { accepted, duplicates, dropped }: batch fully accounted for → remove it from outbox
      → 200 { reason: "location_disabled" | "stale_epoch" }: clear the ENTIRE outbox
      → network error / 5xx / 429: attempts++, nextAttemptAt = now + min(30s × 2^attempts, 30 min)
      → 401: stop; session cleared (am:unauthorized)
```

**Epoch rule (why it exists):** `sharing.telemetryEpoch` is cached in IndexedDB and updated from every heartbeat response, sharing PATCH response, delete-history response and `/status`. An outbox item is only valid for the epoch it was recorded under; after "delete location history" (or pausing) anything still queued is stale and is cleared locally or dropped server-side. See [13 DR-03](./13-design-review.md).

Design choices:
- **`getCurrentPosition` per tick, not `watchPosition`.** One GPS fix every five minutes is far cheaper than continuous high-accuracy watching. `maximumAge: 0` avoids silently reusing a stale cached fix (a sample is expected every 5 min anyway).
- **Immediate sample on enable and on refocus if stale** — otherwise a user who opens the app briefly would never generate a sample.
- **Outbox first, network second.** A sample survives navigation, transient offline periods and upload failures. Queue cap 1000; samples older than 7 days are dropped at flush time (server would reject stale samples anyway).
- **No sampling while hidden.** `visibilitychange` → hidden stops timers and fires one last `appState:"background"` heartbeat (`fetch keepalive`). iOS may freeze the page immediately; that's fine.
- **Permission denied/unavailable:** sharing card shows the specific remediation (Chrome lock icon → Permissions → Location → Allow; system location off; GPS timeout → "Couldn't get a fix — will retry"). Never silently pretend sampling works.
- **Desktop owner session:** geolocation may work via Wi-Fi; samples are accepted the same way. If unavailable, the card explains.
- **Clock skew:** server clamps `recordedAt` to ≤ now + 0 (future samples set to server receive time); samples older than 7 days are rejected per-sample (`stale` counter). Ordering by `recorded_at` then `id`.

---

## 5. Volume & performance

| Scenario | Samples/day | Rows after 30 days |
|---|---|---|
| v1 foreground-only, e.g. app open 1 h/day | 12 | 360 |
| v1 heavy use, app open 8 h/day | 96 | 2 880 |
| Theoretical max (future native, 24/7) | 288 | 8 640 |

Storage is negligible. Request sizes: one sample ≈ 160 bytes JSON; batches of ≤ 50 ≈ 6–8 KB. Only the latest spot per user is read (`ORDER BY recorded_at DESC LIMIT 1`) plus a 24 h count; the old track range scan was removed with tracks.

---

## 6. Status card & map

### 6.1 Status card (Home, both people — the other person's card, data from `GET /status` → `other`)

| Element | Data | Display rules |
|---|---|---|
| Heading | `other.displayName` | Eyebrow "how they're doing" + their name |
| Presence badge | `other.appState`, `other.lastSeenAt` | "Active now" mint pill (pulsing dot) when foreground and ≤ 90 s; "Last seen 4 min ago" soft pill (clock) otherwise; ticking label updated client-side every 15 s; never "offline" |
| Last known position | `other.location` | "Updated 4 min ago" + formatted coords (`47.3220, 5.0415`, 4 decimals) + accuracy if > 100 m ("± 250 m"); "No location yet" + "It appears here once their app shares a position." when null |
| Battery | `other.batteryPct`, `other.charging` | "78% ⚡" / "78%" / "—" when null |
| Heart rate | `other.heartRate` | Hidden in the UI for now (model keeps the field) |
| Paused | `other.sharing.locationEnabled === false` | Whole card becomes the butter "Sharing is paused" notice: "They're not sharing their location or status right now." (location, battery, HR already null from the API) |

`self` (the caller's own raw status) is not shown as a card on Home — it powers the Live map page and Settings. Both people's Home loads `GET /status` the same way.

### 6.2 Live map page (`/map` — page, not a bottom-nav tab; latest spots only, same for both people)

- **Entry points:** the "Open the live map" card on Home (subtitle: "Updated 4 min ago" / "Sharing is paused" / "No location yet" / "See where you both are") and Settings → Sharing → "Open the live map". The page has a "‹ Home" back link, eyebrow "live location", title "Live map", and keeps Home highlighted in the dock.
- **Library & skin (2026-12-26, [ADR-0008](./adr/0008-vector-map-openfreemap.md)):** **MapLibre GL JS 6.23** loaded with the dynamic `import('#lib/client/map/mapkit.ts')` only when a map mounts (Leaflet removed). **Vector tiles + glyphs:** OpenFreeMap (`https://tiles.openfreemap.org/planet`, TileJSON with per-date tile URLs, OpenMapTiles schema, minzoom 0 / maxzoom 14 overzoomed to 19; glyphs at `/fonts/{fontstack}/{range}.pbf`, only Noto Sans Regular/Bold/Italic are used). No API key, no third-party style or sprites at runtime. **Style is ours:** `style-light.json` / `style-dark.json` in `src/lib/client/map/` (91 layers), generated by `scripts/build-map-style.mjs` (`npm run map:style`) from OpenFreeMap's Liberty style and recoloured to the app's Sticker & Ink tokens — light: paper land `#f8f1e2`, warm buildings, mint parks, sky water, white minor roads, butter primary/trunk and soft-coral motorway fills with **ink casings**, ink place labels with cream halo; dark: midnight-paper land `#131118`, deep-blue water, dark-mint parks, sunken buildings, butter/coral roads with near-black casings, light ink labels. POI icons, shields, area patterns, hatches and 3D buildings are dropped for a calmer, flatter sticker look. The style follows `prefers-color-scheme` (`watchColorScheme` → `setStyle`; accuracy layers are re-added on every `style.load`). MapLibre's worker is a Vite `?url` asset wired with `setWorkerUrl` (507 KB, 145 KB gzip; CSP `worker-src 'self'`, `connect-src https://tiles.openfreemap.org`). Attribution control (bottom-left, restyled card) shows OpenFreeMap / OpenMapTiles / OpenStreetMap; `NavigationControl` (zoom only) sits bottom-right as a sticker control; rotation gestures are disabled. The page footer reads "Map data © OpenStreetMap contributors · Tiles by OpenFreeMap. Locations refresh only while each person's app is open."
- **Markers only — no tracks/history (dropped 2026-12-26).** `MapView` takes `layers` of `{ marker, theme, label }`:
  1. **You (sky)** — `status.self.location` (your latest uploaded sample), with an accuracy circle when `accuracyM` is known.
  2. **{otherName} (coral)** — `status.other.location` (their latest sample, already filtered by their sharing switches; `null` when they paused or never shared → no coral marker).
  3. **Precise pins:** each spot is a custom teardrop SVG pin (44×56, fill `var(--sky)` / `var(--coral)`, 2.5 px ink outline, cream halo + theme dot in the head, hard offset shadow) added as a MapLibre `Marker` with `anchor: 'bottom'`, so its pointed tip sits exactly on the coordinate; an 11 px ink-ringed **ground dot** (`anchor: 'center'`, non-interactive) marks the exact spot under the tip. Accuracy (when `0 < accuracyM < 25 km`) is a 72-point geodesic polygon in the `accuracy` GeoJSON source with `accuracy-fill` (theme colour at 0.16) and `accuracy-line` (2 px at 0.85), added above the base layers and re-added after every style reload.
  4. **Framing (`fitMapPadded`):** `map.fitBounds(bounds, { padding })` with **15% of the container width on left and right, 15% of the height on the bottom, and `max(15% of the height, pin height + 10 px)` on top** so the pin heads are never clipped; `maxZoom: 15` (two pins metres apart do not over-zoom); a single pin is centred at z15. The initial frame runs when the map first has pins, whenever `fitKey` changes, and whenever a pin that was not on the map before appears (e.g. the other person starts sharing) — so both pins are always visible and never hug the borders. A 517×342 px container put the coordinates at x = 78 px / 439 px (15.1% from each side) and y = 103 px / 254 px. The recenter button re-runs the same fit with animation. No markers → overlay "No positions yet."
- **Header/sentence:** presence pill for the other person (when they share) and one short line: "{name}'s last spot: 48.8600, 2.3600 · 20 min ago" / "{name} isn't sharing their location." / "No location from {name} yet."
- **Legend:** ghost pills "You · 2 min ago / off / no spot yet" (sky dot) and "{name} · 1 min ago / off / no spot yet" (coral dot). No track chips.
- **Request update! (both people):** a compact row under the legend — "Sends {name} a notification to share a fresh spot." + sky button **Request update!** → `POST /telemetry/request` → push `{ type: "location_request", title: "Location request", body: "<name> has requested a location update" }` to the other person's subscriptions (see [06 §2.3](./06-notifications-and-push.md)). Success → toast "Request sent", button "Request sent" (disabled) for 15 s, and one follow-up `refresh()` after 8 s; the regular 30 s poll picks up the new spot. `sent: 0` → "Couldn't send — {name} has notifications off."; `push_disabled` → "Notifications are not set up on this server."; 429 → standard rate-limit message. On the recipient side the SW posts `location-request` → `telemetry.refreshNow()` (heartbeat + immediate sample when visible & sharing on; if backgrounded, the request is honoured when the app becomes visible, e.g. tapping the notification opens `/` and the sampler takes an immediate fix).
- **Your sharing card (under the map, identical for both):** when `self.sharing.locationEnabled` — "Sharing is on", "Updates every 5 min while this app is open. {name} can see your location.", **Share now** (immediate sample), short geolocation hint when blocked/unavailable/timeout/error (`geoStatus`), and "Only while this app is open · N spots in the last 24 h · M waiting to upload." When paused — butter pause tile "Your location is off" / "{name} can't see your location. Turn it on in Settings → Sharing to share again." + "Sharing settings" link.
- **Refresh:** every 30 s while visible: `GET /status` (`self` + `other`; `telemetry.applyExternalSharing(self.sharing)`). Responses stay in memory; the next poll drops a marker that is no longer shared.
- **States:** loading skeleton · error with no data ("Couldn't load the map" + Try again) · no markers ("No positions yet.") · offline (in-memory markers, banner from the shell).
- **Copy review (2026-12-26):** the page copy was shortened to the lines above — no "you two, on the map" eyebrow, no "keeping their location to themselves" phrasing, no track explanations; the footer reads "Map data © OpenStreetMap contributors · Tiles by OpenFreeMap. Locations refresh only while each person's app is open."
- **Performance:** a single map instance per mount; MapLibre GL + the style JSON are a dynamic chunk (~1.07 MB / 272 KB gzip) plus the worker asset (507 KB / 145 KB gzip) — never in the initial bundle; the map resizes itself (`ResizeObserver`); markers are rebuilt from the polled status (at most 4 DOM nodes).
- **Privacy & tile policy:** map data is in memory only; requests go only to `tiles.openfreemap.org` (TileJSON, vector tile `.pbf`s, glyph `.pbf`s) and reveal the viewer's IP and the viewed area (via tile coordinates) to OpenFreeMap — noted in [08](./08-security-privacy.md). No API key, no cookies set by the tile host; attribution is shown in the map control and footer. `Referrer-Policy` stays `strict-origin-when-cross-origin`, so the tile host sees only the origin (`https://annoy.example.com`), never the path or an invite code ([13 DR-09](./13-design-review.md)). No prefetching. Self-hosted tiles (e.g., a pmtiles file + MapLibre) remain the future option for zero third-party requests.

### 6.3 Picture History map (`/history` → Map tab, both roles)

A **second, separate map** — not telemetry, not the live position. It plots pictures from the shared thread that were sent with a location:

- **Data:** `GET /api/v1/history/photos?limit=100` (`before` paging) — each picture's `location` (`lat`, `lon`, `accuracyM`, `source: exif｜device`) comes from the `messages.photo_*` columns (migration 0002). It is written once at send time from the composer's location toggle (EXIF GPS from the photo first, else the sender's device location at send time; nothing when the toggle was off or neither was available — [05 §2.3](./05-pwa-client.md#23-composer-sheet), [05 §7](./05-pwa-client.md#7-client-side-image-pipeline)).
- **Library & pins:** `PhotoMap.svelte` uses the same MapLibre GL + OpenFreeMap themed vector map (`mapkit.ts`, dynamically imported only when the Map tab mounts). Markers are **precise photo pins**: `.photo-pin` is a 52×64 teardrop SVG (`anchor: 'bottom'`) whose tip is the picture's coordinate, with the 30 px circular thumbnail (`media.thumbUrl`) in its head, ink outline, hard shadow; the selected pin gets a coral outline and scales 1.14× from its tip. Initial framing and the fit-all button use `fitMapPadded` with 15% padding per side, top headroom for the 64 px pin head, `maxZoom: 14` (single pin → z14); the fit re-runs when the mapped seqs change. Footer credits "Map data © OpenStreetMap contributors · Tiles by OpenFreeMap".
- **Interaction:** the map (56 dvh, max 600 px) is followed by a **horizontal photo rail** of every located picture (snap-scroll cards, 152 px wide: thumb, "You/Sam · just now", caption, coordinates). Tap a pin → the picture is selected (coral ring) and its rail card scrolls into view; tap a rail card → the detail sheet (`MessageDetail`) shows the full image, caption, the **Saved location** box (coordinates, "From the photo's own GPS tags" or "From the sender's device location · ± N m") with a **Map ↗** link to OpenStreetMap, read state, Save image, and Delete when allowed. Opening an incoming unread picture marks the other person's messages up to it read.
- **Limit (2026-12-26):** the map (pins + rail + tab badge) shows only the newest `Me.config.historyMapLimit` located pictures — default **30**, configurable 1–100 per person in Settings → History (`users.history_map_limit`, migration 0005, `PATCH /me`). The timeline is not limited. When located pictures exceed the limit the footer says "newest X of Y located pictures (change the limit in Settings)"; otherwise "X of Y pictures have a location".
- **Scope rules:** picture locations are shared between the two people like messages; they are **not** covered by the Location master switch or "Delete location history" (those govern `location_samples`). A picture's pin disappears only when that picture message is deleted (either person can delete any picture). Pictures without a location still appear in the Timeline but not on this map.
- **States:** no pictures → "No pictures yet"; pictures but none located → "No locations saved yet"; map hint "Tap a pin or a picture to open it."; loading/error/offline follow the rest of History (offline uses cached pictures, map tiles need network). The History **Timeline** is now a Locket-style grid of square tiles grouped by month ("December 2026") instead of a list of rows.
- **Privacy:** OpenFreeMap tile/glyph requests behave as on `/map` (`strict-origin-when-cross-origin` referrer, no coordinates sent to OpenFreeMap except implicitly via tile coordinates; the "Map ↗" link is a plain user-initiated navigation to openstreetmap.org). Picture locations are never part of push payloads and never enter `location_samples`.

---

## 7. Heart rate & COROS

> **Status update:** the heart-rate UI (status-card tile, Sharing → "Share heart rate" switch, Settings → "Heart rate" manual log) is **hidden for now** at the owner's request ([13 DR-25](./13-design-review.md)). Everything below still exists server-side — `sharing_settings.share_heart_rate` (default on), `heart_rate_samples`, `POST /telemetry/heart-rate` (owner ingest, kept for the future COROS slot), and `self.heartRate` / `other.heartRate` in `/status` (null when not shared) — and the status card simply omits the tile. Re-enabling is a UI-only change.

**v1: slot only.**
- Schema: `heart_rate_samples`; API: `POST /telemetry/heart-rate` (manual source) and the `heartRate` field in `/status`; UI: row on the status card that shows "—" when there is no shared sample.
- No COROS automation, no scraping, no reverse-engineering of the app database (rejected in the original chat as fragile and undocumented).
- The manual "Log a reading (bpm)" field in Settings was implemented and then hidden together with the rest of the heart-rate UI; the endpoint (`source:"manual"`) remains for the future importer and tests. The `other` `/status` payload keeps `heartRate` (null unless shared and a sample exists).

**Future ingestion options (analysis carried over from the chat)**

| Option | What it gives | Feasibility | Verdict |
|---|---|---|---|
| **COROS Partner API** | OAuth, daily health data, workouts, FIT downloads | Official, but intended for established platforms — needs an application/approval; not a self-serve personal API | Best clean route **if** access is granted; implement as a server-side importer writing `heart_rate_samples` with `source:'coros'` |
| **Manual export from the COROS app** | FIT files of recorded activities (GPS + HR samples during workouts), not daily continuous HR | Workable today with no approval; files can be uploaded to a server-side import endpoint and parsed (e.g., with a FIT parser) | Good pragmatic fallback for workout HR; gives "latest recorded HR" and history while exercising |
| Health Connect / Apple Health / watch companion apps | Rich HR data | Not reachable from a PWA; Health Connect is Android-only and needs a native app | Out of scope while PWA-only |
| Reverse-engineering the COROS app database | Potentially full data | Breaks with every app update; privacy/ToS risk | **No** |

The UI and API stay unchanged regardless of which ingestion path is chosen later.

---

## 8. Privacy considerations specific to telemetry

- Location history is the most sensitive data in the app — and it is **mutual**: each person shares their own latest location/battery with the other under their own switches (permission prompt from a tap; retention 30 days; one-tap pause; one-tap delete of their own history).
- The API exposes **only each person's latest spot** (`self.location` raw for yourself, `other.location` filtered by the other's switches); older samples are never returned by any endpoint (track endpoint removed). Nothing is exported to anyone else.
- No location data in logs, no location data in push payloads, no location data in IndexedDB.
- **Picture locations are separate from telemetry samples:** a picture's location is stored on the message (`messages.photo_lat/photo_lon/photo_accuracy_m/photo_location_source`) only when the sender left "Save location with this picture" on (EXIF GPS first, else device location; off = none). Both people can see it in the message detail and History; it is not removed by "Delete location history" or by pausing sharing, and it is deleted with the message. The stored WebP never contains EXIF.
- Backups contain location data for both people (samples and picture locations): keep them on systems only the pair controls and apply the same retention to backups (7 daily / 4 weekly means up to ~4 weeks of history can persist in backups after a delete — the Data & backups card says so, available to both people).

---

## 9. Future: native Android companion (out of scope now)

When all-day 5-minute history and the home-screen drawing widget matter enough to justify a small Kotlin app, it plugs into the **same API and schema** with no breaking changes:

| Native piece | Uses |
|---|---|
| Foreground location service (`FusedLocationProviderClient` + persistent notification + `ACCESS_BACKGROUND_LOCATION`) sampling every 5 min | `POST /telemetry/locations` with `source: "native"` samples (same `clientId` idempotency) |
| `ConnectivityManager` / `WorkManager` batch flushing when offline | Outbox in Room, batch upload identical to the PWA's |
| Heart-rate import via COROS (if available) | `POST /telemetry/heart-rate` or server-side importer |
| `AppWidgetProvider` drawing widget | Fetches latest `kind: "drawing"` media via `/api/v1/media/{id}` with a device token, updates on push hint (`ntfy` or Web Push via FCM in the native app) |
| Battery / Doze handling | Heartbeats on its own schedule; same 90 s presence semantics |

This is why the telemetry API is device-scoped (`device_id`, `client_id`) and why message `kind` already includes `drawing`. No native work is planned in this milestone set.

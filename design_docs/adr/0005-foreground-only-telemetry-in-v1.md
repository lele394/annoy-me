# ADR-0005 — v1 telemetry is foreground-only (5-minute sampling while a PWA is open)

- **Status:** Accepted · **amended 2026-12-26** (symmetric — both people share, each with their own switches and outbox)
- **Date:** 2026-12-25
- **Related:** [07](../07-telemetry-map-heart-rate.md) · [01 §3](../01-product-scope.md#3-scope-decisions) · [13 DR-40](../13-design-review.md)

## Context

The original chat's telemetry design assumed a native Android app: `FusedLocationProviderClient`, a foreground location service, Room local storage, batching every 15–30 min, **288 samples/day at 5-minute intervals**, and ideally COROS heart rate.

The architecture is now a PWA on both sides ([ADR-0001](./0001-single-pwa-for-both-partners.md)). In a PWA:
- Geolocation works only while the page is alive and visible; iOS and Android suspend background tabs.
- There is no usable background geolocation API in service workers; Periodic Background Sync is Chromium-only, OS-scheduled and cannot obtain location anyway.
- There is no web API for Health Connect / Apple Health / watch data.

So a 24/7 all-day 5-minute track is **not achievable in v1** without a native app.

## Decision

1. **v1 collects location only while *that person's* PWA is visible, open and their `locationEnabled` is on**, using one-shot `getCurrentPosition` per tick (not continuous `watchPosition`) at a configurable interval defaulting to **5 minutes**, plus an immediate sample when sharing is enabled, when the app refocuses with a stale last sample, and when the other person presses **Request update!**. *(Amended 2026-12-26: both people run the same sampler with their own `sharing_settings` row; live-map tracks were dropped the same day — only each person's latest spot is shared, and older samples are never returned by the API.)*
2. Samples are queued in an **IndexedDB outbox** and flushed in idempotent batches (`POST /telemetry/locations`, deduped by `(deviceId, clientId)`, checked against the caller's own epoch/sharing); the server drops samples when that person's sharing is off and their client clears the outbox.
3. Presence (60 s heartbeats, 90 s window) and battery (`navigator.getBattery()`, where supported) round out **each person's** status card as seen by the other (`GET /status` → `self` raw / `other` filtered by that person's switches).
4. The UI states the limitation plainly for both people ("Updates every 5 minutes while this app is open on screen"; "Positions are recorded only while each person's app is open and sharing is on.").
5. **The API, schema and status aggregation are native-ready**: samples carry `device_id`, `client_id`, `source` (`pwa` now, `native` later); heart rate has a table + endpoint slot. A future Kotlin companion can post all-day samples and power the home-screen drawing widget with **no breaking API change**.
6. Automated COROS ingestion is deferred; the heart-rate slot shows "—" unless a manual (or future imported) sample exists.

## Consequences

**Positive**
- Ships the map/status experience with zero native code and no special permissions beyond the browser geolocation prompt.
- Battery impact is small: one GPS fix every five minutes only while the screen is on.
- No privacy surprises: nothing is collected when the app is closed.
- The upgrade path (native collector) is additive.

**Negative / accepted costs**
- History is sparse: it only reflects periods when he had the app open. "Whole day at 5-minute intervals" is **not** delivered in v1.
- If he expects continuous tracking, he must keep the PWA open (impractical all day) or wait for the native companion.
- The partner's map may show "Updated 3 h ago" often; the UI frames this honestly rather than faking liveness.

## Alternatives considered

| Alternative | Why not |
|---|---|
| Keep the continuous tracking requirement and build native Kotlin now | Contradicts the single-PWA / no-native decision for v1; adds a second codebase, permissions and background-service complexity |
| Periodic Background Sync in Chrome | Cannot access geolocation from the service worker; intervals are OS-controlled; not on iOS |
| Coarse background tricks (push-triggered wake to sample) | Service workers cannot get a fresh geolocation fix reliably; would produce misleading data |
| Hide the limitation and show the last known position as "live" | Dishonest UX; rejected |
| Drop location entirely from v1 | The map/status card is a core part of what she asked for; foreground sampling still delivers useful "where is he right now / earlier today" value |

# ADR-0001 — One PWA for both partners; no widgets for now

- **Status:** Accepted
- **Date:** 2026-12-25
- **Related:** [01 §3](../01-product-scope.md#3-scope-decisions) · [05](../05-pwa-client.md)

## Context

Her phone is an iPhone. He refuses to deal with Apple's distribution machinery (developer account, signing, TestFlight, review) and she should be able to install without any of it. His phone is Android. The original chat started with "website for her + simple Android app for me", explored native Android + ntfy/FCM/UnifiedPush, and ended by recommending **one PWA for both**, with the caveat that native-only features (home-screen drawing widget, reliable background GPS) would need a small Kotlin app later.

The current brief fixes the technology as **Node.js** and says: **progressive web app, widgets dropped for now**.

## Decision

1. Build **one installable PWA** (SvelteKit, see [ADR-0002](./0002-node-sveltekit-sqlite-stack.md)) that serves both roles from the same origin. Her install path is Safari → Share → **Add to Home Screen**; his is Chrome → **Install app**.
2. **No native apps in v1** and **no home-screen widgets** (dropped for now).
3. The drawing canvas (her side of the old drawing-widget idea) survives only as a **stretch phase** (M5b), producing a `drawing` message through the same pipeline as pictures.
4. Anything that needs native code — all-day background GPS, home-screen widgets — is explicitly deferred to a future native Android companion, and the API/schema are designed so it can be added without breaking changes (device-scoped telemetry, `kind: drawing`, bearer/web-push-compatible push abstraction).

## Consequences

**Positive**
- One codebase, one deployable (Node), one UI framework to maintain.
- She installs with zero Apple involvement; no $99/year, no 7-day provisioning expiry, no review.
- No app stores, no signing, instant updates.
- Her iOS feature set (push when installed on iOS 16.4+, photos, canvas, map, install) is fully covered by the PWA.

**Negative / accepted costs**
- No home-screen widgets until a native app exists.
- No reliable background geolocation: v1 telemetry only collects while his PWA is open and visible ([ADR-0005](./0005-foreground-only-telemetry-in-v1.md)).
- iOS PWAs have platform quirks: must be installed to receive Web Push, storage is cleared if the icon is deleted, no background sync.
- Android PWA push depends on Chrome's connection to FCM (no Google-free option without ntfy/native).

## Alternatives considered

| Alternative | Why not now |
|---|---|
| Native Android (Kotlin) + iOS PWA | Best capabilities (widgets, foreground-service GPS) but two codebases and more work; the brief says PWA and drops widgets |
| Flutter / React Native for both | One codebase, but iOS still hits Apple distribution (TestFlight/App Store/free-profile expiry); worse fit for "no Apple hoops" |
| Native Android + ntfy Android client only (no PWA for him) | He'd still need a PWA/site for her and a second UI for himself; superseded by the single PWA |
| Existing couple apps (Tuyo, Togetherly, Poffli, Locket…) | Not self-hosted / not customisable; evaluated in the chat |

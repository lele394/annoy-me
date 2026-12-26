# ADR-0004 — Web Push (VAPID) is the default notification channel; self-hosted ntfy is an optional provider

- **Status:** Accepted · **amended 2026-12-25** (reciprocal push — see Decision 1)
- **Date:** 2026-12-25
- **Related:** [06](../06-notifications-and-push.md) · [02 §3.1](../02-architecture.md#31-one-person-sends-a-regular-notification--the-other-gets-woken) · [13 DR-28](../13-design-review.md)

## Context

The chat explored the full spectrum of push options:

- **FCM** — easiest for a native Android app, but needs a Firebase project (Google account, app registration, `google-services.json`, service-account key) and is not self-hosted.
- **UnifiedPush + self-hosted ntfy** — Google-free for Android with the ntfy Android client; iOS still requires APNs for Web Push.
- **ntfy sweet spot** — self-hosted ntfy + ntfy Android app, ~0–1 % battery over 17 h per the ntfy author's measurement, near-instant; then using ntfy as a typed message carrier with an AES-256-GCM sealed envelope.
- **Own persistent socket / foreground service** — native Kotlin only.
- **Web Push for her Home-Screen PWA** — the only option on iOS, no Apple Developer account.

Then the architecture changed to **one PWA for both** ([ADR-0001](./0001-single-pwa-for-both-partners.md)). A PWA cannot subscribe to ntfy while closed, and on Android its notifications already travel through Web Push via Chrome's push service. That makes **Web Push the only mechanism that can wake both installed PWAs without extra infrastructure**.

## Decision

1. **Web Push with VAPID** (`web-push` npm package, `aes128gcm` payload encryption) is the default and only required notification channel in v1. *Amended with reciprocal messaging (2026-12-25):* it targets the **recipient's** device subscriptions — partner → owner, owner → partner — and both people can subscribe and receive pushes (the partner via iOS 16.4+ Home Screen app on iPhone). The original v1 decision targeted only the owner's devices because the partner was the only sender ([13 DR-28](../13-design-review.md)).
2. Push payloads are **hints** (kind, seq, short text subject to preview, deep link), never the source of truth. Job queue in SQLite (`push_jobs`) with retries and automatic disabling of dead subscriptions; job creation is in the same transaction as the message; delivery failures never fail the message.
3. **No Firebase project, no UnifiedPush, no service-account credentials.** The browser picks the push endpoint; VAPID keys are generated locally (`web-push generate-vapid-keys`).
4. A **`PushProvider` abstraction** (`webpush` | `ntfy`) keeps delivery pluggable.
5. **Self-hosted ntfy** remains a **specified, optional future provider** (separate hostname `push.example.com`, random topic, Bearer token, `deny-all` default, AES-256-GCM sealed envelope with key ids and rotation). It is for a Google-free alert path on his Android phone via the ntfy Android app (tap → open PWA Home → sync), or for a future native client. It is **not enabled in v1** because it doesn't remove any dependency for the PWA and adds another server + app.
6. `silent` messages never create push jobs.

## Consequences

**Positive**
- Works with closed apps on both platforms (iOS Home Screen PWA 16.4+; Android Chrome), battery-efficient, no server connection to phones.
- No third-party developer account; the only third parties are the browser push services that Web Push inherently uses.
- Payloads are encrypted end-to-end to the browser; Apple/Google see ciphertext + timing only.
- Swapping or adding ntfy later is a provider change plus config, not a redesign; the envelope/protocol spec is already written and tested as pure functions.

**Negative / accepted costs**
- Push infrastructure is not self-hosted: Apple/Google transport the (encrypted) hints; delivery is best-effort.
- On iOS, Web Push only works for Home Screen web apps on 16.4+ with user-granted permission from a tap; no rich notification features (actions/images).
- On some Android OEMs, battery optimisation can delay Chrome's push delivery.
- ntfy path is deferred, so his alerts rely on Google's push transport in v1 unless/until the optional provider is enabled.

## Alternatives considered

| Alternative | Why not as the v1 default |
|---|---|
| FCM directly | Requires a Firebase project/account and only fits a native Android app; pointless for a PWA |
| UnifiedPush / ntfy Android client as primary | Needs the ntfy app + server; the PWA can't receive ntfy while closed, so Web Push is still needed for the inbox deep link and any iOS usage |
| Own WebSocket/TLS persistent connection from a native app | Needs a native foreground service and more battery; out of scope while PWA-only |
| ntfy now (additional channel in v1) | Extra server + config + another app for him to install; no benefit over Web Push for the PWA-only scope; kept one config flag away |

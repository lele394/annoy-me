# 06 — Notifications, Push & Sync

This document covers how a tap on "Send" on either phone becomes a buzz on the other person's phone: the delivery model, the default **Web Push** channel, the pluggable provider interface, the optional self-hosted **ntfy** channel with its AES-256-GCM envelope, and how clients stay in sync. It implements [ADR-0004](./adr/0004-web-push-default-ntfy-optional.md).

> **Reciprocal since the 2026-12-25 update:** both people send and receive every kind. Push jobs fan out to the **recipient's** subscriptions — partner → owner's devices, owner → partner's devices — and both roles get the same subscription flow (`PushNotice` on Home, `PushControls` in Settings). A side simply gets no push while it has no registered subscription (or the kind is `silent`).
>
> **Spicy never notifies (v0.2.0):** the end-to-end encrypted Spicy section has **no notification/ping features at all**. Adding a Spicy picture, a caption or a shared note calls only the `/api/v1/spicy/*` endpoints (separate tables + ciphertext files); it never creates `messages`, `push_jobs`, subscriptions or service-worker push messages, and there are no notification previews to leak. Unlocking/creating a countdown or any other section behaviour is unchanged. There is no "Spicy" push type and the service worker does not know Spicy exists (it never caches `/api/*`, including Spicy ciphertext).

---

## 1. Delivery model

**Rules**

1. **The database is the source of truth.** A message is committed before any push is attempted. Push jobs never hold up the `POST /messages` response.
2. **Push payloads are hints/doorbells.** A Web Push payload carries just enough to render a notification (`seq`, `kind`, title, short body, deep-link URL). The app fetches the real message (and media) from `/api/v1` with the session cookie.
3. **At-least-once delivery of hints, exactly-once display.** Push services may duplicate or drop; the notification `tag: "msg-<seq>"` collapses duplicates, and sync by `seq` prevents duplicate messages.
4. **Best-effort by design.** If every push fails, nothing is lost: the next sync shows the message. Failed deliveries are visible to the owner in Settings → Devices & notifications.
5. **Silent means silent.** `kind: "silent"` messages never create push jobs and never touch the service worker.

### Channel matrix

| Recipient | v1 default | Optional / future | Notes |
|---|---|---|---|
| Owner (Android, installed PWA in Chrome) | **Web Push** via the browser's push service (Google FCM endpoints, no Firebase project of ours) | Self-hosted **ntfy** → ntfy Android app (Google-free, AES-GCM sealed) | Both can be on at once; the owner can choose one; receives pushes for partner → owner messages |
| Owner (desktop browser, dev) | Web Push (works in Chrome/Edge/Firefox) | — | For testing |
| Partner (iPhone Home Screen PWA) | **Web Push** via Safari/APNs | — | Receives pushes for owner → partner messages; iOS Web Push requires iOS 16.4+ + Home Screen install + permission. In a plain Safari tab she sees "Add to Home Screen for notifications" and gets no pushes |
| Partner (desktop/Android browser) | Web Push | — | Same subscription flow (`PushNotice` / `PushControls`) |

Who gets a job is decided by **recipient = the other user** (`sender_id === usr_owner ? usr_partner : usr_owner`); only that user's non-disabled subscriptions receive a `pending` job.

---

## 2. Web Push (default provider)

### 2.1 Keys & setup

- VAPID key pair generated once during `npm run setup`: `npx web-push generate-vapid-keys` → `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`; `VAPID_SUBJECT=mailto:<owner email>` (or the app origin URL).
- The public key is exposed to signed-in clients in `GET /me` → `config.vapidPublicKey` (and baked into the service worker build for `pushsubscriptionchange`).
- Server calls `webpush.setVapidDetails(subject, publicKey, privateKey)` once at boot. The private key never leaves `.env` on the server.

### 2.2 Subscription lifecycle

1. Client subscribes with `pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })` → gets `endpoint` + `keys.p256dh` + `keys.auth`.
2. `POST /api/v1/push/subscriptions` upserts by `endpoint` (reassigns to the current device, clears `disabled_at`/`failure_count`).
3. Client re-POSTs on every launch, on reconnect and whenever the app returns to the foreground (`visibilitychange → visible`, `pageshow`, `online`, throttled 30 s) plus a 15-minute visible safety poll (`syncPush`; cheap upsert that heals key rotation, missed events and server-side disabled rows without a relaunch).
4. On `pushsubscriptionchange` the service worker re-subscribes, POSTs the new endpoint and best-effort DELETEs the rotated-out one. **iOS WebKit does not implement `pushsubscriptionchange`** — there the foreground/boot resync (step 3) is the only healer for a subscription removed by the OS/browser.
5. On logout/unsubscribe: `DELETE /api/v1/push/subscriptions { endpoint }`.
6. Server disables a subscription (`disabled_at`, `disabled_reason`) when the push service answers `404`/`410` (`gone`), after 10 immediate `bad_request` failures (`too_many_failures`), or after 10 jobs that stayed transiently failing for the full 24 h window (`too_many_failures`). Transient push-service failures (5xx/timeouts/network/429) keep the job pending and do **not** mark the subscription unhealthy or disabled while retrying (v0.3.13). The row stays for the device screen; the client can re-enable by re-registering the same or a new endpoint.
7. A device may hold several subscriptions (e.g., reinstalled PWA, multiple browser profiles); each non-disabled subscription gets its own job.
8. `POST /push/subscriptions` returns `{ id, reactivated, previousDisabledReason }`. If the browser still hands back an endpoint the server had disabled with `gone`, the client unsubscribes it and requests a fresh browser subscription once (`registerSubscription()` in `client/push.ts`) instead of endlessly re-registering a dead endpoint.

### 2.3 Hint payload (≤ 4 KB, encrypted end-to-end by Web Push)

The `web-push` library encrypts the payload with `aes128gcm` (RFC 8291/8188) to the subscription's keys; the push service (Google/Apple/Mozilla) only sees ciphertext, the endpoint and timing. VAPID identifies our server to the push service.

The `title` is always the **sender's** display name (whoever sent the message — e.g. "Sam" for the owner's messages, "Alex" for the partner's), so the recipient sees who is buzzing them. `url` is `/?m=<seq>` for both directions.

| `kind` | `preview` | `title` | `body` |
|---|---|---|---|
| `notify` | `true` | sender display name (e.g. "Her") | message text (trimmed; long text clipped to ~180 chars with "…" in the push, full text in app) |
| `notify` | `false` | sender display name | `Sent you something 🙃` |
| `picture` | `true` + caption | sender display name | caption (clipped) |
| `picture` | `true`, no caption or `false` | sender display name | `📷 Sent you a picture` |
| `drawing` | `true` + caption | sender display name | caption (clipped) |
| `drawing` | otherwise | sender display name | `✏️ Sent you a drawing` |
| `silent` | — | — | **no push job at all** |
| `location_request` | — | `Location request` | `<requester name> has requested a location update` |
| test | — | `Annoy Me` | `Test notification — it works! 🔔` |

JSON payload:

```json
{
  "v": 1,
  "type": "message",
  "seq": 42,
  "kind": "notify",
  "title": "Her",
  "body": "thinking of you 🙃",
  "tag": "msg-42",
  "url": "/?m=42"
}
```

**Declarative Web Push envelope (v0.3.13):** every push payload is the legacy hint object above **plus** `web_push: 8030` and a `notification` object for Safari 18.4+ / iOS 18.4+ (`{ title, body, navigate: "<absolute same-origin URL>", tag, data }`; Chat adds `mutable: true` both top-level and inside `notification`, a generic `body: "New message"` and the full legacy hint in `notification.data` so the service worker can decrypt the preview and replace the proposed notification). Safari 18.4+ displays immutable declarative messages natively without starting the service worker (so it is not counted as a silent push and works even if the worker cannot run when the app is closed); Chat falls back to the generic proposed notification if the worker cannot run. Chrome/Firefox/older Safari ignore the declarative keys and handle the top-level legacy fields in the service worker exactly as before. Unknown top-level keys are ignored by the declarative parser. `navigate` is always resolved against `ORIGIN` and never cross-origin.

Test payload: `{ "v": 1, "type": "test" }` + declarative envelope (`title: "Annoy Me"`, `body: "Test notification — it works! 🔔"`, `navigate: "<origin>/"`).

Location-request payload (sent by `POST /telemetry/request` when someone taps **Request update!** on the Live map; goes to the **other person's** enabled subscriptions only, synchronously — not queued, not stored as a message):
```json
{
  "v": 1,
  "type": "location_request",
  "title": "Location request",
  "body": "Alex has requested a location update",
  "tag": "location-request",
  "url": "/"
}
```
The service worker shows it and posts `{ type: "location-request" }` to open windows; the app shell then calls `telemetry.refreshNow()` → heartbeat + an immediate `getCurrentPosition` sample (only when the app is visible and that person's location sharing is on; if backgrounded it runs when the app becomes visible, e.g. after tapping the notification). Tapping the notification focuses/posts `location-request` or opens `/`, which starts the sampler on boot. `sendLocationRequest()` returns `{ sent, failed, errors }`; `sent: 0, failed: 0` means the recipient has no notifications on, `400 push_disabled` means push isn't configured. The endpoint is rate-limited to 5/min per requester.

### 2.4 Sending

```ts
await webpush.sendNotification(
  { endpoint, keys: { p256dh, auth } },
  JSON.stringify(payload),
  {
    TTL: 86400, // 24 hours
    urgency: 'high',
    timeout: 10000,
    contentEncoding: 'aes128gcm',
    ...(payload.type === 'chat' ? { topic: 'chat' } : {})
  }
);
```
- `TTL: 86400` (`PUSH_TTL_SECONDS`, 24 hours; was 1 hour in v0.3.11, originally 600 s) — if the phone is offline for a while (overnight, no signal) the notification is still delivered when it comes back. Chat pushes are coalesced by their `chat` Topic so a long offline gap still produces at most one queued Chat notification; message/Spicy hints keep their per-item tags.
- `urgency: 'high'` — only for user-visible message notifications (the only kind we send), per the Android guidance discussed in the chat.
- `timeout: 10000` — never let a slow push service pin a worker tick.
- `topic: 'chat'` (`CHAT_PUSH_TOPIC`) for Chat doorbells only: the push service replaces an older still-queued Chat notification with the newest one instead of delivering a stale backlog one by one when the device reconnects. Message/Spicy pushes keep their per-item tags (no topic coalescing).
- Due jobs within one batch are sent with bounded concurrency (**4** at a time) so one slow/unreachable device never delays the other devices' notifications.

### 2.5 Job queue & retries

- On message insert (same transaction): for each non-disabled subscription **of the recipient** (the other user), `INSERT OR IGNORE INTO push_jobs (message_seq, subscription_id, provider, status, next_attempt_at) VALUES (?, ?, 'webpush', 'pending', now)`. Silent messages and messages whose recipient has no subscriptions create no jobs.
- **Instant kick:** right after the transaction commits, the service calls `notifyPushQueued()` (`messages.createMessage`, `chat.createChatEnvelope`, `spicy.createSpicyItem`/`createSpicyNote`). Bursts coalesce for ~15 ms, then `drainPushQueue()` runs immediately — no waiting for a timer tick. `notifyPushQueued()` is a no-op until the background worker calls `enablePushKick()` in `startJobs()` (so unit tests calling services directly keep jobs pending until they run `processPushJobs`).
- **Worker (`services/push.ts` + `jobs.ts`):** the timer is a **2 s safety net** (for backoff retries / anything missed) and runs once at boot. `drainPushQueue()` calls `processPushJobs()` in batches until fewer than 20 jobs are due; `processPushJobs` serializes every call through an in-process promise chain, so overlapping ticks/kicks can never SELECT the same pending job twice. Inside a batch, up to **4** due jobs are processed concurrently (one slow endpoint does not block the rest).
  1. Due jobs: `SELECT … WHERE status='pending' AND next_attempt_at <= now ORDER BY id LIMIT 20`.
  2. For each: load subscription; if disabled → `cancelled`. Send via provider.
  3. On success → `status='sent', sent_at=now`; subscription `last_success_at=now, failure_count=0`.
  4. On `404`/`410` → job `failed` (`last_error='gone'`); subscription `disabled_at=now, disabled_reason='gone'`; future pending jobs for it become `cancelled` on next tick.
  5. On `429`/`5xx`/timeout/network error (transient, v0.3.13) → `attempts += 1`; the job stays **pending** with `next_attempt_at = now + backoff`, backoff **30 s, 2 min, 10 min, 30 min, 1 h, 6 h** (the 6 h step repeats) until it is older than the 24 h push TTL window (`created_at + 86_400_000 <= now`), only then does it become `failed` (`last_error` code). While retrying, the subscription is **not** counted unhealthy or disabled (`failure_count`/`disabled_at` untouched) — a push-service or uplink outage must not silence notifications until the app reopens. When a job finally expires, `failure_count += 1, last_failure_at = now`; 10 expired jobs disable the subscription with `too_many_failures`.
  6. On `401`/`403` from the push service → treat as configuration problem: job `failed` (`last_error='unauthorized'`), do **not** disable the subscription, surface a banner in Settings ("Push credentials rejected — check VAPID keys"). On `400`/other `4xx` (`bad_request`, e.g. malformed subscription keys) → job `failed` immediately (no retry), `failure_count += 1`; 10 of those disable with `too_many_failures`.
- Job states are exposed in `GET /devices` only as aggregate (`pushHealthy`, `pushLastError`), keeping the API small.
- Test notifications bypass the queue: `POST /push/test` sends `{type:"test"}` synchronously to the caller's subscriptions with a 10 s timeout and returns `{sent, failed, errors}`.

### 2.6 Service worker handling

See [05 §4](./05-pwa-client.md#42-events) for the handler shapes: `push` → `showNotification` with `{ body, tag, icon, badge, data:{url, seq, kind}, navigate, timestamp }` + `postMessage('push-received')` to open windows (or `{ type: 'location-request' }` for a location request); `notificationclick` → focus existing window and post `open-message` (or `location-request`) or `openWindow('/?m=<seq>')` / `openWindow('/')` (the worker's own fallbacks are `/?m=<seq>` / `/`; legacy `/inbox?m=` links still redirect to Home). The `push` handler accepts both payload shapes: classic/legacy JSON in `event.data` (all non-Apple browsers and Safari < 18.4) and a **mutable Declarative Web Push** event on Safari 18.4+ (`event.data === null`, proposed `Notification` in `event.notification`, legacy hint in `notification.data` — Chat decrypts its preview line and calls `showNotification` to replace the generic "New message" fallback). Every `showNotification` also passes Safari's `navigate` (absolute same-origin deep link) so tapping opens the target even when WebKit doesn't deliver `notificationclick`; other browsers ignore it.

Unread app-icon badge: the page calls `navigator.setAppBadge?.(unreadCount)` (and `clearAppBadge()` at zero) whenever the unread count changes while the page is alive. The service worker does not set badges (no reliable unread count inside the SW).

### 2.7 Platform specifics & troubleshooting

| Platform | Requirement / quirk |
|---|---|
| iOS 16.4+ Home Screen web app | Must be installed to the Home Screen; permission can only be requested from a user gesture; no push in a plain Safari tab; deleting the icon removes the subscription/storage (re-invite needed); Focus modes may delay notifications; payload support is basic (no actions/images) — our hint-only design fits. **WebKit drops push subscriptions without firing `pushsubscriptionchange`** (silent-push rule after 3 pushes without a notification, OS updates, powered-off deliveries, known WebKit bugs); `getSubscription()` then returns `null` and only a page-side `syncPush()` can re-subscribe — done on every boot and every foreground/pageshow/online resume (v0.3.13). Declarative Web Push (iOS 18.4+) shows message/Spicy/location/test notifications natively without the service worker and is exempt from the silent-push penalty; Chat uses a mutable declarative fallback plus SW preview replacement. iOS ≤ 17.4 has a WebKit bug where notifications only arrive while the app is open — fixed in iOS 17.5, so update iOS if that's the device. |
| Android Chrome | Works in browser tab or installed PWA; prompt through `Notification.requestPermission()`; if Chrome's notifications for the site were denied, only site settings can re-enable; OEM battery savers may delay background delivery (Settings → Apps → Battery → Unrestricted); re-installing the PWA yields a new subscription |
| Desktop Chrome/Firefox/Edge | Works; handy for development and the test button |
| Push services | Apple APNs (via Safari), Google FCM (via Chrome), Mozilla autopush (Firefox): the browser picks the endpoint; we never create a Firebase project |

Manual acceptance tests for real devices are listed in [09 §4](./09-roadmap.md#4-test-strategy).

---

## 3. Provider abstraction

```ts
// src/lib/server/services/push/provider.ts
export interface PushTarget {
  id: string;                 // push_subscriptions.id (or ntfy pseudo target)
  provider: 'webpush' | 'ntfy';
  deviceId: string;
  userId: string;
  endpoint: string;           // Web Push endpoint or ntfy server URL
  keys?: { p256dh: string; auth: string };
}

export interface PushProvider {
  readonly name: 'webpush' | 'ntfy';
  /** Send one hint. Throws PushError with a classified code. */
  send(target: PushTarget, hint: PushHint, opts?: { test?: boolean }): Promise<void>;
}

export type PushErrorCode = 'gone' | 'rate_limited' | 'server_error' | 'timeout' | 'network_error' | 'unauthorized' | 'bad_request';
```

- `webpush` is always registered when `PUSH_ENABLED=true`.
- `ntfy` is registered only when `NTFY_ENABLED=true` (see §5); it fans out to the owner's ntfy topic for every non-silent message **in addition to** Web Push (the owner decides which notifications to keep enabled on the phone).
- Job creation iterates enabled providers for owner subscriptions; the schema already has `push_jobs.provider`.

---

## 4. Presence & heartbeats

- Both PWAs send `POST /api/v1/devices/self/heartbeat` every **60 s while visible**, on mount, and on `visibilitychange → visible`. On hide they send one last best-effort heartbeat with `appState: "background"` (`fetch(..., { keepalive: true })`).
- Owner heartbeats include `batteryPct` and `charging` from `navigator.getBattery()` (Android Chrome; silently omitted where unsupported).
- The heartbeat response carries the current `sharing` settings, so the owner's client learns about a paused/disabled sharing state within a minute even if changed from another device.
- Presence window = **90 s**. Partner UI shows "Active now" only if `appState === 'foreground'` and `now − lastSeenAt ≤ 90 s`; otherwise "Last seen X ago". **An expired heartbeat is never rendered as "offline"** — phones suspend apps without warning.
- Heartbeats are cheap single-row updates; no heartbeat history is stored.

---

## 5. Optional self-hosted ntfy provider (future add-on, specified now)

This preserves the self-hosted, Google-free channel from the original chat. It is **not needed for the PWA-only v1**: a PWA cannot subscribe to ntfy in the background, so Web Push remains the channel that wakes a closed PWA. ntfy is useful when the owner wants notifications without Google's push infrastructure: the **ntfy Android app** (F-Droid/GitHub) keeps its own connection to the self-hosted ntfy server and shows a generic "tap to open" alert.

### 5.1 Architecture

```text
Her PWA ──POST /messages──▶ Node server ──stores message──▶ SQLite
                                  │
                                  ├─ push_jobs(provider=webpush) ─▶ Web Push endpoint ─▶ his PWA
                                  └─ push_jobs(provider=ntfy)    ─▶ POST https://push.example.com (JSON, Bearer token)
                                                                        └─▶ ntfy Android app (persistent connection)
                                                                              └─ tap "click" URL ─▶ https://annoy.example.com/inbox
                                                                                                     └─ syncs messages from API
```

- **Separate hostname:** `push.example.com` → ntfy. Keeps ntfy's persistent-connection settings away from the app origin and Cloudflare's proxy read timeout. Test through Cloudflare first (WebSockets/HTTP streaming supported) and fall back to a DNS-only record with direct TLS (Let's Encrypt) to the ntfy host if connections get cut.
- **Self-hosted ntfy config (minimum):** `base-url: https://push.example.com`, `listen-http: 127.0.0.1:2586`, `behind-proxy: true`, `auth-default-access: deny-all`; create a dedicated user + access token with write access to the topic (or read/write if anything subscribes server-side — it doesn't).
- **Topic:** random and unguessable, e.g. `am-<32 hex chars>` in `NTFY_TOPIC`. The topic is not authentication; the Bearer token is.
- **Publishing:** `POST ${NTFY_URL}` with `Authorization: Bearer ${NTFY_TOKEN}` and JSON body:
  ```json
  {
    "topic": "am-…",
    "title": "Annoy Me",
    "message": "<sealed envelope JSON string>",
    "priority": 3,
    "click": "https://annoy.example.com/inbox",
    "tags": ["love_letter"]
  }
  ```
  Nothing outside the envelope reveals content: title, click URL and tags are constant/generic. The ntfy server sees ciphertext + topic + timing only.
- **Client side (owner):** install the ntfy Android app → add server `https://push.example.com` → sign in / use token → subscribe to the topic with instant delivery. Tapping the alert opens the inbox URL; the PWA syncs and shows the real content. If he prefers zero duplicate alerts, he can keep only one of: PWA Web Push, ntfy app notifications.
- **Retention/privacy note:** set ntfy `cache-duration` short (e.g. `12h`) or `0` for the topic; messages are ciphertext anyway.

### 5.2 Sealed envelope (AES-256-GCM)

Application-level encryption so the ntfy server (and anyone reading its cache) cannot read payloads. Used **only** for ntfy hint payloads; Web Push has its own RFC 8291 encryption.

```json
{ "v": 1, "kid": "k1", "alg": "A256GCM", "nonce": "<base64url, 12 bytes>", "ct": "<base64url, ciphertext||tag>" }
```

| Part | Rule |
|---|---|
| Key | 32 random bytes, base64url. Server config: `NTFY_ENVELOPE_KEYS` = JSON map `{ "k1": "<key>", "k2": "<key>" }`, `NTFY_ENVELOPE_ACTIVE_KID=k2`. The same key(s) go into any future native client (Android Keystore for storage). |
| Nonce | 96-bit random (`crypto.getRandomValues(new Uint8Array(12))`), fresh for every publish. Track a per-key publish counter and refuse to start a key after 2³² publishes (unreachable for two people, but cheap to enforce). Never reuse a nonce with the same key. |
| AAD | `annoy:v1:<kid>` (UTF-8). Binds version and key id to the ciphertext. |
| Ciphertext | `ct = AES-256-GCM(key, nonce, plaintextJSON, AAD)`; WebCrypto returns ciphertext‖16-byte tag. |
| Decryption | Reject unknown `kid`; try active key first; on `OperationError` (tamper) discard silently. |
| Rotation | Add `k2` as active, keep `k1` decryptable for 14 days, then remove `k1` from configs. Publish always uses the active `kid`. |
| Transport | Always HTTPS to ntfy; TLS is a separate layer and never skipped. |
| Size | Hint plaintext < 512 bytes; whole envelope < 1 KB (well under ntfy's 4 KB message limit). |

Reference implementation lives in `src/lib/shared/envelope.ts` (isomorphic, WebCrypto only; unit-tested for round-trip, tamper detection and nonce uniqueness).

### 5.3 Encrypted hint plaintext (v1 use)

```json
{ "id": "ntf_01", "type": "message", "seq": 42, "kind": "notify", "ts": 1798212780 }
```
No message text is ever placed in the ntfy envelope in v1 — the envelope is a doorbell, the app fetches content over HTTPS with its own auth. (A future native client could decrypt richer payloads; see §5.4.)

### 5.4 Typed protocol (design reserved for a native client / request-response over ntfy)

The chat explored using ntfy as a typed message carrier with request/response. That remains a future option on the same sealed envelope; message types:

| Direction | `type` | Meaning |
|---|---|---|
| Server → phone | `notification` | Show a notification (what v1 uses as `message`) |
| Server → phone | `command` | e.g. `{ "action": "get_location" }` with correlation `id` |
| Server → phone | `status_request` / `sync_request` | Ask the app to report status / upload pending data |
| Server → phone | `config_update` / `status_update` | Push new config or app state |
| Phone → server | `response` | Reply to `command` (`id`, `status`, `data`) |
| Phone → server | `telemetry` / `heartbeat` / `event` | GPS/HR/battery uploads, presence, lifecycle events |

Phone → server data uploads stay on ordinary HTTPS POST to `/api/v1` (better auth, validation, retries and size limits than publishing to ntfy). ntfy is never the database or the RPC system.

### 5.5 Enablement checklist (when this moves from "future" to "doing")

1. Deploy ntfy on `push.example.com` with TLS, `deny-all` default access, dedicated user/token, random topic, short cache.
2. Set `NTFY_ENABLED=true`, `NTFY_URL`, `NTFY_TOKEN`, `NTFY_TOPIC`, `NTFY_ENVELOPE_KEYS`, `NTFY_ENVELOPE_ACTIVE_KID`.
3. Register the ntfy target for the owner (pseudo-subscription row or config-driven target) and verify the worker enqueues `provider='ntfy'` jobs.
4. Install the ntfy Android app on his phone, subscribe, verify alert + tap → inbox.
5. Add battery measurement over a normal day (the chat's 0–1 %/17 h figure is the ntfy developer's own measurement, not a guarantee) and decide whether Web Push stays on for his device.

---

## 6. Sync strategy (why there are no WebSockets)

| Trigger | Owner (Home / History / Map) | Partner (Home / History / Map) |
|---|---|---|---|
| App start / mount | Sync the shared thread, heartbeat, register push (if granted) | `GET /status` + sync the shared thread, heartbeat, register push (if granted) |
| Tab becomes visible | Same | Same |
| `online` event | Sync + heartbeat | Sync + heartbeat |
| Push tapped / `push-received` from SW | Sync immediately (`/?m=<seq>` opens the detail) | Sync immediately (`/?m=<seq>` opens the detail) |
| `location-request` from SW (other person pressed Request update!) | `telemetry.refreshNow()` → heartbeat + immediate location sample (if visible & sharing on; deferred to visible) | Same |
| Visible-tab timer | 30 s message sync on Home; 30 s history sync on History | 30 s thread + status sync on Home; 30 s history sync on History |
| Map screen visible | 30 s own track | 30 s status + track |

That is at most a few small requests per minute **only while a screen is on**, zero while backgrounded or closed. It sidesteps Cloudflare's proxy read timeout entirely and avoids keeping a connection alive on a phone that the OS will suspend anyway.

---

## 7. Verification

- **Unit:** payload builder for every `kind` × `preview` combination, the test hint and `buildLocationRequestHint(name)` ("Location request" / "<name> has requested a location update"), `sendLocationRequest` refusing when push is disabled; error classification; backoff scheduling; envelope crypto.
- **Integration:** `POST /messages` creates jobs only for non-silent kinds and only for enabled subscriptions of the recipient (partner → owner, owner → partner; verified live against the DB: an owner → partner notify queued one job on a partner subscription only, and a partner → owner silent message queued none); a `410` from a fake push server disables the subscription and fails the job; a `500` reschedules with backoff; unexplainable errors never fail the message request.
- **Fake push service:** a tiny local HTTP server in tests acts as the subscription `endpoint`, records requests (headers: `Authorization: vapid t=…, k=…`, `Content-Encoding: aes128gcm`, `TTL`, `Urgency`) and can return `201/410/429/500` on demand.
- **Manual device checks:** [09 §4.4](./09-roadmap.md#44-manual-device-checklist-real-phones).


---

## Addendum — folded notification changes v0.2.3–v0.2.21

### Message hints (v0.2.4–v0.2.8)

- Voice (`kind='voice'`): title = sender, body `🎤 Sent you a voice message`, tag `msg-<seq>`, url `/?m=<seq>` (preview/caption ignored).
- Picture with video media: title = sender, body = caption when `preview` is on and body exists, otherwise `🎥 Sent you a video` (title/body choices depend on `media.mime` via `media_mime` join in `processPushJobs`), tag `msg-<seq>`, url `/?m=<seq>`. Photos keep `📷 Sent you a picture` fallback.
- Quiet notes (`silent`, hidden) still never notify.

### Spicy content-free notifications (v0.2.7)

- New Spicy picture or note → one job per enabled subscription of the **other person** (unless their `users.spicy_notifications = 0`): `{ v:1, type:'spicy', title: senderName, body:'Something spicy happened 🔥', tag:'spicy', url:'/spicy' }` stored in `push_jobs.hint_json` with `message_seq = NULL`, transactional with the item/note. Edits, likes, ratings, deletes, reset do not notify.
- Service worker `type:'spicy'` → `showNotification` (tag `spicy`, data `{url:'/spicy', kind:'spicy'}`), posts `{type:'spicy-received'}` to open clients; click focuses existing window → `{type:'open-spicy'}` (layout `goto('/spicy')`) or opens `/spicy`.
- Opt-out: `users.spicy_notifications` (default 1), `Me.config.spicyNotifications`, `PATCH /api/v1/me { spicyNotifications }`, Settings → Spicy switch. Does not affect normal message/voice/picture pushes.
- Hint is content-free: no ids, sizes, MIME, captions or ciphertext.

### Chat notifications (v0.2.12, refined to v0.2.21)

- **Sender side (`ChatPanel`):** after encrypting a message envelope, builds a one-line preview via `buildChatNotifyLine(text, mediaKind)` (flattened, ≤90 chars: text or `📷 Photo — caption` / `🎥 Video — caption` / `🎤 Voice message — caption` / `New message`), encrypts it with the **Chat notification subkey** (`spicy.chatNotifyKey`, HKDF-SHA-256 info `annoy-me chat notification key v1` derived from the CEK, raw key stored in `annoy-me-notify` IDB for the SW; one-way, can't decrypt Spicy/Chat content) and POSTs it as optional `preview` (base64, ≤1024 bytes) with the message envelope. Reactions and read receipts carry no preview → never notify. Envelope retries don't re-enqueue push.
- **Server (`push.ts` / `chat.ts`):** `enqueueChatPush` (inside envelope transaction) creates `push_jobs` rows (`message_seq = NULL`, `hint_json = {v:1,type:'chat',title:senderName,previews:[preview],tag:'chat',url:'/chat'}`) for the recipient's enabled subscriptions **only if** push is enabled and the recipient has no active Chat presence (in-memory per-device presence, 8 s ping, 20 s TTL; expired/missed pings count as away). `processPushJobs` re-checks presence before sending and cancels with `last_error='chat_active'` if the recipient opened Chat. `cancelPendingChatPushesForUser` cancels pending Chat jobs when a recipient's Chat tab becomes active (`POST /api/v1/chat/presence {active:true}`), returning `{active,cancelled}`. Chat push is enabled for all chat message envelopes from v0.2.21 (derived key available whenever Chat is ready). No server-side plaintext is ever available.
- **Service worker (`service-worker.ts`):** `type:'chat'` pushes are serialized through a promise queue. `showChatNotification` loads the raw key from IDB `annoy-me-notify`, decrypts each base64 `[12-byte IV][ciphertext+tag]` preview locally (fallback line `New message` if key missing/wrong), reads the existing notification with `getNotifications({ tag: hint.tag || 'chat' })` (empty when dismissed/deleted → starts fresh), merges via `mergeChatNotificationBody(existingBody, lines, 12)` keeping the newest 12 lines, and calls `showNotification(title, { body, tag:'chat', renotify:true, icon, badge, data:{url:'/chat',kind:'chat'}, timestamp })` — so new messages append on new lines and replace the same notification; `renotify:true` re-alerts. Tapping opens/focuses `/chat` (`open-chat` message). The SW also posts `{type:'chat-received'}` to open pages, which triggers an immediate Chat sync.
- **Presence / suppression:** Chat page sends presence heartbeat every 8 s while mounted, unlocked/ready and visible; `active:false` on visibility hidden, pagehide, unmount/lock. Presence is per device; any active device suppresses pushes for that user. While Chat is open+visible, queued Chat pushes are cancelled and the Chat notification is dismissed on open/unlock. Being on another page of the app (Home/Send/History/Spicy/Settings) or having Chat locked still notifies.

### Live in-app doorbell (SSE, v0.3.11)

While the app is open, pushes are not the only (or fastest) wake-up path: `GET /api/v1/events` is a content-free Server-Sent Events stream per signed-in device (`services/live-events.ts` in-memory pub/sub, same single-process model as Chat typing/presence; 10 s `: ping` heartbeat, `retry: 3000`, `x-accel-buffering: no`). Committing a Send message (`type:'message'`, with `seq`), a Chat envelope (`type:'chat'` — messages, reactions, edits, deletes, delivered/read receipts), a new Spicy item/note (`type:'spicy'`), a mini-game change (`type:'game'` — started / moved / resigned) or a flight change (`type:'flight'` — added / live poll update / edited / deleted) publishes a tiny hint to every connected device of both people **except the source device**; no content, ids or names are sent. The layout holds one `EventSource` while signed in (`client/live-events.ts`) and dispatches `am:live` CustomEvents: ChatPanel calls `syncEnvelopes()` immediately, the dock unread watcher refreshes, Home/History sync on `message`, and SpicyTimeline/SpicyNotes refresh on `spicy`. On reconnect it dispatches all three hints once; the service worker's `push-received` / `spicy-received` messages are translated into the same hints by the layout. Existing 2.5 s / 10 s / 30 s pollers stay as fallback.

### Mini-game notifications (v0.3.15)

- Starting a new game (no game active) enqueues one push job per enabled subscription of the **other person** in the same transaction as the game insert (`enqueueGamePush`, `push_jobs.message_seq = NULL`, `hint_json`): `{ v:1, type:'game', title: senderName, body:'{name} has challenged you to a game of {gameTitle}', tag:'game-challenge', url:'/' }`. The other person's device also gets the existing live hint `game`.
- Offering to switch the running game (`POST /games/{id}/vote`) enqueues the same kind of job with `{ type:'game', title: senderName, body:'{name} has offered to switch game to {gameTitle}', tag:'game-vote', url:'/' }`. Accepting the vote starts the new game and sends the challenge push ("{accepter} has challenged you to a game of {title}") to the proposer; declining/cancelling sends no push.
- The instant kick (`notifyPushQueued`) drains these jobs immediately; payloads also carry the Declarative Web Push envelope (`notification.title/body/navigate`, `data.kind: 'game'`).
- Service worker: `hint.type === 'game'` shows a notification (generic branch, title/body from the hint, tag `game-challenge`/`game-vote`, data `{ url:'/', kind:'game' }`) and posts `{ type:'game-received' }` to open windows (layout translates it into a live `game` hint). Tapping it focuses an existing window and posts `{ type:'open-game' }` (layout routes to `/` and dispatches `am:game-open`: Home expands the mini-game widget and opens the game sheet, or shows the vote card) or opens `/` in a new window. `data.kind: 'game'` is also in the notification data on Safari's `navigate` path.
- Chat link mirror (v0.3.16): the same challenge/vote/move events also queue an encrypted Chat message with a metadata-only `game` card (`ChatGameCard.svelte`, wording "A has challenged you to a game of …" / "A has offered to switch game to …", move cards say "You played B2" / "Alex played B2" or "Alex fired at D4 — hit!" / "Alex placed their fleet", tap opens Home + `am:game-open`). Its Chat envelope intentionally sends **no encrypted preview**, so `createChatEnvelope` enqueues no extra Chat push job — the `game` push above is the only notification; the Chat message itself arrives live through the existing `chat` SSE hint. The card contains only action + game titles (plus the public last-move description for moves) and opens the server-redacted `/games/current` snapshot for that viewer (never the sender's board or fleet).
- No separate game notification opt-out; uses the normal push permission/server setup. Game push hints never include board state or hidden information.

### Flight tracker background polling (v0.3.19)

- `server/jobs.ts` runs `pollTrackedFlights()` at start and every **30 s** while the server process is alive (timer `unref`d). The service itself decides whether a poll is due: only `active` flights, or `scheduled` ones within `[departure − 30 min, departure + 24 h]`, with the configured `FLIGHT_POLL_INTERVAL_MS` (default **180 s**) between upstream calls.
- One batched `GET {FLIGHT_LIVE_API_BASE}/callsign/{callsigns}` request covers every eligible flight (ICAO + IATA + entered flight number candidates, max 4 tracked flights), keeping the anonymous adsb.lol quota usage bounded (500 req/day without a key; optional `ADSB_LOL_API_KEY` raises it). HTTP 429 uses `Retry-After` / `x-rate-limit-retry-after-seconds` (fallback 600 s) and pauses polls until the window passes; the manual refresh route shares the same backoff and has a 20 s throttle.
- Poll updates are persisted even when both phones are closed: `scheduled → active` sets `takeoff_at` on the first airborne observation, `active → landed` sets `landed_at` when the aircraft is on the ground within 25 km of the destination, positions are sampled into `flight_positions`, and any change publishes the content-free live hint `{ v:1, type:'flight' }` to every connected device (server-side polls have no source device, so both people receive it). Clients refresh `flightsStore` and the `/flights` map immediately; the 60 s visible poller is the fallback.
- **No separate flight push notifications** in this version: takeoff/landing/live updates are in-app via the live SSE hint + pollers, while the flight database records the times even when the app is closed. No game/Chat push jobs are created for flight updates.

### Limits / notes

- No separate Chat notification opt-out; uses existing `/push/subscriptions` permission and `PUSH_ENABLED`/VAPID setup. Preview text requires the recipient device to have unlocked the vault at least once since updating (so the notify subkey exists); otherwise notifications show `New message`.
- Real APNs/FCM delivery and OS-level notification replacement/merge behaviour were not live-tested on physical devices (local test env has push disabled/fake endpoints); unit/live tests cover job creation, job cancellation, payload formats, key derivation, merge helper, and build output.

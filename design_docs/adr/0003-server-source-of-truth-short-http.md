# ADR-0003 — Server is the source of truth; clients only make outbound short HTTP requests

- **Status:** Accepted
- **Date:** 2026-12-25
- **Related:** [02 §1](../02-architecture.md#1-system-context) · [04](../04-api-specification.md) · [06 §6](../06-notifications-and-push.md#6-sync-strategy-why-there-are-no-websockets)

## Context

The first message in the original chat proposed: his phone discovers its public IP, reports it to a central server, the server POSTs to the phone; or the local app checks in periodically; and asked about Cloudflare's proxy read timeout (120 s / 524) and long-lived connections. The assistant argued against phone-hosted servers and long polling: carrier NAT, dynamic IP, inbound firewall rules, battery cost, and Cloudflare cutting long/idle requests. It recommended a central server as the single authority, both clients opening outbound connections, push as a wake-up hint, DB-backed messages with IDs for sync, and lightweight presence heartbeats.

## Decision

1. **The Node server + SQLite is the single source of truth.** Messages, media metadata, telemetry, sharing settings and even push queue state live there. Push notifications carry only a hint; clients fetch content with authenticated short requests.
2. **No inbound connections to phones.** No phone-hosted HTTP server, no IP reporting, no dynamic DNS, no NAT traversal.
3. **No long-lived connections** between clients and the app server: no WebSockets, no SSE, no long polling. Every endpoint returns immediately. Polling happens only while a tab is visible (30 s for panels, 60 s for heartbeats) and stops when hidden.
4. **Sync by cursor.** `messages.seq` is a monotonic sync cursor (`GET /messages?after=<lastSeq>`); the client merges and advances only over rows actually received. Replayed pushes are harmless (`tag: msg-<seq>`).
5. **Idempotent writes** via client-generated IDs (`clientId` for messages and telemetry samples).
6. **Cloudflare** is the only public entry point (proxy or Tunnel). Because requests are short, its proxy read timeout is irrelevant; no special streaming configuration is needed for the app origin.

## Consequences

**Positive**
- Eliminates the whole class of NAT/IP/reachability problems and phone battery drain from listening sockets.
- Works identically on cellular, Wi-Fi, CGNAT, IPv6-only; nothing to reconfigure when the network changes.
- Simple to reason about and test: stateless HTTP handlers + one SQLite file.
- Push can be dropped entirely and messages still arrive on the next sync.
- Cloudflare free tier covers it comfortably.

**Negative / accepted costs**
- Updates are not instant while a screen is open: up to 30 s for her panel, or immediate on visibility change/push tap. Acceptable for this product.
- Push delivery latency depends on Apple/Google push services (seconds to minutes; never guaranteed).
- Presence is approximate (60 s heartbeat, 90 s window) and never authoritative.

## Alternatives considered

| Alternative | Why not |
|---|---|
| Phone-hosted HTTP server + IP reporting | NAT/firewall/battery; fragile; explicitly rejected in the chat |
| Long polling / WebSocket (to bypass Cloudflare timeout) | Cloudflare can cut idle long connections; phones suspend apps anyway; short requests + push hints are simpler and cover the same needs |
| Periodic background check-ins from a native app (WorkManager) | ≥ 15 min, inexact, needs native code; superseded by Web Push for a PWA |
| ntfy as the primary transport for everything (including phone → server) | ntfy is a disposable hint channel, not a database or RPC system (chat conclusion); HTTPS POST to our API gives auth, validation and retries |

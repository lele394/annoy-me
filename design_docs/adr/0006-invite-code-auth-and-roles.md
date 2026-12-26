# ADR-0006 — Passwordless one-time invite codes → HttpOnly session cookies; two roles

- **Status:** Accepted · **amended 2026-12-25** (pair-wide message/media reads — see Decision 5; pair lock + never-expiring sessions — see Decisions 2 and 7) · **amended 2026-12-26** (first-run onboarding + install reset — see [ADR-0009](./0009-first-run-onboarding-and-install-reset.md))
- **Date:** 2026-12-25
- **Related:** [08 §4–5](../08-security-privacy.md#4-identity--sessions) · [04 §4.2–4.9](../04-api-specification.md#42-post-authredeem)

## Context

There are exactly two humans and no public sign-up. The chat suggested "device-specific bearer tokens". The product needs: a frictionless way for her to get access from an invite link, revocable sessions per device, strict separation between what she can do (send messages, view shared status) and what he can do (sharing settings, devices, invites, telemetry upload, raw data), and protection of a PWA served through Cloudflare to mobile browsers.

## Decision

1. **Passwordless onboarding via one-time invite links.** The server (or the owner in Settings) mints a 256-bit random code; only its SHA-256 is stored. `https://<origin>/join/<code>` lets the visitor pick a device name and join. Invites are single-use (atomic), expire after 24 h by default (max 7 days), and are rate-limited on redemption. Owner bootstrap uses the same mechanism via `npm run invite -- --role owner`. *(Amended 2026-12-26 — [ADR-0009](./0009-first-run-onboarding-and-install-reset.md):)* on a fresh install the first account created at `/join` becomes user one (`POST /auth/first-account`) and gets a 24 h `person` invite link for user two in the same transaction; the CLI remains the admin recovery path, and a reset returns the install to that fresh state after backing up the data directory.
2. **Sessions are HttpOnly cookies, not JS-readable bearer tokens.** `__Host-session=<32-byte random>; Path=/; HttpOnly; Secure; SameSite=Lax`; DB stores only SHA-256(token). Sessions belong to a device; logging out or deleting the device revokes immediately. *(Amended 2026-12-25 — DR-36:)* **sessions never expire** — `expires_at = 0` means never and is not checked; the cookie is set for 400 days (browser maximum) and re-issued whenever the session has not been used for a day. On a server used only by the two of them, a login lasts until it is revoked.
3. **Two fixed roles in one pair:** `owner` (him) and `partner` (her), stored in `users.role` with `UNIQUE(role)`. Authorization is enforced server-side on every endpoint via a role→permission matrix ([08 §5](../08-security-privacy.md#5-authorization-matrix)); hidden UI is never the control.
4. **CSRF defence:** `SameSite=Lax` + JSON-only mutations + same-origin `Origin`/`Sec-Fetch-Site` checks. No CORS.
5. **Partner data scoping:** she can read only messages she sent, media attached to them, and the owner's status/track filtered by his sharing settings. Unauthorized resources return `404`. *(Amended 2026-12-25 — reciprocal messaging + History:)* messages, picture History and media are now **shared by the pair** — any signed-in member can read the single thread and its pictures, because both people send and receive every kind ([13 DR-28/DR-29](../13-design-review.md)). She can delete only her own messages, and only the owner can use invites, devices, sharing settings and telemetry upload; the telemetry sharing filters for the partner's view of his status/track are unchanged ([08 §5](../08-security-privacy.md#5-authorization-matrix)).
6. **No passwords, emails, 2FA or account recovery flows.** Recovery = a device link from another signed-in device of the same person, or `npm run invite -- --role owner|partner` on the server; remove the lost device.
7. **Pair lock (amended 2026-12-25 — DR-34):** there are only ever two people; each person joins **once**. `users.claimed_at` records the first join; `invites.kind` is `person` (claims an account, refused with `409 already_claimed` once claimed, only one live link per role) or `device` (adds a device to an existing account). In-app, a signed-in caller can create a person invite only for the **other** role while that account is unclaimed; afterwards both roles can create `device` links only for **their own** role (`403` for the other account), and device links never modify `display_name` — so neither person can re-create the other or change how they appear. The partner can list/remove her own devices; the owner sees all. The server CLI is the admin recovery path for device links on either account.

## Consequences

**Positive**
- Onboarding is "open link → pick name → done", which matches the zero-friction requirement for her.
- No password database, no reset emails, no account enumeration.
- Revocation is one action and effective on the next request; lost phones are handled cleanly.
- HttpOnly cookies are immune to token theft via XSS in page scripts, and the PWA needs no manual token handling.
- Shareable invite leaks are time-boxed and single-use.

**Negative / accepted costs**
- Anyone who obtains an unused invite link before it expires can join as partner (person invite) or add a device to the link's account (device link). Mitigation: 24 h TTL, single use, send privately, only one live person invite per account, device links only for own accounts (except server CLI), device lists are visible and revocable. After both people have joined, no person invite can be created or redeemed.
- Deleting the iOS Home Screen icon wipes the cookie → she needs a new invite from the owner (documented).
- No second factor for the owner's session; if his phone is unlocked and the PWA open, it's accessible (OS lock is the boundary).
- Users are fixed to one pair; adding multi-pair support later means a `pairs` table and scoping all queries (accepted; out of scope).

## Alternatives considered

| Alternative | Why not |
|---|---|
| Long-lived bearer tokens in `localStorage` (as sketched in the chat for API clients) | Readable by any XSS; awkward for browser flows (attach manually, no auto-expiry); cookies with `__Host-` + CSRF checks are stronger for the PWA. Bearer tokens remain unnecessary; a future native client can add a dedicated device-token mode |
| Passwords / email magic links | Unneeded accounts and infrastructure for two people; worse onboarding |
| Shared secret passphrase for both | No per-device revocation or role separation; leaks affect both people |
| Sign in with Apple/Google | Third-party dependency, contradicts self-hosted zero-account goal |
| IP allowlist | Mobile IPs change constantly; rejected in the chat |

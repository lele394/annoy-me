# ADR-0007 — Private, re-encoded media pipeline

- **Status:** Accepted · **amended 2026-12-25** (pair-wide media reads, optional picture location — see Decisions 4 and 8)
- **Date:** 2026-12-25
- **Related:** [02 §3.3](../02-architecture.md#33-picture-upload) · [04 §4.18–4.19](../04-api-specification.md#418-post-media) · [08 §7.2](../08-security-privacy.md#72-uploads--media) · [13 DR-29/DR-30](../13-design-review.md)

## Context

The partner sends pictures from her iPhone (camera or photo library, possibly HEIC originals with EXIF metadata including GPS). Pictures are personal; they must never be publicly reachable, must not leak location metadata, must stay small enough for mobile networks and a small server, and must be safe to serve back to the owner's browser. A future drawing feature adds canvas-exported PNGs. The chat recommended uploading pictures to the server, storing them, and sending only a notification hint with an identifier.

## Decision

1. **Two-step upload:** `POST /api/v1/media` returns a media object; `POST /api/v1/messages {kind:'picture'|'drawing', mediaId}` attaches it to a message. Uploaded-but-unattached media is garbage-collected after 24 h.
2. **Client-side downscale** (canvas → JPEG ≤ 2560 px long edge, also converts HEIC) to keep uploads small, **but the server never trusts the client**.
3. **Server-side validation and re-encoding:** magic-byte allowlist (JPEG/PNG/WebP only; no SVG/HTML/GIF/HEIC/PDF), size cap (12 MB, enforced before decode), `sharp` with a 25 MP pixel limit, auto-rotate from EXIF, **strip all metadata**, resize inside 2560 px, encode **WebP full (quality 82) + WebP thumb (480 px, quality 75)**. Failures return `413/415/422`.
4. **Private storage:** files live under `DATA_DIR/uploads/YYYY/MM/med_<random>-{full,thumb}.webp`, never under the webroot. The only way to read them is `GET /api/v1/media/{id}?variant=full|thumb`, requiring a signed-in session of either member of the pair (anonymous → `401`, unknown id → `404`). *Amended with reciprocal messaging + History (2026-12-25):* originally only the owner or the uploading sender could read; once the thread and picture History became shared by the pair, the partner must be able to load the owner's thumbnails/full images too ([13 DR-29](../13-design-review.md)). Responses use `Content-Type: image/webp`, `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, max-age=86400, immutable`, ETag/304.
5. **Non-enumerable IDs** (`med_` + 132 random bits) as defense in depth.
6. **Atomic writes and lifecycle:** write temp files → rename → insert row; deleting a message deletes unreferenced media files; deleting a message cascades its queued push jobs.
7. **Push hints never embed image bytes or authenticated media URLs**; notifications are text-only and tapping opens the app, which loads the image with the session cookie.
8. **Optional picture location (amended 2026-12-25):** the stored WebP still carries **no metadata**. When the sender leaves "Save location with this picture" on, the client reads GPS from the **original** file with `exifr` before the canvas downscale strips it (else falls back to the device's current position, else sends without a location); the server accepts `location` only on `kind:'picture'` and stores it on the message row (`messages.photo_lat/photo_lon/photo_accuracy_m/photo_location_source`, migration 0002). It is returned to both people in the thread and History, never placed in push payloads, and deleted with the message; toggle off = no location at all ([13 DR-30](../13-design-review.md)).

## Consequences

**Positive**
- No EXIF/GPS leak from the stored image files; output is a predictable, safe format (WebP) with no active content. (Since the 2026-12-25 amendment, a picture's location can be saved **on the message** when the sender chooses to keep it; it is never embedded in the image.)
- Pictures are private even if a filename or ID leaks (a session of one of the two pair members is still required) and uncacheable by shared proxies (`private`).
- Mobile uploads are fast thanks to client downscale; storage stays modest with WebP.
- The same pipeline serves drawings (PNG in → WebP out).

**Negative / accepted costs**
- WebP output loses the original file (no "download original"); accepted for privacy and size. (A future "keep original" option would need its own encrypted/private handling.)
- Server CPU cost for `sharp` (negligible at this volume); native binary dependency (checked at M0).
- Media is not available offline in the PWA (browser HTTP cache only).
- HEIC uploads are converted client-side via Safari's decoder; a non-Safari client uploading raw HEIC is rejected with `415` (documented).

## Alternatives considered

| Alternative | Why not |
|---|---|
| Store originals as uploaded | EXIF/GPS leaks, large files, active-content risk (SVG/HTML), inconsistent formats |
| Store under `static/` or a public bucket | Pictures would be world-readable by URL; violates privacy |
| Serve media as base64 inside message JSON | Huge payloads, memory pressure, breaks caching/ETag, bloats sync |
| Separate upload service / object storage | Extra infrastructure for a two-person app; disk + authorized handler is enough |
| Client-side-only processing | Client can't be trusted for security limits (size, pixels, format) and older browsers may fail; server re-encode is the safety net |

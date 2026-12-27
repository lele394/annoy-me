# 12 — Visual Design: "Sticker & Ink"

The look: **clean, minimalistic, cartoony, but pure.**

| Word | What it means in rules |
|---|---|
| **Clean** | One idea per card, lots of breathing room, a short flat palette, system body type, no decoration that doesn't do a job. |
| **Minimalistic** | Two accents per screen at most, one outline weight, one shadow style, no gradients, no glass, no texture, no dark patterns. |
| **Cartoony** | Round shapes everywhere, thick ink outlines (2 px), hard offset "sticker" shadows, a blob mascot (Pip), sparkle doodles, chunky rounded display type, buttons that physically press down. |
| **Pure** | Flat solid fills only. No blurred shadows (one scrim exception), no translucency tricks, no neon, no skeuomorphism. Colours always paired with near-black or cream **ink** text — never white text on a bright accent. |

Implemented in `src/app.css` (tokens + component classes), `src/lib/components/*`, `src/lib/components/Pip.svelte`, `src/lib/components/Icon.svelte`, and `scripts/make-icons.mjs`. This doc is the source of truth for any new screen.

---

## 1. Brand basics

- **Wordmark:** `annoy me`, lowercase, Fredoka 600, tight tracking. Never all-caps, never stretched.
- **Mascot — Pip:** a cream blob with dot eyes, a tiny smile and blush cheeks, outlined in ink. Poses used in the app: `happy` (default), `wink` (playful / invites), `sleepy` (empty & loading). Variants: full colour (coral disc with ink ring) or `soft` (card-coloured disc for small inline uses). Pip is pure inline SVG (`Pip.svelte`), so it themes automatically.
- **Doodles (inline SVG only):**
  - 4-point sparkle in `butter` with ink outline (brand accent, near the wordmark, on the join card).
  - dotted route with a coral dot + butter dot (the map preview card).
  - short dotted underline for quiet links (`.link-quiet`).
  - dashed separators inside cards (`.dashed-divider`).
- **App icon:** coral rounded square (full-bleed for maskable/apple), Pip's face in cream with ink outline, butter sparkle top-right, small cream sparkle top-left. Generated at 192/512/512-maskable/180/badge-72 from one SVG so the identity is identical everywhere.
- **Voice:** warm, short, playful, never corporate. Lowercase eyebrows ("hey there", "how they're doing"), sentence-case titles, emoji only inside copy where they add warmth (never as UI icons). See §9.

---

## 2. Colour

### 2.1 Tokens

Defined on `:root` for light and overridden under `@media (prefers-color-scheme: dark)`; exposed to Tailwind through `@theme inline` (`bg-paper`, `text-ink`, `border-hairline`, …).

| Token | Light | Dark | Used for |
|---|---|---|---|
| `--paper` | `#FBF6EC` | `#131118` | App background, sheet background |
| `--card` | `#FFFFFF` | `#1C1A25` | Cards, inputs, toasts, nav dock, sticker buttons |
| `--sunken` | `#F3ECDD` | `#262332` | Inset areas, skeleton, disabled track, chips |
| `--ink` | `#1F1B2D` | `#F7F2E8` | Body text, icons on neutral surfaces, focus ring base |
| `--ink-soft` | `#6A6478` | `#ABA5BC` | Secondary text, eyebrow, hints |
| `--hairline` | `#E7DFCF` | `#353143` | Quiet card borders, dashed separators |
| `--pop-border` | `#1F1B2D` | `#07060B` | Outline of stickers (cards-pop, buttons, pills, tiles) |
| `--pop-shadow` | `#1F1B2D` | `#000000` | Hard offset shadow of stickers |
| `--field-border` | `#1F1B2D` | `#3A3648` | Input / textarea outline |
| `--coral` | `#FF6B5C` | `#FF8375` | **Her / sending**: primary buttons, notify tile, Notify tab, partner nav active, her name in the greeting, Pip's disc |
| `--coral-soft` | `#FFE3DD` | `#3B2530` | Soft coral tint (rare: doodles, quiet fills) |
| `--sky` | `#6B9BFF` | `#82A9FF` | **Him / status / map**: owner nav active, sharing switches & buttons, map pin & track (owner), picture tile, you-side buttons |
| `--sky-soft` | `#E3ECFF` | `#1F2B4A` | Map preview tile background, subtle informational tint |
| `--butter` | `#FFD447` | `#FFD86B` | **Quiet / highlight**: quiet-note tile, install cards, sparkle, button hover accents, offline banner |
| `--butter-soft` | `#FFF3C9` | `#3B3320` | Fresh-invite box, quiet highlights |
| `--mint` | `#5BD69B` | `#57DDA2` | **Success / presence**: "Active now", "Sharing active", "Notifications on", "Read" pills |
| `--mint-soft` | `#DDF6E9` | `#16342A` | Soft success tint |
| `--cherry` | `#FF5A6E` | `#FF7B87` | **Danger / attention**: delete buttons, failing push pill, error banner border, unread dot |
| `--cherry-soft` | `#FFE1E5` | `#3A2028` | Error banner background, danger button fill |
| `--on-accent` | `#1F1B2D` | `#131118` | Text & icons on **any** bright accent fill |
| `--focus` | `#1F5FD6` | `#FFE08A` | `:focus-visible` outline (3 px, offset 2 px) |
| `--scrim` | `rgba(20,16,32,0.52)` | `rgba(0,0,0,0.62)` | Sheet backdrop and image-preparing overlay |

**Per-person accent colours:** each account picks their own accent in Settings → **Your color** (8 presets or a custom `#rrggbb`; stored in `users.accent_color`). Defaults are the original role colours — owner sky `#6B9BFF`, partner coral `#FF6B5C`. The chosen colour is applied inline where a person is shown: the greeting name on Home, the status-card dot + map-pin tile, live-map pins / ground dots / accuracy circles / legend dots (via the `--pin-color` custom property), the sender dots on message rows and detail sheets, trip uploader dots, **like heart badges and like pills for that person**, and device icon tiles. Semantic colours (coral notify / primary buttons / your own active Favorite button, mint success, butter quiet, cherry danger, sky kind tiles + info) stay fixed.

### 2.2 Colour rules

1. **Ink on accent, always.** White text on coral/sky/butter would fail contrast; the cartoony look is *black ink on bright stickers*. All accent fills use `--on-accent`.
2. **Person identity = each person's chosen accent; semantics are stable.** Coral = notify / primary actions / your own active Favorite button; sky = kind tiles / info / sharing controls; butter = quiet / install / highlights; mint = positive state; cherry = destructive or error. **Like hearts and like pills use the liker's accent colour** (per-person likes: one badge per liker, both badges when both like it). Where a specific person is represented (greeting, status card, map layer, sender/uploader dot, like badge/pill, device icon) use their `User.accentColor` (defaults sky for the owner, coral for the partner) and always pair the colour with text or an icon — never colour alone.
3. **One accent per block.** A card may have one coloured icon tile plus neutral ink/soft text; two competing accents in one row is too many.
4. **Dark mode is a real theme, not an inversion.** Outlines of stickers go near-black (`#07060B`) with pure-black offset shadows; accents get lighter so ink text on them still passes AA.
5. **No gradients, no blurred drop shadows, no translucent glass, no colour-only meaning.** State is always also carried by text or an icon.

### 2.3 Contrast (measured, WCAG 2.x relative luminance)

| Pair | Ratio | Verdict |
|---|---|---|
| Light: ink on paper | 15.56 | AA |
| Light: ink on card | 16.76 | AA |
| Light: ink-soft on paper / card / sunken | 5.26 / 5.67 / 4.82 | AA |
| Light: ink on coral / sky / butter / mint / cherry | 5.99 / 6.19 / 11.78 / 9.21 / 5.54 | AA |
| Light: ink-soft on the soft tints | 4.66–5.10 | AA |
| Dark: ink on bg / card | 16.79 / 15.38 | AA |
| Dark: ink-soft on bg / card | 7.89 / 7.22 | AA |
| Dark: dark ink `#131118` on coral / sky / butter / mint / cherry | 7.81 / 8.09 / 13.64 / 10.94 / 7.52 | AA |
| Dark: ink-soft on soft tints | 5.26–5.92 | AA |

Anything new must keep ≥ 4.5 : 1 for normal text. Decorative doodles are exempt but should still be distinguishable.

---

## 3. Typography

| Role | Font | Usage |
|---|---|---|
| Display | **Fredoka Variable** (self-hosted via `@fontsource-variable/fredoka`, weights 300–700), fallback `ui-rounded, "SF Pro Rounded", "Segoe UI", system-ui` | `h1–h3`, wordmark, card titles, buttons, pills, eyebrows, nav labels, switch rows, tile labels |
| Body | System UI stack (`system-ui, -apple-system, "Segoe UI", Roboto, …`) | Paragraphs, hints, textareas, list snippets |

- No external font requests: `@fontsource-variable/fredoka` is bundled by Vite. Small unicode-range subsets are inlined as `data:` fonts, which is why CSP uses `font-src 'self' data:`.
- Base size 16 px (prevents iOS focus zoom); line-height 1.5 body, 1.1–1.2 display.
- Scale: display XL 30–32 px (page titles, `annoy Alex`), L 24–26 px (section titles, status name), M 19–20 px (sheet/section titles), S 17 px (tile titles, rows), body 15–16 px, small 13–14 px, micro 10–12 px (eyebrows, counters, pills).
- **Eyebrow** (`.eyebrow`): Fredoka 600, 12 px, uppercase, letter-spacing 0.08em, `--ink-soft`. Used as a playful section label ("hey there", "how they're doing", "the controls", "your mischief").
- **Pill / badge:** Fredoka 600, 12 px, 4×10 px padding, full radius, 2 px ink outline, accent fill with ink text, or `.pill-soft` (sunken + hairline), or `.pill-ghost` (transparent + hairline + soft text).
- Numbers in counters use `font-variant-numeric: tabular-nums`.
- Headings are never uppercase; eyebrows always are. Copy is sentence case.

---

## 4. Shape, line & depth

| Element | Radius | Outline | Offset shadow |
|---|---|---|---|
| `.card` (settings sections, quiet containers) | 24 px | 2 px `--hairline` | none |
| `.card-pop` (hero cards: status card, join card, empty states) | 24 px | 2 px `--pop-border` | `5px 5px 0 0 var(--pop-shadow)` |
| `.card-pop-sm` (message rows, send tiles, notice cards, map preview, icon button) | 20–22 px | 2 px `--pop-border` | `3px 3px 0 0` (2px for small tiles) |
| `.btn` | 16 px (14 small, 18 large) | 2 px `--pop-border` | `3px 3px 0` (2 small, 4 large); pressed → `translate(3px,3px)` + shadow removed |
| `.pill` | 999 px | 2 px `--pop-border` (soft/ghost: hairline) | none |
| `.input`, `.textarea` | 16 px | 2 px `--field-border` | `2px 2px 0` at 35 % ink |
| `.sheet-panel` | 28 px top corners | 2 px `--pop-border` top/sides | none (sits over scrim) |
| `.nav-dock-inner` | 999 px | 2 px `--pop-border` | `4px 4px 0 0` |
| `.toast` | 999 px | 2 px `--pop-border` | `3px 3px 0 0` |
| Icon tile (KindTile, status tiles) | 12–16 px | 2 px `--pop-border` | `2px 2px 0 0` |
| Map frame | 22 px | 2 px `--pop-border` | `4px 4px 0 0` |

- **Press physics:** every sticker button/tile translates by its shadow offset and loses the shadow on `:active`. Small message rows translate 2 px.
- **Line weight is always 2 px** (ink icons 2 px; Pip & large illustrations 4–7 px in their own viewBox).
- Shadows are **never blurred**; the only translucent layers are the sheet scrim and the "Preparing…" overlay on a chosen photo.
- Icon buttons come in two flavours: bare `.icon-btn` (44×44, transparent until hover) and `.icon-btn.card-pop-sm` (same but with the card fill, outline and offset shadow — used for the recenter-map button and the partner header's Pip button).

---

## 5. Layout & spacing

- Spacing unit 4 px; common steps 4 / 8 / 12 / 16 / 20 / 24 / 28 / 32.
- **Screen column:** max-width **560 px**, centred, 20 px side padding (`.screen`).
- **Page frame:** `.page-pad` = top `20px + env(safe-area-inset-top)`, bottom `118px + env(safe-area-inset-bottom)` so content clears the floating nav dock; bottom sheets add their own safe-area padding.
- **Bottom nav dock:** fixed, centred, floats 12 px above the home indicator. Inner pill: 6 px padding, 4 px gap, items 82 px min-width × 52 px min-height, icon 22 px + 12 px Fredoka label, active item = coral accent fill + 2 px ink outline + 2 px offset shadow. Same four items for both roles: **Home · History · Map · Settings**. The Home item carries a coral count bubble (9+ capped) fed by the shared unread store.
- **Sheets:** bottom sheet, max-width 560 px, max-height 92 dvh, scrolls internally, `28px` top radius, 44×5 px grip, title + close icon button, `Escape` closes, backdrop click closes, focus moves to the panel and returns to the trigger.
- **Cards inside a page:** 16 px vertical gaps between major sections (status card → map preview → "Send something" → "Recently sent"), 12–14 px between rows.
- **Touch targets:** ≥ 44 px for anything tappable (switches 64×36 track with 3 px padding, nav items 52 px, buttons 48 px, inputs 50 px).
- **Safe areas:** `viewport-fit=cover`; page headers use `--ink` on paper so the iOS translucent status bar overlays cleanly; status-bar style is `black-translucent`.

---

## 6. Component catalogue (as built)

| Component | File | Anatomy & rules |
|---|---|---|
| **Pip** | `components/Pip.svelte` | Props `size`, `pose: happy｜wink｜sleepy`, `soft`. 240×240 viewBox: coral disc → cream blob → cheeks → eyes/mouth → butter + cream sparkles. Used at 60–132 px. |
| **Icon** | `components/Icon.svelte` | `name`, `size = 24`, `stroke = 2`. 47 hand-authored 24-grid icons (inbox, map-pin, settings, heart, bell, image, pencil, send, lock, battery, activity, check, x, plus, trash, copy, share, chevrons, refresh, wifi-off, alert, sparkle, camera, upload, clock, smartphone, log-out, shield, eye, eye-off, download, info, pause, play, home, link, eraser, **fill**, **droplet**, **hourglass**, **route**…). |
| **BottomNav** | `components/BottomNav.svelte` | Same **three** items for both roles: **Home** (`/`, coral unread bubble; also active on `/map`, `/inbox`, `/sent`), **History** (`/history`), **Settings** (`/settings`); `aria-current="page"`; coral active accent. No Map tab — the live map is a page reached from Home/Settings (with a "‹ Home" back link on `/map`). |
| **Latest strip** | Home (`+page.svelte`) | Directly under the header on Home (both roles, when ≥ 1 message): heading "Latest" + quiet "All messages ↓" jump button, then the 3 newest `MessageListItem` rows in a 10 px stack. One tap opens the detail sheet (marks incoming as read); sending prepends immediately. |
| **History tiles** | `routes/(app)/history/+page.svelte` | Locket-style timeline: **day headings** (`.eyebrow`, e.g. "TODAY", "YESTERDAY", "SAT, DEC 5" — year added when it differs; "UNKNOWN DATE" for undated trip media) above a CSS grid of square tiles — 3 columns on phones, 4 from 520 px, 8 px gaps. **Sliding window:** at most 50 tiles (per-user `timelineWindow`, 10–200) are rendered, grouped by day; a quiet status line above the grid ("Showing 1–50 of 100+ · scroll for the next 25 (the top 25 unload)") appears when there is more; scrolling to the bottom fetches/renders the next 25 and unloads the top 25, scrolling up reverses it, and a fallback **Show older** button sits under the grid. Each tile is an `aspect-square` button with the thumbnail cropped (`object-cover`), 2 px ink border, 16 px radius, `2px 2px` offset shadow, press physics; overlays: coral unread dot (top-right), **per-liker heart badges** (top-left) — one 24 px round heart badge per person who likes the item, filled with that person's accent colour and ink-outlined (two side by side when both like it), via `LikeBadges.svelte` — 24 px card-coloured map-pin badge (bottom-left) when located, mint pencil badge on drawings, play badge on trip videos, and a 14 px **upload-owner dot** (bottom-right, 2 px ink border + 1 px hard shadow) filled with `colorFor(uploader)` — the message sender's or trip item uploader's accent colour — with title "Added by you/{name}" (aria-hidden; the tile's aria-label already names the sender, and trip tiles add "added by you/{name}"). Trip photos/videos join the same day grid (Include trips is ON by default). No text on tiles — caption/meta live in the detail sheet. |
| **Photo rail** | History Map tab (`+page.svelte` + `PhotoMap.svelte`) | Under the 56 dvh map: horizontal snap-scroll row of 152 px cards (4:3 thumb with ink border, "You/Sam · just now", caption, tabular coordinates), 10 px gap. Selected card (pin click) gets a coral border and scrolls into view; tapping a card opens the detail sheet. |
| **Sheet** | `components/Sheet.svelte` | Modal dialog with scrim, grip, title, close button; body scroll locked; Escape + backdrop close. |
| **Switch** | `components/Switch.svelte` | `<button role="switch">`, 64×36 track, 2 px ink outline, 26 px card knob sliding 28 px, track colour = tone accent when on / sunken when off, tone `sky` in settings, `coral` in the Notify composer, `sky` in the Picture composer. |
| **KindTile** | `components/KindTile.svelte` | 46 px (38 small) rounded tile + icon: silent = butter/send, notify = coral/bell, picture = sky/image, drawing = mint/pencil. The colour system for messages in one glance. |
| **MessageListItem** | `components/MessageListItem.svelte` | Sticker row for the shared thread (both roles, props `viewerRole`, `otherName`, `senderColor`): KindTile + a 10 px dot in the sender's accent colour + sender name ("You" / other name) + "· Kind" + coral unread dot when incoming and unread + clock time right; second line: snippet (bold ink when unread, soft otherwise; caption or "Sent a picture"/"Sent a drawing") with "✓ Read" / "Sent" on your own messages or a small sky map-pin marker when an incoming picture has a saved location. Whole row is a button. |
| **MessageDetail** | `components/MessageDetail.svelte` | Sheet body (props `viewerRole`, `otherName`, `senderColor`, `myColor`, `otherColor`, `canDelete`, `ondelete`, `onfavorite`): header row (tile, kind, "from You/other · day · time" with a dot in the sender's accent colour), framed image from `fullUrl` (WebP derivative ≤ 1200 px; ink border, 3 px shadow, max 58 dvh, `object-fit: contain`), caption italic soft when media present, optional **Saved location box** (sky map-pin tile, eyebrow "SAVED LOCATION", Fredoka coordinates, "From the photo's own GPS tags" or "From the sender's device location · ± N m", sky **Map ↗** button → OpenStreetMap in a new tab), state pills (Read + time / "Sent — not read yet" / Unread; Preview shown/hidden), **`LikeSummary` row** — both people's like pills: filled with their accent colour + heart when they like it ("Liked by you" / "Liked by Sam"), ghost pill with just their name ("You" / "Sam") when not (`aria-label` "Liked by you" / "Not liked by you" / "Liked by Sam" / "Not liked by Sam") — then the caller's own **Favorite / Favorited** heart button for pictures and drawings (`aria-pressed`, solid coral when active, `aria-label` "Remove your like" / "Like this"), "Save image" sticker button (downloads `originalUrl`: stored JPEG `.jpg`, legacy WebP `.webp`), delete row separated by dashed divider — shown for both people on every message. |
| **StatusCard** | `components/StatusCard.svelte` | Hero `.card-pop` for **the other person** (both people see one on Home): eyebrow "how they're doing", a dot in their accent colour + their name 26 px, presence pill top-right (mint "Active now" with pulsing dot, or soft "Last seen …" with clock icon). Paused → dashed butter "Sharing is paused" banner ("They're not sharing their location or status right now."; no location, battery or HR shown). Active → last-known-spot row with a map-pin tile in their accent colour + coords + "Updated X ago" (± accuracy if > 100 m) or "No location yet" / "It appears here once their app shares a position." → dashed divider → a full-width battery tile (butter battery icon, eyebrow + value, "—" when unknown). The heart-rate tile is *hidden for now* (backend field retained). |
| **CountdownCard** | `components/CountdownCard.svelte` (Home) | Directly under the header on Home (both roles). **Zero state:** dashed `.rounded-[20px]` sunken card with a 44 px card-coloured `hourglass` tile, Fredoka 17 px "When do you see each other again?", "Set a shared countdown — you'll both see it here.", coral **Set** `btn-sm`. **Active:** `.card-pop` with eyebrow "countdown · until we see each other again", Fredoka 20 px label (or "Until we see each other again"), coral 40 px `hourglass` tile with hard shadow, and a row of paper tiles (`role="timer"`, min 62 px wide, `flex-1`, 16 px radius, 2 px ink border, 2 px offset shadow): Fredoka 28 px zero-padded value + 11 px uppercase soft label (`yrs/mo/days/hrs` when ≥ 1 month away; `days/hrs/min/sec` under a month; `hrs/min/sec`; `min/sec`; `sec`). Footer line "Counting down to **{local date-time}** (your time). Set by you/{name}." + **Edit** (`btn-sm`) and quiet **Clear**. **Expired:** butter-soft pop panel with Fredoka 24 px **"It's time! 🎉"** + "You made it to {date-time}. Hope it's a good one.", then **Set a new countdown** / **Clear**. **Set/Edit `Sheet`:** intro copy, "Label (optional)" input (placeholder "Next visit", max 60), segmented **Add a duration** / **Pick a date** (`btn-primary` when active), duration row (Amount 1–9999 + Unit select Minutes/Hours/Days/Weeks/Months) + quick pill chips (1 day, 3 days, 1 week, 2 weeks, 1 month) + calendar note, or a `datetime-local` field; dashed **Preview** box ("{date-time} — {countdown text} from now."; cherry text for past/too-far), cherry error banner, full-width `btn-primary btn-lg` **Start countdown** / **Save countdown**, quiet **Remove countdown** when editing. Ticks every second; server-clock aligned; all copy gender-neutral. |
| **Distance card** | Home live-map card + `routes/(app)/map/+page.svelte` | Home: the "Open the live map" sticker card's subtitle becomes **"{distance} apart"** in Fredoka 15 px ink + "· Updated just now" in soft text when both of you have a latest spot (else the old status subtitle). Live map: a `.card-pop-sm` under the header summary with a butter `route` tile (44 px, 2 px ink border, 2 px offset shadow), Fredoka 21 px **"344 km apart"** and 12 px soft "Straight-line distance between your last spots."; dashed hint "Distance between you shows here once you both have a shared spot." when only one spot exists. Units are always metric and adapt to size (m under 1 km, km with one decimal under 100 km, whole km above). |
| **Composer** | `components/Composer.svelte` | Sheet titled "Send something", opened from Home's send tiles by either role. Four kind tabs in one row (short labels: Quiet / butter, Notify / coral, Picture / sky, Draw / mint) with icon above label; active tab is a filled sticker, inactive tabs are hairline cards. Tab bodies: **Quiet** textarea + hint "Arrives quietly — no notification." + counter · **Notify** textarea + "Buzzes their phone." + "Show text in notification" switch row + a lock-screen preview box ("ON THEIR LOCK SCREEN · <sender> · Sent you something 🙃" / the text, using the sender's real name) · **Picture** hidden file inputs (library + `capture="environment"` camera), Pip empty state ("Pick a picture to send" / "Private to the two of you · max 12 MB · you choose what happens to its location below" + Choose photo / Take photo), or preview frame with "Preparing…" overlay, "Choose again"/"Retake", optional caption input, "Show caption in notification" switch, plus the **location block** below (both before and after picking): sky switch "Save location with this picture" (default ON) + dynamic hint ("Found in the photo: 48.8500, 2.3500 — it will be saved with the picture." / "No location in the photo — your current location will be used when you send." / "Location data is stripped from this picture.") and a **"Read on this phone"** report box under it (dashed hairline, sunken background, eyebrow; "Geotag: found — 48.8500, 2.3500" or "Geotag: not in this file"; "Date-time: 10 Jul 2026, 09:30" or "not in this file"; on iOS when no geotag, a soft-text tip: "On iPhone, the photo picker only shares location when you tap Options → Include Location. Photos taken with the in-app camera don't include a GPS tag.") · **Draw** the `DrawingCanvas` component, optional caption input, "Show caption in notification" switch (off = "✏️ Sent you a drawing"). Error banner above the full-width primary Send button (`btn-primary btn-lg`, spinner + label: "Preparing photo…", "Finding location…", "Uploading…", "Sending…", "Send quietly / notification / picture / drawing"). A nested **Duplicate picture** popup `Sheet` appears when the upload was a duplicate (409 `duplicate_media`): butter copy icon tile, "1 duplicate image found and skipped", "Already uploaded by Léo / Gem / you.", explanatory line, OK — the composer stays open. |
| **PhotoMap** | `components/PhotoMap.svelte` | History's picture map on the same **MapLibre GL + OpenFreeMap vector map**, reskinned to Sticker & Ink (22 px rounded 2 px-ink frame, hard shadow, `isolate`), dynamically imported only when the Map tab mounts. Markers are **precise photo pins**: `.photo-pin` is a 52×64 teardrop SVG anchored by its tip on the picture's coordinate (ink outline `--pop-border`, 2 px offset `--pop-shadow`) with a 30 px circular thumbnail (`media.thumbUrl`, 2 px ink ring) in its head; the selected pin gets a coral outline and scales 1.14× from the tip. Auto `fitMapPadded` (15 % per side + 64 px headroom, `maxZoom` 14) + a fit-all button; `onselect(photo)` fires when a pin is tapped (the page scrolls the matching photo-rail card into view). Occupies a 56 dvh (max 600 / min 340 px) box. Footer "Map data © OpenStreetMap contributors · Tiles by OpenFreeMap · …" |
| **TripMap** | `components/TripMap.svelte` + `client/map/mapkit.ts` + `shared/trip-cluster.ts` | Trip map on the MapLibre GL + OpenFreeMap vector map (22 px rounded ink frame, hard shadow, lazily imported on the trip page). Geolocated trip photos are grouped by proximity (`clusterTripImages`, greedy, 40 m radius, centroid anchor): a single photo uses the photo pin (52×64); a group uses `createTripClusterPin` — a 58×74 butter teardrop (`--butter`, ink stroke 2.5, coral stroke 3.5 when selected) with the newest photo's 34 px circular thumb in its head and a coral count badge (min 24 px, Fredoka 700 12 px, ink border + 1 px shadow). Tap a single pin → photo sheet; tap a group → "Photos here" sheet. `fitMapPadded` frames all pins (~15 % sides, top headroom `TRIP_PIN_HEIGHT` 74 px, maxZoom 13); recenter button top-right. |
| **PushNotice** | `components/PushNotice.svelte` | Home card (both roles, hidden when push is granted/unavailable-with-nothing-to-say/offline): 44 px colour icon tile + Fredoka title + one paragraph + action. States: default → coral bell, "Get a buzz when they message you" + **Turn on notifications** (`btn-primary`, spinner "Turning on…"); denied → sunken bell "Notifications are blocked"; ios-install → butter bell "Add to Home Screen for notifications"; insecure → butter bell "Notifications need HTTPS"; needs-sw → sunken bell "Notifications need the installed app"; unsupported → sunken bell "This browser can't show notifications". |
| **PushControls** | `components/PushControls.svelte` | Settings block (owner inside Devices & notifications with `onchanged` → refresh device list; partner inside Notifications): skeleton while checking; granted → "Notifications are on for this device" + **Send test** (`btn-primary`, spinner "Sending…"); default → "Turn on notifications here" + **Turn on**; ios-install → "Add to Home Screen to get notifications" + **Show me how** / **I've installed it**; denied → "Notifications are blocked in this browser"; insecure → "Notifications need HTTPS"; needs-sw → "Notifications need the installed app" + **Check again**; disabled/unsupported → dashed quiet notes. |
| **DrawingCanvas** | `components/DrawingCanvas.svelte` | Header row "YOUR DOODLE" + Paper/Night pill toggle; square canvas (responsive, 1:1, 1000-unit logical space) in a 20 px rounded ink frame with a 3 px offset shadow and `touch-action: none` (cursor `crosshair`, `cell` for Fill); fixed-colour empty hint ("Doodle something for them" / "Draw with your finger — they get it as a picture." — dark ink on Paper, white on Night, independent of theme). **Palette:** 8 round default swatches (Ink, Coral, Butter, Mint, Sky, Cherry, Grape, White — ink ring so white is visible; double ring + scale on the selected colour) followed by an **Advanced** pill button (`droplet` icon + chevron, butter when open or when a custom colour is active, `aria-expanded`). **Advanced panel** (dashed `.rounded-[18px]` sunken box): "PICK A COLOUR" native colour well (52 px, live) beside "OR TYPE A HEX CODE" (live swatch + mono hex input + **Use**), a cherry validation line when the hex is invalid, and a **RECENT** row of up to 6 round custom swatches. **Tools row:** an active-colour chip (dot + "Brush · Coral" / "Fill · #2D9CDB" / "Eraser", `aria-live="polite"`) then **Pen · Fill · Eraser** (active = butter pill, `aria-pressed`), a hairline separator, **Undo** and quiet **Clear** (disabled without ink); hint "Fill: pick a colour, tap Fill, then tap an area on the canvas." Fill replays through outlines on Paper and Night, undo/background switches restore fills, and the 1024 px export includes them. Exposes `clear()` and `exportPng(1024)`. The mint Draw tab/tile + "Doodle sent ✏️" toast complete the family. |
| **MapView** | `components/MapView.svelte` + `client/map/mapkit.ts` | **MapLibre GL** map in a 22 px rounded 2 px-ink frame; only on `/map`; loads `mapkit.ts` + the bundled Sticker & Ink vector style (OpenFreeMap tiles/glyphs) dynamically, follows `prefers-color-scheme` (`setStyle`), attribution card bottom-left and zoom control bottom-right restyled as a sticker. Takes `layers` of **markers only** (`{ marker, theme, color?, label }` — no polylines/tracks): `color` is each person's chosen accent (`--pin-color`, defaults sky for You / coral for the other person). Each spot is a **teardrop pin** (`createLivePin(color, label)`: 44×56 SVG, body + dot filled via `var(--pin-color)`, 2.5 px ink outline, cream halo, hard shadow; `Marker anchor: 'bottom'`) whose tip lands on a small **ground dot** (11 px, ink ring, `--pin-color`, `anchor: 'center'`) at the exact coordinate, plus an accuracy circle drawn as a 72-point GeoJSON polygon (fill 0.16, 2 px line at 0.85) in the layer colour in an `accuracy` source re-added after every `style.load`. Initial frame and recenter use `fitMapPadded`: 15 % padding each side + pin-head headroom on top, `maxZoom` 15, single pin centred at z15. Recenter button floats top-right as `.icon-btn.card-pop-sm`. Empty overlay "No positions yet." |
| **ToastHost / toasts** | `components/ToastHost.svelte`, `client/toast.svelte.ts` | Top-centre stack (max 3), pill toast with ink outline + offset shadow, success shows mint check bubble, error shows cherry alert bubble; auto-dismiss 2.6 s (4.2 s for errors). |
| **UpdatePrompt** | `components/UpdatePrompt.svelte` + `client/update.svelte.ts` | Rendered in the root layout; shown only when `update.ready` (a new service worker took over an open page that is still running an older build). Fixed bottom-centre (`bottom: calc(92px + env(safe-area-inset-bottom))`, `z-70`, `pointer-events-none` wrapper / auto pill) so it sits above the bottom nav; butter-soft fill, 2 px ink outline, 20 px radius, hard shadow, 36 px sky refresh tile, Fredoka 15 px label, `btn-sm btn-primary` Reload, 44 px dismiss icon button. `role="status"` / `aria-live="polite"`. |
| **Duplicate popups** | `components/Composer.svelte` + `routes/(app)/trips/[id]/+page.svelte` | Nested sticker `Sheet` over the open sheet (scroll-lock counted in `Sheet.svelte`): butter `copy` icon tile 44 px, Fredoka 19 px headline **"1 duplicate image found and skipped"** / **"N duplicate images found and skipped"**; Composer variant title "Duplicate picture", sentence "Already uploaded by Léo / Gem / you."; Trips variant title "Duplicate image skipped" / "Duplicate images skipped", one dashed-border row per uploader ("Already uploaded by **Léo**" + soft count pill), helper "The same picture(s) are already saved in your shared history or trips, so it/they were not uploaded again.", full-width coral **OK**. |
| **Your color card** | Settings (`routes/(app)/settings/+page.svelte`) | Card "Your color" with a round swatch preview (user icon on the picked colour), intro copy, a 4×2 grid of preset swatch buttons (Sky, Coral, Mint, Butter, Lavender, Rose, Teal, Orange — 44 px min height, ink text on the colour, 2 px ink outline + offset shadow + check icon when active, `aria-pressed`, label "Use Lavender (#b18cff)"), and a custom form: native `<input type="color">` (50 px box in the field frame) + monospace `#rrggbb` readout + **Save**. |
| **Empty states** | inline | `.card-pop`/dashed containers with Pip + Fredoka title + one soft sentence + optional CTA. Sleeping Pip for nothing-yet/offline/no-locations; winking Pip for picture picker/history-empty/join; happy Pip for default. |
| **Join layout** | `routes/join/**` | Centred column: Pip 132 px with pop-in → wordmark → soft tagline → `.card-pop` form card; butter + coral-soft sparkle doodles at the top corners; dead invite swaps Pip to sleepy and offers "Use another link". |
| **Install / push notices** | Home, settings (`PushNotice`, `PushControls`) | Sticker-row cards with a 44 px coloured icon tile (butter smartphone for install, coral bell for push, sunken bell when denied), title, one short paragraph, and sticker/quiet buttons. Both roles see the same notices (push is available to both now). |

### 6.1 Map skin — vector tiles in "Sticker & Ink"

The maps use **MapLibre GL** with **OpenFreeMap vector tiles** (OpenMapTiles schema) and a style that lives in the repo: `src/lib/client/map/style-light.json` and `style-dark.json` (91 layers, generated from OpenFreeMap Liberty by `scripts/build-map-style.mjs` — `npm run map:style` — and recoloured to the tokens above). Light/dark switch follows `prefers-color-scheme`. Only Noto Sans Regular/Bold/Italic glyphs are fetched from OpenFreeMap; POI icons, shields, area patterns, rail hatches and 3D buildings are dropped so the map reads as a flat sticker backplate.

| Map element | Light | Dark |
|---|---|---|
| Land / background | paper `#f8f1e2` | paper `#131118` |
| Water / waterways | soft sky `#c9dcff` / `#8db4f7` | deep navy `#1c2a4a` / `#3d62a8` |
| Parks / woods / grass | mint `#d9f4e3`, `#cdeedb`, `#e2f5e3` | dark mint `#17352c`, `#173229`, `#152c26` |
| Buildings | warm cream `#ece0c9` with `#d9c7a8` outline | sunken `#262332` with `#353143` outline |
| Main roads (motorway / primary–trunk) | coral `#ff8b7e` / butter `#ffd447`, **ink casing `#1f1b2d`** | coral `#ff8375` / butter `#ffd86b`, near-black casing `#07060b` |
| Secondary / minor / service roads | white with warm tan casing | `#3a3648` / `#2e2b3b` / `#262332` with dark casing |
| Labels | ink place names, soft road/water names, cream halo | light ink place names, soft road/water names, paper halo |
| Pins | sky `#6b9bff` / coral `#ff6b5c` fill, ink outline, hard shadow, cream halo dot | same fills via `--sky`/`--coral` (dark variants), ink outline, black shadow |
| Accuracy circle | theme colour, 16 % fill + 0.85 line | same |

**Pin anatomy:** a teardrop with a pointed tip at the bottom centre (anchored `bottom`), outlined in ink with a 2 px offset hard shadow, a cream halo ring and a theme-coloured dot in the head, stuck into an 11 px ink-ringed ground dot that marks the exact coordinate. Photo pins swap the head dot for the picture thumbnail.

**Framing:** every fit (`fitMapPadded`) pads 15 % of the container on left/right/bottom and at least the pin height + 10 px on top, with `maxZoom` 15 on the Live map and 14 on the History map; a single pin is centred. The zoom control keeps the sticker look (40 px buttons, 2 px ink border, 14 px radius, hard shadow; icons inverted in dark mode) and the attribution is a small card.

---

## 7. Motion

| Motion | Spec |
|---|---|
| Button / tile press | `transform: translate(3px,3px)` + shadow → none, 100 ms ease-out |
| Button hover | brightness 1.03 only (no lift) |
| Sheet enter | `sheet-up`: translateY(28px)+opacity .6 → 0/1, 220 ms cubic-bezier(.2,.9,.3,1); backdrop fades 160 ms |
| Toast enter | `toast-in`: translateY(-10px) scale(.97) → 0/1, 200 ms |
| Pop-in (Pip / cards on join) | scale .96 → 1.01 → 1, 240 ms |
| Active presence dot | slow opacity pulse (`pulse-soft`, 1.4 s) |
| Skeletons | sunken blocks pulsing 1.4 s (no shimmer gradient) |
| Spinners | 16 px ring, 3 px border, currentColor, spin |
| Reduced motion | `prefers-reduced-motion: reduce` collapses all animation/transition durations to ~0 and disables smooth scrolling |

No parallax, no page-transition choreography, no bouncing beyond the single 1.01 overshoot.

---

## 8. Iconography & illustration rules

- All icons are inline SVG drawn on a 24 grid with 2 px strokes, round caps and round joins; no fills except tiny dots. No emoji as icons, no icon fonts, no external icon packages.
- Doodles are allowed to have fills (sparkle butter/cream) and thicker joins, but keep ink outlines.
- Pip appears at most once per screen region; never stretched, never rotated, never given extra facial detail.

---

## 9. Copy deck & tone

**Rules:** short, friendly, a little cheeky; sentence case; contractions are fine; no exclamation-mark spam; errors say what to do next; never technical words like "token", "API", "subscription" in primary copy (Settings may say "notifications", "invite link", "this device").

| Where | Copy |
|---|---|
| Wordmark / tagline | `annoy me` · "a tiny private place for two" |
| Join card | "you're invited" · **"You've got an invite."** · "No account. No password. Pick a name for this device and you're in." · fields "Your name (optional)", "Name this device" · button **"Join"** · footer link "How installing works" |
| Fresh install card (`/join`) | eyebrow "fresh start" · **"You're first. This is your account."** · "This install is just for two. Pick a name and name this device — you'll get a 24-hour invite link for your person right after." · fields "Your name", "Name this device" · button **"Create account & get invite link"** (heart icon) · footnote "After this, nobody can create another account here — your person joins with your invite link." · loading state "Checking this install…" · title "Set up · Annoy Me" |
| Home invite card (until user two joins) | eyebrow "one more step" · **"Invite your person"** · "You're in. Send this one-time link to your person so they can join and pick their own name. It's valid for 24 hours." · link box "invite link · single use · expires in 24 h" + mono URL + **Copy link** / **Share…** · note "Shown only once. Lost it or it expired? Make a new link below — the newest link replaces the old one." · button **"Create 24-hour invite link"** / **"New invite link"** · when the URL is not in memory but a link is live: dashed note "**A link is already active** — it expires in N h. A link can only be shown once, so if you need to send it again, make a new one below." · toast "{name} joined! 🎉"; header reads "annoy your person" until they join |
| Invite-link popup (Home `Sheet`, only while user two hasn't joined) | **"Your invite link expired"** · "The 24-hour link you made for your person has run out and they haven't joined yet. Make a new link and send it to them." — or **"Your invite link was replaced"** · "A newer invite link was created for your person, so the old one no longer works. Make a new link if you need to send it again — only the newest link works." · buttons **"Create a new 24-hour link"** (primary, link icon) + **"Not now"** (quiet) · footnote "Only the newest link works, and a link can only be shown once." |
| Update banner (`UpdatePrompt`, prod only) | butter `.card-pop-sm` pill floating above the bottom nav: sky refresh tile + **"A new version is ready"** + coral **"Reload"** + quiet **×** dismiss; `toast-in` entrance |
| Reset install (owner, Settings → Data & backups) | **"Start over"** · "Reset this install: the database and every picture are moved into a backup folder on the server, then the app starts fresh with no accounts. `.env` (including push keys) stays. Everyone is signed out and you create the first account again." · button **"Reset install…"** · sheet **"Reset this install?"** with the same explanation + field "Type RESET to confirm" + Cancel / **Reset install** · toast "Install reset — old data saved in backups/reset-…" |
| Dead invite | **"This invite won't work"** · "Invites are single-use and expire after a day. Ask for a fresh link, or paste a newer one below." · "Use another link" |
| Home header (both roles) | eyebrow "hey there" · **"annoy {other person's name}"** (the other person's display name from `me.partner` — same for both people) |
| Status card (Home, both people — the other person's) | "how they're doing" · "Active now" / "Last seen 4 min ago" / "not seen yet" · "Last known spot" · "Updated 4 min ago" · "No location yet" / "It appears here once their app shares a position." · "Sharing is paused" → "They're not sharing their location or status right now." · "Battery" (heart-rate tile hidden for now) · offline/error: "Can't check on them right now" / "Couldn't load their status" |
| Countdown card (Home, both people) | zero: **"When do you see each other again?"** · "Set a shared countdown — you'll both see it here." · **"Set"** · active: eyebrow "countdown · until we see each other again" · label or **"Until we see each other again"** · tiles "13 DAYS · 23 HRS · 59 MIN · 57 SEC" / "01 MO · 08 DAYS · 23 HRS" · "Counting down to Fri, Feb 5, 2027, 03:02 PM (your time). Set by Gem." · **"Edit"** / **"Clear"** · expired: **"It's time! 🎉"** · "You made it to Sun, Dec 27, 2026, 03:02 PM. Hope it's a good one." · **"Set a new countdown"** / **"Clear"** · confirm "Remove the countdown for both of you?" · sheet: "Set a countdown" / "Edit countdown" · "Counts down to the moment you see each other again. You both see the same countdown, and either of you can change or clear it." · "Label (optional)" / "Next visit" · "How do you want to set it?" **"Add a duration"** / **"Pick a date"** · "Amount" / "Unit" (Minutes, Hours, Days, Weeks, Months) · quick "1 day / 3 days / 1 week / 2 weeks / 1 month" · "Minutes and hours are exact durations. Days, weeks and months follow the calendar: 1 month from 31 Jan lands on 28 Feb (29 Feb in a leap year), and a day keeps the same time on the clock." · "Date and time (your time)" · Preview "Fri, Jan 15, 2027, 06:30 PM — 19 days, 3 hours, 26 minutes, 51 seconds from now." / "That time has already passed — pick a future time." / "That's too far away — pick a time within the next 10 years." · errors "Pick a date and time." / "Enter a whole number of units from 1 to 9999." / "Pick a time in the future." / "Pick a time within the next 10 years." / "You're offline — connect to change the countdown." · **"Start countdown"** / **"Save countdown"** / **"Remove countdown"** · toasts "Countdown started" / "Countdown updated" / "Countdown removed" |
| Live-map preview card (Home, both people) | **"Open the live map"** · **"344 km apart"** · "Updated 4 min ago" / "Sharing is paused" / "No location yet" / "See where you both are" · distances always metric, adapting m ↔ km ("850 m apart", "1.2 km apart", "344 km apart", "1,235 km apart") |
| Send tiles (2×2 row-tiles, both roles) | **"Send something"** / "pick your weapon" · "Quiet note · no buzz" · "Notify · buzz their phone" · "Picture · share a moment" · "Draw · doodle for them" |
| Composer | "Send something" · tabs "Quiet / Notify / Picture / Draw" · placeholders "a little nothing, just because…", "something that deserves a buzz…", "say something about it…", "say something about your masterpiece…" · hints "Arrives quietly — no notification.", "Buzzes their phone.", "Off = just "Sent you something".", "Off = "📷 Sent you a picture".", "Off = "✏️ Sent you a drawing"." · "On their lock screen" · "Pick a picture to send" / "Private to the two of you · max 12 MB · you choose what happens to its location below" · **location switch** "Save location with this picture" + hints "Location data is stripped from this picture." / "Found in the photo: 48.8500, 2.3500 — it will be saved with the picture." / "No location in the photo — your current location will be used when you send." / "No location in the photo, and this device can't share its location here — it will be sent without a location." · buttons "Choose photo", "Take photo", "Choose again", "Retake", "Send quietly", "Send notification", "Send picture", "Send drawing", "Finding location…" · toast "Couldn't get your location — sending the picture without it." |
| Toasts | "Sent quietly 🤫" · "Sent — go annoy them 💥" · "Picture sent 📸" · "Doodle sent ✏️" · "Test sent — check your phone 🔔" · "Sharing updated" · "Location history deleted" · "Device removed" · "Invite link copied" · "Name saved" · "Deleted" · "Couldn't get your location — sending the picture without it." · "Notifications on — send a test from Settings" |
| Latest / Home thread | **"Latest"** + "All messages ↓" · **"Messages"** + coral "{n} new" pill · "Everything you two send each other lands here." (offline: "Saved messages — reconnect to sync.") · "Mark all read" · empty: **"Nothing here yet"** / "Send the first note — quiet, loud, a picture or a doodle — and it will show up here." · "Load older" · footer "made for two · self-hosted with love" · order on Home for both: header → Latest → notifications notice → install card → other person's status card → "Open the live map" card → Send something → Messages |
| Push notices | "Get a buzz when they message you" · "Turn on notifications on this device. Quiet notes stay quiet either way." · "Turn on notifications" · "Turning on…" · "Add to Home Screen for notifications" · "Notifications are blocked" · **"Notifications need HTTPS"** → "You're on a plain http:// address. Open the app from an https:// link (or localhost) to turn on push — on your local network, use a tunnel or the deployed site." · **"Notifications need the installed app"** → "The dev server has no service worker, so push can't be turned on here. Use the production build (npm run build && npm start) or the deployed https:// site." · "This browser can't show notifications" · Settings: "Notifications are on for this device" / "Buzzes arrive even when the app is closed." / "Turn on notifications here" / "Turn on" / "Send test" / "Add to Home Screen to get notifications" / "Show me how" / "I've installed it" / "Notifications are blocked in this browser" / "Check again" |
| Draw tab | "YOUR DOODLE" · "Paper" / "Night" · "Doodle something for them" · "Draw with your finger — they get it as a picture." · swatch labels "Ink / Coral / Butter / Mint / Sky / Cherry / Grape / White brush" · **"Advanced"** · "Pick a colour" / "Or type a hex code" / "Use" / "Recent" / "Use recent colour #2D9CDB" / "Use a hex colour like #6B9BFF." · active chip "Brush · Coral" / "Fill · Coral" / "Fill · #2D9CDB" / "Eraser" · tools **"Pen" · "Fill" · "Eraser" · "Undo" · "Clear"** · hint "Fill: pick a colour, tap Fill, then tap an area on the canvas." · canvas aria "Drawing canvas. Fill tool: tap a closed area to fill it with the current colour." · "Caption (optional)" / placeholder "say something about your masterpiece…" · "Show caption in notification" / "Off = "✏️ Sent you a drawing"." · button **"Send drawing"** · toast **"Doodle sent ✏️"** |
| History | eyebrow "your memory wall" · **"History"** · "{n} memories" pill · "Every picture and doodle you send each other, grouped by day — pictures with a saved location are pinned on a map too." (with trips included: "… — plus the photos and videos from your trips — grouped by day. …") · tabs "Timeline" / "Map {located count}" / "Trips {count}" · **Timeline:** day headings "TODAY" / "YESTERDAY" / "SAT, DEC 5" (uppercase eyebrow) over a square-tile grid for pictures **and drawings** (no text on tiles; coral unread dot top-right; small card pin badge on located pictures; mint pencil badge on drawings; **one heart badge per liker top-left** in that person's accent colour — two hearts side by side when both like it; with "Include trips in the timeline" on, trip photo tiles and trip video tiles — centered play badge, "Video from trip …" aria, per-liker hearts — join the same day grid; **Include trips in the timeline** is ON by default) · status line "Showing 1–50 of 100+ · scroll for the next 25 (the top 25 unload)" when more than 50 · **like filters** above the grid (`role="group"` "Filter by likes"): two `heart` toggle buttons **Liked by you** and **Liked by {name}** (`aria-pressed`; active solid coral) — neither = all, one = that person's likes, **both = only memories liked by both**; active helper "Showing pictures, doodles & trip media liked by you / by {name} / by both of you" + **Show all** link; per-filter empty states "You haven't liked anything yet" / "Nothing liked by {name} yet" / "No pictures liked by both yet" + **Show all memories** · "Show older" · **Map:** "Tap a pin or a picture to open it." · rail cards "{You/name} · just now" + caption + "51.5000, -0.1200" · map (pins + rail + tab badge) shows only the newest {historyMapLimit} located pictures (default 30, Settings → History); footer "Map data © OpenStreetMap contributors · {located} of {total} pictures have a location", or "… · newest X of Y located pictures (change the limit in Settings)" when capped · empty timeline: **"Nothing here yet"** / "Send a picture or a doodle from Home and it will live here — with its location, if you keep it." / "Send a picture" · map empty: **"No locations saved yet"** / "Switch on "Save location with this picture" when sending a photo — it uses the photo's own GPS, or your current location if the photo has none." · detail sheet title "Picture" (or "Doodle" for drawings) · location box "SAVED LOCATION" · "From the photo's own GPS tags" / "From the sender's device location · ± 22 m" · **Map ↗** · delete confirm "Delete this picture for good?" |
| Trips tab (History → Trips) | tab **Trips** (suitcase icon + count pill) · header pill "{n} trips" · subtitle "Trips you've taken — on your own or together — each with its own photo & video wall, notes and map." · **New trip** (coral, plus icon) · empty state: happy Pip + **"No trips yet"** + "Create a trip for a getaway or a day out. Add photos and videos — photos with a location light up on the trip's map." + **"Create a trip"** · intro row "Create a trip for a getaway or a day out. Add photos and videos — photos with a location light up on the trip's map." + **New trip** · **cards listed chronologically, newest on top and oldest at the bottom** (by the latest item taken; undated trips by creation): 92 px cover tile (newest photo or video poster, or suitcase icon; item-count badge bottom-right), Fredoka 19 px title, kind pill (**Duo** coral `users` / **Personal** sky `user`), soft **time-window pill** (`clock` icon: "07/26 - 09/26" when spanning more than one month, "08/25" within one month, hidden when undated), "by you / by Sam · 3 photos · 1 video · 6 on the map", 2-line notes preview |
| New trip sheet | **"New trip"** · "Trip name" (placeholder "Lisbon weekend, Summer road trip…", max 80) · "Who's it for?" two radio sticker cards: **Personal** (sky; "Just yours — only you can add photos and edit it.") / **Duo** (coral; "Both of you can add photos and edit it.") · "What happened? (optional — you can edit it later)" textarea (no maxlength) · **"Create trip"** (suitcase) → toast "Trip created" → opens the trip |
| Trip page `/trips/<id>` | back link "‹ Trips" (History stays active in the dock) · eyebrow "duo trip" / "personal trip" · Fredoka 30 px title + pencil icon button (owners) · pills Duo/Personal + count pill "{n} photos" / "1 photo · 2 videos" / "2 videos" + soft **time-window pill** (`clock` icon: "07/26 - 09/26" or "03/18"; hidden when no item has a date; aria "Trip time window: …") + "made by you / by Sam · Dec 26, 2026" · 320 px map card with cluster pins + caption "Map data © OpenStreetMap contributors · Tiles by OpenFreeMap · 6 of 7 items on the map" + "Tap a pin to see its photo — pins with a number hold several photos taken at the same spot." · when some items lack GPS: dashed pill "2 images with no geo-tag" under the map (hidden when all are geotagged); when none are located the map is replaced by a dashed card: **"2 images with no geo-tag"** + "Pins come only from each photo's own GPS info, never from where you are when uploading — and videos don't carry a usable geo-tag — so there's nothing on the map." · **"What happened"** card (notes with preserved line breaks; **Edit** button for owners; non-owners see a lock note "This is a personal trip — only Sam can edit it or add photos.") · **"Photos & videos"** grid grouped by the day each item was taken (date heading in text: "TODAY" / "YESTERDAY" / "FRI, JUL 10" / "SAT, JUL 11, 2025" / "UNKNOWN DATE" → 3/4-column tiles → next date; order oldest or newest first per Settings → History; video tiles show the poster + centered play badge; location-pin badge only when the photo has a geo-tag; duo trips add a dot in that person's accent colour for who added it; **one heart badge per liker** in their accent colour top-left; aria "Open video taken Fri, Jul 10 — added by you / Sam" + " · liked by you / Sam / both of you" when liked; the wall renders at most 50 tiles with the status line "Showing 1–50 of 60 · scroll for the next 25 (the top 25 unload)" and shifts the window by 25 as you scroll in the wall's order) · owners: **Add photos & videos** (primary, multi-select, `accept="image/*,video/*"`) + **Take photo** (sky), "Save location with these photos" switch ("From each photo's own GPS tags when the file has them — never your current location. Videos stay off the map. Off = no location saved."), progress "Adding 2 of 5…", a dismissable **"Read on this phone"** metadata report card (dashed hairline, sunken background, `role="status"`): headline "Geotag found in 1 of 2 photos" / "Geotags found in all N photos" / "No geotag found in this photo" / "No geotags found in these N photos", a line "Date-time found in X of Y photos. This metadata is read locally from the original file and sent separately from the image.", one row per added photo (up to 6 + "+N more": filename, "geotag 35.6869, 139.6917" or "no geotag", local date-time with "(file date)" when from `lastModified`), Hide link, and the iOS Options → Include Location tip when any photo lacks GPS on iOS, duplicate popup "N duplicate image(s) found and skipped" + "Already uploaded by …" rows, dashed delete-trip row with **Delete trip** (danger) · empty: **"No photos or videos in this trip yet"** |
| Edit trip sheet | **"Edit trip"** · "Trip name" (max 80) · "What happened" textarea (min 180 px, **no maxlength**) + "No length limit — write as much as you like. Both of you can edit this trip." / "Only you can edit this personal trip." · **"Save changes"** → toast "Trip saved" |
| Cluster + trip photo sheets | **"Photos here"** — "3 photos taken at (roughly) the same spot. Tap one to open it." + 3-column thumbnail grid → opens **"Photo"** or **"Video"** (play tile icon): trip title, "added by you", "Taken Fri, Jul 10, 2026 · 11:58 AM" (or "Date unknown"); photos show the full image, videos a `<video controls playsinline poster>` on a black frame; Saved location box for geotagged photos (coords, "From the photo's own GPS tags", **Map ↗**) or "This photo has no geo-tag — it stays off the map." / "This video has no geo-tag — it stays off the map."; **`LikeSummary` row** ("Liked by you" / "Liked by Sam" pills in each person's accent colour when they like it, ghost chips when not), the caller's **Favorite / Favorited** button (heart, `aria-pressed`, solid coral when active, `aria-label` "Remove your like" / "Like this"), **Save image** / **Save video** (downloads the stored original — JPEG `.jpg` or legacy `.webp` / video), **Delete** (owners). Cluster pin: 58×74 butter teardrop with the newest taken 34 px thumb/poster and a coral count badge (min 24 px, Fredoka 700 12 px, ink border, 1 px hard shadow) |
| Message detail sheet | title "Message" · "Picture / Notification / Quiet note / Drawing" · "from You / {name} · Today · 11:15 PM" (with a dot in the sender's accent colour) · "SAVED LOCATION" · "Map ↗" · pills "Read 11:15 PM" / "Sent — not read yet" / "Unread" · "Preview shown" / "Preview hidden" · **`LikeSummary`** pills "Liked by you" / "Liked by {name}" (filled in that person's accent colour with a heart when they like it; ghost "You" / "{name}" when not) · **Favorite / Favorited** (heart, `aria-pressed`, solid coral when you like it — pictures & drawings; `aria-label` "Remove your like" / "Like this") · "Save image" (downloads the stored original JPEG / legacy WebP) · "Gone for good once deleted." · "Delete" |
| Live map page | eyebrow "live location" · **"Live map"** · presence pill (other person) · "{name}'s last spot: 48.8600, 2.3600 · 20 min ago" / "{name} isn't sharing their location." / "No location from {name} yet." · distance card **"344 km apart"** / "Straight-line distance between your last spots." (or "Distance between you shows here once you both have a shared spot.") · legend "You · 2 min ago / off / no spot yet" · "{name} · 1 min ago / off / no spot yet" · request row: "Sends {name} a notification to share a fresh spot." + **"Request update!"** ("Sending…" → "Request sent", 15 s cooldown) · sharing card: "Sharing is on" / "Updates every 5 min while this app is open. {name} can see your location." / **"Share now"** / "Only while this app is open · {n} spots in the last 24 h." / paused: **"Your location is off"** / "{name} can't see your location. Turn it on in Settings → Sharing to share again." · "Sharing settings" · footer "Map data © OpenStreetMap contributors. Locations refresh only while each person's app is open." · toasts "Request sent" / "Couldn't send — {name} has notifications off." · no track chips, no filler |
| Settings (one layout for both people) | eyebrow "the controls" · **"Settings"** + Pip · **Sharing** (own switches: "Off = nothing is collected or shared.", "Shown on {name}'s status card.", "Updated X ago", "Delete location history", "Open the live map") · **Notifications** (same intro + push controls: "Turn this on to get a buzz when {name} sends you something. Quiet notes never buzz. On iPhone, add the app to your Home Screen first.") · **Devices** ("Only the two of you, ever. Each person joins once; after that, links can only add a device to your own account — they never change a name or settings."; owner-only while unclaimed: coral "Invite {name}" / "A one-time link so they can join this server as your partner. They choose their own name. Once they join, this option disappears for good — nobody can create a second partner account." / **Create partner invite**; after claim: "**{name} has joined — the partner account is locked. Nobody can create another partner account.**"; device list "Yours"/"{name}" + "· this device" + push pills; "Add a device to your account" / "One-time link for another phone, tablet or browser. It only adds a device to your own account — it never renames you or changes settings, and it doesn't sign out your other devices." / **Create device link**; fresh card "FRESH PARTNER INVITE · SINGLE USE" / "FRESH DEVICE LINK · ADDS ONE DEVICE" + "expires in 24 h" + URL + **Copy link** + **Share…**; history rows "Partner invite" / "Owner invite" / "Your device link" / "Partner device link" + Used/Open/Expired) · **History** ("Photos on the map (1–100)" / "Only the newest photos with a location appear as pins on the History map." + number input + **Save**; "Order photos in trips" / "Days on a trip's photo wall, and the photos inside each day. Photos are grouped by the day they were taken (from each image's own date)." + **Oldest first** / **Newest first**, active one coral primary; "Include trips in the timeline" / "Also show the photos and videos you added to trips in the History timeline, grouped by the day they were taken. On by default." + coral Switch, default ON; "Images loaded at once (10–200)" + number input + **Save**; "Load / unload per scroll (5–100)" + number input + **Save**) · **Your name** ("Shown to {name} and on their notifications") · **Your color** (intro "The colour that shows up as you — your status card, your map pin, your messages and trip uploader dots. {name} sees it too.", 8 preset swatches + custom colour picker + **Save**) · **Data & backups** · **Version** pill "Up to date" / "New version on the server" / "Server needs a rebuild" · "This app · on this device" ("v{version} · {commit}", commit subject, "Built with uncommitted local changes") · "Server · running build" ("v{version} · {commit}", commit subject, "Built {date}") · update card "A newer version is on the server" / "This app is running {this}, the server is on {that}. Reload to pick up the new version (your session stays signed in)." / **Reload to update** · rebuild card "The server checkout is ahead of its running build" / "Repo checkout: {commit} · {subject}" / "Running build: {…}" / "The repo was updated (pulled) but the server is still running an older build. Rebuild and restart it:" + `git pull && ./install.sh` · note "The version bumps automatically with every commit (pre-commit git hook, `npm run hooks:install`); the short commit hash and subject are added at build time. The app checks the server build while it is open and offers Reload when it changes." · **Help & about** ("Install & notification help", "Live map & sharing status", "Annoy Me" / "made for two") · **Sign out on this device** + "Signing out ends this device's session. To come back, open a device link from another signed-in device (or ask the server admin for one)." |
| Join — device link | eyebrow "you're already in" · **"Add this device."** · "This link adds this device to your account. It can't change your name or settings." · field "Name this device" · button **"Add this device"** (no "Your name" field). Person invite keeps "YOU'RE INVITED" / "You've got an invite." + "Your name (optional)" + **"Join"**; while the preview loads the button says "Checking link…" |
| Help | **"Installing & notifications"** · "Annoy Me is a Progressive Web App — a website that installs like an app. No App Store, no accounts." · tabs "iPhone / Android / Computer" (with a tiny "you" tag on the detected one) · "Little emergencies" |
| Offline | banner "Offline — showing saved data" · offline page **"You're offline"** / "Pip can't reach the server right now. Your messages are safe — reconnect and try again." / "Try again" |
| 404 / error | **"Lost, are we?"** / "This page doesn't exist. Maybe Pip doodled over it." · **"Something went sideways"** / "An unexpected error happened. Give it another try in a moment." |

Emoji currently in product copy: 🙃 💥 🤫 📸 🔔 🎉 🫶 📷 ✏️. Keep it to that flavour; never use emoji where an ink icon exists.

---

## 10. Screen compositions (hierarchy at a glance)

```
JOIN [/join/<code>]                     HOME [/] — partner (he is "Alex")
┌ doodle ✦            doodle ✦ ┐       ┌ hey there                    [Pip] ┐
│          ( Pip 132 )          │       │ annoy Alex                         │
│          annoy me             │       │ Latest                  All messages ↓│
│  ┌ card-pop ────────────────┐ │       │ [thumb] Alex · Picture ●    11:15  │
│  │ YOU'RE INVITED           │ │       │   from the eiffel tower    Read  │
│  │ You've got an invite.    │ │       │ [thumb] You · Picture        11:10  │
│  │ [Your name        ]      │ │       │   london walk              Sent  │
│  │ [Name this device ]      │ │       │ [bell]  You · Notification   11:05  │
│  │ [♥ Join            ]     │ │       │   hey you 👋               Sent  │
│  └──────────────────────────┘ │       │ [notifications notice if needed]   │
│         How installing works  │       │ [install card if needed]           │
└───────────────────────────────┘       │ ┌ card-pop StatusCard ──────────┐  │
                                        │ │ how they're doing   [Active now] │  │
HOME [/] — owner (she is "Sam")         │ │ ◉ Last known spot 48.86, 2.36 │  │
┌ hey there                    [Pip] ┐  │ │ [Battery 78%]                 │  │
│ annoy Sam                           │  │ └───────────────────────────────┘  │
│ Latest                  All messages ↓│ │ [⌁ dotted route] Open the map   ›  │
│ [thumb] Sam · Picture ●      11:15  │  │ Send something     pick your weapon│
│   from the eiffel tower    Read     │  │ [Quiet] [Notify] [Picture] [Draw]  │
│ [thumb] You · Picture        11:10  │  │ Messages              [2 new] [✓ all]│
│   london walk              Read     │  │ Everything you two send each other │
│ [bell]  Sam · Notification   11:05  │  │ TODAY                              │
│   hey you 👋               Read     │  │ [bell] You · Notification   11:15  │
│ [notifications notice if needed]    │  │   hey you 👋                 Sent  │
│ [install card if needed]            │  │ [image] Alex · Picture  ●   11:15  │
│ Send something     pick your weapon │  │   from the eiffel tower  Read   │
│ [Quiet] [Notify] [Picture] [Draw]   │  │ ( Home  History  Settings )        │
│ Messages              [2 new] [✓ all]│  └────────────────────────────────────┘
│ Everything you two send each other  │
│ TODAY                               │  NAV (both roles): Home · History · Settings
│ [bell] You · Notification    11:15  │  The live map (/map, "Live map") is a page
│   hey you 👋                  Sent  │  with a "‹ Home" back link, opened from the
│ [image] Sam · Picture  ●     11:15  │  partner's map preview, the owner's "Your live
│   from the eiffel tower     Read    │  map" card below Send something, or Settings.
│ [► pin] Open the live map  Updated 2m  │  "Add this device." join variant has no name
│ ( Home  History  Settings )         │  field and an "Add this device" button.
└─────────────────────────────────────┘

COMPOSER SHEET (both roles)             HISTORY [/history] — Timeline (Locket grid)
┌ Send something                     ✕ ┐ ┌ YOUR MEMORY WALL   [6 pictures] ┐
│ [Quiet] [Notify] [■ Picture ■] [Draw] │ │ History                        │
│ ┌ preview frame (thumb) ───────────┐ │ │ Every picture you send each    │
│ │            [photo]               │ │ │ other, grouped by day — and    │
│ └──────────────────────────────────┘ │ │ pinned on a map whenever a     │
│ [Choose again] [Retake]              │ │ location was saved.            │
│ CAPTION (OPTIONAL) [say something…]  │ │ [■ Timeline ■] [ Map  4 ]      │
│ ┌ Show caption in notification  (●)┐ │ │ TODAY                          │
│ └ Off = "📷 Sent you a picture".  ┘ │ │ [thumb●pin] [thumb] [thumb]    │
│ ┌ Save location with this pic (●) ┐ │ │ [thumb]     [thumb●pin]        │
│ │ Found in the photo: 48.8500,    │ │ │                                │
│ │ 2.3500 — it will be saved…      │ │ │ YESTERDAY                      │
│ └─────────────────────────────────┘ │ │ [thumb]     [thumb]            │
│ [ ➤ Send picture                 ]  │ │ [ Show older ]                 │
└─────────────────────────────────────┘ │ ( Home  History  Settings )    │
                                        └────────────────────────────────┘
LIVE MAP [/map] (page, Home back link)  HISTORY → Map tab
┌ ‹ Home             [Active now]     ┐ ┌ map frame ─ (MapLibre, isolated)┐
│ LIVE LOCATION                       │ │  (pin)● Paris     (pin)●        │
│ Live map                            │ │  thumbnail pins in heads,         │
│ Sam's last spot: 48.8606, 2.3376    │ │  tips on the exact spots          │
│ ┌ map frame (22px, ink 2px, 4px sh)┐│ │                    [+] [−]        │
│ │   ●pin Sam            ●pin You   ││ │ OpenFreeMap © OpenMapTiles …     │
│ │  15% padding each side, +heads   ││ └───────────────────────────────────┘
│ │ OpenFreeMap © OpenMapTiles … [+] ││ Tap a pin or a picture to open it.
│ └──────────────────────────────────┘│ ┌ [thumb] ─┐ ┌ [thumb] ─┐      │
│ [You · 2 min ago] [Sam · 1 min ago] │ │ You · 2m  │ │ Sam · 5m  │ →    │
│ Sends Sam a notification … [Request]│ │ london walk│ │ eiffel    │      │
│ Sharing is on … [Share now]         │ │ 51.5,-0.12│ │ 48.85,2.35│      │
│ ( Home  History  Settings )         │ │ Map data © OSM · Tiles by OpenFreeMap│
└─────────────────────────────────────┘ └────────────────────────────────┘

OWNER SETTINGS [/settings]               SHEET (Home message detail)
┌ THE CONTROLS              his side ┐   ┌ Message                     ✕ ┐
│ Settings                           │   │ [image] Picture               │
│ ┌ Sharing          [Sharing active]┐│   │ from Alex · Today · 11:15 PM  │
│ │ Location sharing          (●)  ││   │ ┌ full image frame ──────────┐│
│ │ Open the live map          ○   ││   │ └────────────────────────────┘│
│ │ Window  (6h) [24h] (48h) (7d)  ││   │ from the eiffel tower         │
│ │ Share battery              (●)  ││   │ ┌ ◉ SAVED LOCATION  [Map ↗] ┐│
│ └ Updated 2 min ago [Delete hist.]┘│   │ │ 48.8500, 2.3500            ││
│  ◉ Open your live map              │   │ │ From the photo's own GPS…  ││
│ Devices & notifications            │   │ └────────────────────────────┘│
│  [Notifications are on …][Send test]│   │ [✓ Read 11:15 PM] [Preview …] │
│  [Owner phone] [Her phone] …       │   │ [Save image]  [Delete]        │
│ Invite & add devices               │   └───────────────────────────────┘
│  "Sam has joined — the partner     │
│   account is locked."              │   PARTNER SETTINGS: Your name · Your
│  Add a device to your account      │   devices · Add a device (same own block,
│  [Create device link]              │   fresh link card + history) · Notifications
│  [fresh device link … Copy Share]  │   · Help & about · Sign out on this device
│  Your device link · Partner device…│
└────────────────────────────────────┘
```
```

Every screen uses the same rhythm: eyebrow → page title (with a pill or action on the right) → one soft sentence → content cards → floating nav. Nothing is centred except join/error/empty moments.

---

## 11. Accessibility of the visual system

- **Focus:** global `:focus-visible` 3 px solid `--focus` with 2 px offset (blue in light, butter in dark) — visible on paper, cards, accents and map chrome.
- **Contrast:** every text/background pair in the token set passes 4.5 : 1 (§2.3). `--ink-soft` is never used below 11 px on tinted backgrounds without checking.
- **Meaning not by colour alone:** unread = dot + bold text + "new" pill; presence = tint + label; paused = icon + text; push health = icon + label.
- **Targets:** all tappable elements ≥ 44 px; switches 36 px tall inside a 64 px-wide control with generous row padding.
- **Motion:** reduced-motion kills transforms/animations; nothing flashes more than 3 times per second (pulse is a slow opacity fade).
- **Images:** every `<img>` has descriptive or empty alt; media is framed but never cropped (`object-fit: contain`); captions are real text below the image.
- **Map:** the map container is labelled (`role="application" aria-label`); the same location facts are always available as text above/on the status card, so the map is never the only way to read them.
- **Sheets:** `role="dialog" aria-modal="true"`, labelled by the sheet title, focus moved into the panel and returned on close, body scroll locked, Escape supported.
- **Live regions:** toasts (`role="status"`), offline banner, saving/error banners (`role="alert"` for errors).

---

## 12. Implementation map

| Token / asset | Where |
|---|---|
| Colour tokens, component classes, keyframes, MapLibre skin + pin styles | `src/app.css` (MapLibre structural CSS imported at the top) |
| Vector map styles (Sticker & Ink light / dark) | `src/lib/client/map/style-light.json`, `style-dark.json` — generated by `scripts/build-map-style.mjs` (`npm run map:style`) |
| Fonts | `@import '@fontsource-variable/fredoka'` in `src/app.css`; CSP `font-src 'self' data:` in `vite.config.ts` |
| Icons | `src/lib/components/Icon.svelte` |
| Mascot | `src/lib/components/Pip.svelte` |
| Icons/app icon | `scripts/make-icons.mjs` → `static/icons/*` |
| Manifest / theme colours | `static/manifest.webmanifest`, `src/app.html` |
| Offline page | `static/offline.html` (same tokens, static, no scripts) |
| First-run onboarding | `src/routes/join/+page.svelte` (state check → "You're first. This is your account." setup vs paste-link form); "Invite your person" card in `src/routes/(app)/+page.svelte` |
| Reset install UI | `src/routes/(app)/settings/+page.svelte` ("Start over" block + `Sheet` with typed RESET confirmation); CLI `scripts/reset.mjs` (`npm run reset`) |
| Fresh invite handoff | `src/lib/client/invites.svelte.ts` (`freshInvites` store + dev-only LAN URL rewrite) |
| Update prompt | `src/routes/+layout.svelte` (`controllerchange` → `get-version` → `update.markReady()`, foreground `registration.update()`), `src/lib/client/update.svelte.ts`, `src/lib/components/UpdatePrompt.svelte`, `src/service-worker.ts` (`message` → `get-version`) |
| Trips | `src/routes/(app)/history/+page.svelte` (Trips tab + New trip sheet), `src/routes/(app)/trips/[id]/+page.svelte` (trip page), `src/lib/components/TripMap.svelte`, `src/lib/shared/trip-cluster.ts` (clustering), `src/lib/shared/trip-order.ts` (day grouping + oldest/newest order), `src/lib/client/images.ts` (shared photo helpers; `readExifMeta`/`readTripImageMeta`), `src/lib/client/map/mapkit.ts` (`createTripClusterPin`, `TRIP_PIN_HEIGHT`), `src/app.css` (`.trip-cluster-*`) |
| Reference screens | `/`, `/history` (Timeline + Map), `/map`, `/settings`, `/help`, `/join`, `/join/<code>` (legacy `/inbox` and `/sent` are redirects only) |

---

## 13. Still open on the visual side

- **Light-theme screenshots** have not been eyeballed on a device yet (the build was verified in dark mode); tokens are symmetric, so expect only minor tweaks (e.g. paper vs card contrast on status tiles).
- **Real-device typography:** Fredoka Variable + system body should be checked on iOS Safari (safe areas, status bar tint with `black-translucent`).
- **Drawing canvas:** shipped (M5b) — Paper/Night square canvas in the ink frame, round sticker colour swatches, sticker buttons for Eraser/Undo/Clear, mint Draw tab/tile. It was verified functionally on a LAN-http origin (synthetic pointer strokes → send → inbox); a real finger-drawing pass on a phone is part of the M7 device checklist.
- **Notifications notices in dev/LAN:** the butter "Notifications need HTTPS" and sunken "Notifications need the installed app" cards use the standard notice layout; check their contrast in the light theme.
- **Splash screen:** iOS uses `background_color #131118`; a light-mode splash would need an iOS media-specific startup image (optional polish).
- **Haptics:** `navigator.vibrate(10)` on send/press is Android-only and not wired yet; add if it feels good on his phone.
- **Symmetric pass (2026-12-26):** status card + live-map preview for both people ("how they're doing"), Live map with two coloured layers (sky = You, coral = the other person) and one shared sharing card, one Settings layout for both (Sharing · Notifications · Devices · Your name · Data & backups · Help & about), coral "Invite {name}" block only while the partner is unclaimed, and gender-neutral copy throughout. Verified in dark mode in the in-app browser for both people; light-theme device pass still open (above).
- **Live map slimmed down (2026-12-26):** tracks/polylines gone; the map shows only the latest spots (You sky, the other person coral). New compact "Request update!" row (sky button) and shortened copy on the whole page (eyebrow "live location", "{name}'s last spot: …", legend, "Sharing is on / Your location is off" card, one-line footer). Settings → History card with "Photos on the map (1–100)" number input + Save; History Map footer/badge reflect the limit (default 30). Verified in dark mode in the in-app browser.
- **Onboarding + reset pass (2026-12-26):** fresh-install card on `/join` ("You're first. This is your account." — coral Pip + `.card-pop`), Home "Invite your person" card (coral heart tile + butter link box with Copy / Share), and the owner "Start over" block + reset `Sheet` reuse the existing tokens, 2 px ink borders, hard shadows and button hierarchy (`btn-coral`, `btn-danger`). Verified in dark mode in the production build; light-theme eyeball still pending with the rest.
- **Update + link-invalidation pass (2026-12-26):** the "A new version is ready" banner reuses the butter/sky sticker language and sits above the nav dock; the invite popup reuses `Sheet` with a primary coral action and a quiet alternative. Both verified in dark mode in the production build.
- **Trips pass (2026-12-27):** history gets a third tab with the suitcase sticker, trip cards reuse the card/cover/pill language, the trip page is a stack of map frame → notes card → square-tile photo wall, and cluster pins read as a "stack" (thumb + coral count badge on a butter pin) so several photos at one spot stay one sticker. Icons added: `suitcase`, `user`, `users`. Verified in dark mode in the production build (History → Trips empty state, New trip sheet, trips list, trip page with 3 cluster pins, cluster sheet, photo sheet, Edit trip sheet). **Trip metadata follow-up (2026-12-27):** the trip page now leads with the map + photo wall by taken day ("FRI, JUL 10" / "SUN, JUL 12" / "UNKNOWN DATE"), a dashed "2 images with no geo-tag" pill under the map (hidden when all geotagged; dashed card when none located), a two-button "Order photos in trips" sticker choice in Settings → History (coral primary on the active order), and "Taken {date} · {time}" in the photo sheet. Verified in dark mode in the production build at `:5185`. **Trip videos (2026-12-27):** video tiles reuse the square sticker tile with a centered play badge over the poster frame; the sheet's native video controls sit inside the same framed image box (black background) with the "Video" title and play tile; "Add photos & videos" keeps the primary coral button. Verified in dark mode at `:5185` with a real MP4 (flower clip) and a MediaRecorder WebM. **Trip time window + order (2026-12-27):** the window reuses the soft pill with the `clock` icon next to the count pill on the trip header and the kind pill on Trips cards; verified in dark mode at `:5185` (cards "07/26 - 09/26", "08/25", "03/18", undated cards without a pill; list order Undated snaps → No dates yet → Lisbon weekend → Iceland ring road → Paris day). **Favorites + trips-in-timeline (2026-12-27):** `.btn-coral` now exists (solid coral, same as `.btn-primary`) so "New trip", "Create a trip" and the active heart/filter buttons render coral as specified; hearted tiles get a coral heart badge top-left; the trip-media sheet reuses the trip page sheet layout inside History; the "Include trips in the timeline" switch uses the coral tone in Settings → History. Verified in dark mode at `:5185`.
- **Timeline/media/colour pass (2026-12-27):** History headings are day-first ("TODAY", "YESTERDAY", "SAT, DEC 5") with a quiet status line ("Showing 1–50 of 100+ · scroll for the next 25 (the top 25 unload)"); trip media joins that grid by default; heart badges/hearts stay coral (semantic favorite) while person identity uses each person's chosen accent (greeting, status-card dot + map-pin tile, map pin/dot/accuracy/legend via `--pin-color`, message sender dots, trip uploader dots, device icon tiles). Settings gains the "Your color" card (8 preset swatches + native colour input) and two window inputs in History; Composer and Trips share the duplicate-popup sheet (butter copy tile, Fredoka headline, uploader rows + count pill). Verified in dark mode at `:5185`. **Per-person likes pass (2026-12-27):** hearts now take each liker's chosen accent colour (the earlier coral-heart note is superseded) — tile badges come from `LikeBadges` (one 24 px round heart per liker, side by side when both like an item) on History, trip-wall and trip-history tiles; detail sheets and trip sheets show `LikeSummary` pills ("Liked by you" / "Liked by {name}" filled with the liker's accent colour + heart, ghost "You" / "{name}" otherwise); the History filter row has two `heart` toggle buttons (Liked by you / Liked by {name}) that fill coral when pressed, with the active helper line and Show all link. Verified in dark mode as owner and partner at `:5185` (both liked → two hearts in sky + coral, detail pills filled, filters showing 4 / 4 / 2 memories and the partner's view swapping names). **Owner dots + phone metadata pass (2026-12-27):** every History timeline tile shows the upload-owner dot bottom-right (sky for the owner's items, coral for the partner's, title "Added by you/Gem"), matching the trip-wall dots; Composer shows the dashed "Read on this phone" report (geotag + date-time), and Trips shows the per-batch report card after adding files. Verified in dark mode at `:5185`: timeline dots on 3 message tiles + 2 trip tiles, Composer report for a GPS JPEG ("Geotag: found — 48.8566, 2.3522 · Date-time: Jul 10, 2026, 09:30 AM") and a plain JPEG ("Geotag: not in this file · Date-time: not in this file"), Trips report "Geotag found in 1 of 2 photos · Date-time found in 2 of 2 photos" with per-file rows; the 1-geotag photo landed on the trip map (2 of 4 items on the map, 2 without geo-tag).
- **Reciprocal + History pass (2026-12-25):** shared Home thread, History timeline (thumbnail cards, day labels), History Map (`.photo-pin` thumbnail pins with selected coral ring), location block in the composer (sky switch + hint under it) and the Saved location box in `MessageDetail` follow the existing Sticker & Ink rules (2 px ink outlines, offset shadows, ink-on-accent, sky = map/location, coral = sending/unread). Verified in the dark theme in the in-app browser; the light-theme device pass is still open (above).

- **Drawing fill/advanced colours + distance + countdown pass (2026-12-27):** the Draw tab adds an **Advanced** entry at the end of the swatch row (butter when open or a custom colour is active) that unfolds a dashed panel with a native colour well, a live swatch + mono hex field + **Use**, and a **Recent** row; an active-colour chip (`Fill · #2D9CDB`) leads the tool row (Pen · Fill · Eraser · Undo · Clear), with the fill hint underneath. Home gains the **countdown card** (butter-soft "It's time! 🎉" state, paper ticker tiles with Fredoka 28 px numbers, coral `hourglass` tile) right under the header, and the live-map card subtitle turns bold **"344 km apart"** before the soft "Updated …". The Live map page adds a butter `route` **distance card** under the header summary. New icons: `fill`, `droplet`, `hourglass`, `route`. Verified in dark mode at :5185 (en-US locale still showing **km**, not miles): countdown zero state, 2-week duration counting down with 1 s ticks (days/hrs/min/sec tiles), partner edit to a 40-day target showing adaptive **01 MO · 08 DAYS · 23 HRS** + "Set by Gem", date-picked target, past-date validation, expired **It's time! 🎉** state with duration-first editing and Clear; Home "344 km apart · Updated just now" and map "344 km apart" card (Paris ↔ London); Draw tab with two ink boxes filled coral and a custom `#2D9CDB`, Advanced panel, recents surviving reload, undo removing only the last fill, Night switch keeping fills inside the ink outlines (after lowering `FILL_TOLERANCE` to 12), and a sent drawing whose exported JPEG contains the fills. Temp data, server and builds cleaned up afterwards.

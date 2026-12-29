-- Stickers (2026-12-29)
--
-- Static sticker images stored on the server per person (owner / partner), NOT shared between
-- the two users. Files live in DATA_DIR/stickers/<role>/<id>.webp (always WebP, longest side
-- ≤ 512 px, metadata stripped) and are served only to authenticated sessions of that same user;
-- every device of that user caches the list + image blobs locally in IndexedDB.
--
-- stickers: metadata + ordering. `last_used_at` drives the "latest use" order (a freshly added
-- sticker starts with last_used_at = created_at so it appears on top); `pinned_at` is the
-- favorite pin (pinned stickers sort above unpinned ones). Timestamps are epoch milliseconds.
--
-- storage_usage.stickers_bytes: new bucket for DATA_DIR/stickers in Settings → Data & backups.

CREATE TABLE stickers (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mime         TEXT NOT NULL DEFAULT 'image/webp',
  width        INTEGER NOT NULL CHECK (width > 0),
  height       INTEGER NOT NULL CHECK (height > 0),
  size_bytes   INTEGER NOT NULL CHECK (size_bytes >= 0),
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  pinned_at    INTEGER
);
CREATE INDEX stickers_user_order ON stickers(user_id, last_used_at DESC, created_at DESC);

ALTER TABLE storage_usage ADD COLUMN stickers_bytes INTEGER NOT NULL DEFAULT 0;

-- Storage usage (2026-12-28)
--
-- media.thumb_size_bytes: exact size of the stored WebP thumbnail/poster next to the full file,
-- so a media entry can report its whole on-disk upload footprint (full + thumbnail). New uploads
-- fill it at write time; NULL on older rows is filled lazily from disk (voice rows have 0).
--
-- storage_usage: singleton cache (id = 1) of the latest full scan of DATA_DIR for Settings →
-- Data & backups. A GET returns this cached value ("computed X ago"); the Recompute button POSTs
-- a fresh recursive scan (uploads, Spicy ciphertext, derivative cache, SQLite files, everything
-- else under the data directory).

ALTER TABLE media ADD COLUMN thumb_size_bytes INTEGER
  CHECK (thumb_size_bytes IS NULL OR thumb_size_bytes >= 0);

CREATE TABLE storage_usage (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  total_bytes    INTEGER NOT NULL,
  uploads_bytes  INTEGER NOT NULL,
  spicy_bytes    INTEGER NOT NULL,
  cache_bytes    INTEGER NOT NULL,
  database_bytes INTEGER NOT NULL,
  other_bytes    INTEGER NOT NULL,
  computed_at    INTEGER NOT NULL
);

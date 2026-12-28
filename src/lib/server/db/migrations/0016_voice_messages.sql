-- Voice messages (2026-12-28)
--
-- Adds 'voice' to the allowed message kinds. SQLite cannot alter a CHECK constraint, so the
-- messages table is rebuilt with the same columns plus the new kind. `push_jobs` references
-- messages(seq) ON DELETE CASCADE, so its rows are copied aside and restored across the drop
-- (otherwise dropping the old table would wipe pending notifications).
--
-- Voice recordings are stored in `media` like any other upload, with their length in the new
-- nullable `duration_ms` column (NULL for pictures and videos). No thumbnail is written for
-- audio; the original audio file is streamed by GET /api/v1/media/{id} with Range support.

CREATE TABLE messages_new (
  seq                   INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id             TEXT NOT NULL UNIQUE,
  sender_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind                  TEXT NOT NULL CHECK (kind IN ('silent', 'notify', 'picture', 'drawing', 'voice')),
  body                  TEXT,
  media_id              TEXT REFERENCES media(id) ON DELETE SET NULL,
  preview               INTEGER NOT NULL DEFAULT 1 CHECK (preview IN (0, 1)),
  created_at            INTEGER NOT NULL,
  read_at               INTEGER,
  photo_lat             REAL,
  photo_lon             REAL,
  photo_accuracy_m      REAL,
  photo_location_source TEXT,
  favorited_at          INTEGER,
  owner_favorited_at    INTEGER,
  partner_favorited_at  INTEGER
);

INSERT INTO messages_new
  (seq, client_id, sender_id, kind, body, media_id, preview, created_at, read_at,
   photo_lat, photo_lon, photo_accuracy_m, photo_location_source,
   favorited_at, owner_favorited_at, partner_favorited_at)
SELECT
  seq, client_id, sender_id, kind, body, media_id, preview, created_at, read_at,
  photo_lat, photo_lon, photo_accuracy_m, photo_location_source,
  favorited_at, owner_favorited_at, partner_favorited_at
FROM messages;

CREATE TABLE push_jobs_backup AS SELECT * FROM push_jobs;
DELETE FROM push_jobs;
DROP TABLE messages;
ALTER TABLE messages_new RENAME TO messages;
CREATE INDEX messages_created ON messages(created_at);
CREATE INDEX messages_sender ON messages(sender_id, seq);
CREATE INDEX messages_kind_seq ON messages(kind, seq);

INSERT INTO push_jobs
  (id, message_seq, subscription_id, provider, status, attempts, next_attempt_at,
   last_error, created_at, sent_at)
SELECT
  id, message_seq, subscription_id, provider, status, attempts, next_attempt_at,
  last_error, created_at, sent_at
FROM push_jobs_backup;
DROP TABLE push_jobs_backup;

ALTER TABLE media ADD COLUMN duration_ms INTEGER
  CHECK (duration_ms IS NULL OR duration_ms > 0);

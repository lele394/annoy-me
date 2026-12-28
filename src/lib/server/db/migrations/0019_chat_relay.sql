-- Chat relay (2026-12-28)
--
-- Chat is end-to-end encrypted and history lives on the devices (IndexedDB), not on the server.
-- The server is only a short-lived encrypted relay:
--   chat_envelopes: one opaque encrypted payload (text / media reference / reaction) per row.
--   chat_blobs:     opaque encrypted media blobs (photo, video, poster, voice) stored as files in
--                   DATA_DIR/chat/<id>.bin; this table tracks ownership + size.
--   chat_envelope_blobs: which blobs an envelope needs (so delivered/expired envelopes can
--                   release their blob files).
--   chat_receipts:  which devices have stored an envelope locally. An envelope is deleted once
--                   every active device of both people has acknowledged it (or after TTL expiry).
-- Envelope payloads are AES-GCM ciphertext produced on the devices with the shared E2E key; the
-- server never parses, sniffs or logs them, and only knows ids, sizes and timestamps.
--
-- storage_usage.chat_bytes: new bucket for DATA_DIR/chat in Settings → Data & backups.

CREATE TABLE chat_blobs (
  id         TEXT PRIMARY KEY,
  sender_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX chat_blobs_created ON chat_blobs(created_at);

CREATE TABLE chat_envelopes (
  seq              INTEGER PRIMARY KEY AUTOINCREMENT,
  id               TEXT NOT NULL UNIQUE,
  sender_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sender_device_id TEXT REFERENCES devices(id) ON DELETE SET NULL,
  created_at       INTEGER NOT NULL,
  ciphertext       BLOB NOT NULL
);
CREATE INDEX chat_envelopes_created ON chat_envelopes(created_at);

CREATE TABLE chat_envelope_blobs (
  envelope_id TEXT NOT NULL REFERENCES chat_envelopes(id) ON DELETE CASCADE,
  blob_id     TEXT NOT NULL REFERENCES chat_blobs(id) ON DELETE CASCADE,
  PRIMARY KEY (envelope_id, blob_id)
);
CREATE INDEX chat_envelope_blobs_blob ON chat_envelope_blobs(blob_id);

CREATE TABLE chat_receipts (
  envelope_id TEXT NOT NULL REFERENCES chat_envelopes(id) ON DELETE CASCADE,
  device_id   TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  acked_at    INTEGER NOT NULL,
  PRIMARY KEY (envelope_id, device_id)
);
CREATE INDEX chat_receipts_device ON chat_receipts(device_id);

ALTER TABLE storage_usage ADD COLUMN chat_bytes INTEGER NOT NULL DEFAULT 0;

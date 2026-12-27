-- Spicy: end-to-end encrypted section. The server only stores public key-derivation parameters,
-- a wrapped (encrypted) content key and opaque ciphertext; plaintext never reaches this database.
--
-- spicy_key: one row per pair (id = 1). `salt`/`wrapped_cek` are base64; `wrapped_cek` is
--   IV || AES-GCM(KEK, CEK) where KEK is derived from the master password on the devices.
--   Changing the master password keeps `key_id` + `created_at` and only replaces the wrap.
-- spicy_items: one encrypted picture per row; the ciphertext files live in DATA_DIR/spicy/.
-- spicy_notes: shared notes encrypted on the devices; `body` is base64(IV || ciphertext).
CREATE TABLE IF NOT EXISTS spicy_key (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  key_id TEXT NOT NULL,
  kdf TEXT NOT NULL DEFAULT 'PBKDF2-SHA-256',
  iterations INTEGER NOT NULL,
  salt TEXT NOT NULL,
  wrapped_cek TEXT NOT NULL,
  set_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS spicy_items (
  id TEXT PRIMARY KEY,
  added_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  full_bytes INTEGER NOT NULL,
  thumb_bytes INTEGER NOT NULL,
  meta_bytes INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS spicy_items_created ON spicy_items(created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS spicy_notes (
  id TEXT PRIMARY KEY,
  added_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS spicy_notes_created ON spicy_notes(created_at DESC, id DESC);

-- Annoy Me — initial schema
-- Times are epoch milliseconds (UTC). Booleans are INTEGER 0/1.

CREATE TABLE users (
  id           TEXT PRIMARY KEY,
  role         TEXT NOT NULL UNIQUE CHECK (role IN ('owner', 'partner')),
  display_name TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);

CREATE TABLE devices (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name               TEXT NOT NULL,
  platform           TEXT NOT NULL CHECK (platform IN ('ios', 'android', 'other')),
  user_agent         TEXT,
  created_at         INTEGER NOT NULL,
  last_seen_at       INTEGER,
  app_state          TEXT CHECK (app_state IN ('foreground', 'background')),
  battery_pct        INTEGER CHECK (battery_pct IS NULL OR (battery_pct BETWEEN 0 AND 100)),
  charging           INTEGER CHECK (charging IS NULL OR charging IN (0, 1)),
  battery_updated_at INTEGER
);
CREATE INDEX devices_user ON devices(user_id);

CREATE TABLE sessions (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id    TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  revoked_at   INTEGER
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_device ON sessions(device_id);
CREATE INDEX sessions_expires ON sessions(expires_at);

CREATE TABLE invites (
  id                 TEXT PRIMARY KEY,
  code_hash          TEXT NOT NULL UNIQUE,
  role               TEXT NOT NULL CHECK (role IN ('owner', 'partner')),
  created_by         TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at         INTEGER NOT NULL,
  expires_at         INTEGER NOT NULL,
  used_at            INTEGER,
  used_by_device_id  TEXT REFERENCES devices(id) ON DELETE SET NULL
);
CREATE INDEX invites_expires ON invites(expires_at);

CREATE TABLE media (
  id          TEXT PRIMARY KEY,
  sender_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mime        TEXT NOT NULL,
  width       INTEGER NOT NULL,
  height      INTEGER NOT NULL,
  size_bytes  INTEGER NOT NULL,
  sha256      TEXT NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  created_at  INTEGER NOT NULL
);

CREATE TABLE messages (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id  TEXT NOT NULL UNIQUE,
  sender_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('silent', 'notify', 'picture', 'drawing')),
  body       TEXT,
  media_id   TEXT REFERENCES media(id) ON DELETE SET NULL,
  preview    INTEGER NOT NULL DEFAULT 1 CHECK (preview IN (0, 1)),
  created_at INTEGER NOT NULL,
  read_at    INTEGER
);
CREATE INDEX messages_created ON messages(created_at);
CREATE INDEX messages_sender ON messages(sender_id, seq);

CREATE TABLE push_subscriptions (
  id               TEXT PRIMARY KEY,
  device_id        TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint         TEXT NOT NULL UNIQUE,
  p256dh           TEXT NOT NULL,
  auth             TEXT NOT NULL,
  user_agent       TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  last_success_at  INTEGER,
  last_failure_at  INTEGER,
  failure_count    INTEGER NOT NULL DEFAULT 0,
  disabled_at      INTEGER,
  disabled_reason  TEXT
);
CREATE INDEX push_subs_user ON push_subscriptions(user_id, disabled_at);
CREATE INDEX push_subs_device ON push_subscriptions(device_id);

CREATE TABLE push_jobs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  message_seq     INTEGER NOT NULL REFERENCES messages(seq) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
  provider        TEXT NOT NULL DEFAULT 'webpush',
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'cancelled')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error      TEXT,
  created_at      INTEGER NOT NULL,
  sent_at         INTEGER,
  UNIQUE (message_seq, subscription_id, provider)
);
CREATE INDEX push_jobs_due ON push_jobs(status, next_attempt_at);

CREATE TABLE location_samples (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id   TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  client_id   TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  lat         REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lon         REAL NOT NULL CHECK (lon BETWEEN -180 AND 180),
  accuracy_m  REAL CHECK (accuracy_m IS NULL OR accuracy_m >= 0),
  altitude_m  REAL,
  speed_mps   REAL CHECK (speed_mps IS NULL OR speed_mps >= 0),
  heading_deg REAL,
  source      TEXT NOT NULL DEFAULT 'pwa' CHECK (source IN ('pwa', 'native')),
  UNIQUE (device_id, client_id)
);
CREATE INDEX location_user_time ON location_samples(user_id, recorded_at);
CREATE INDEX location_device_time ON location_samples(device_id, recorded_at);

CREATE TABLE heart_rate_samples (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bpm         INTEGER NOT NULL CHECK (bpm BETWEEN 20 AND 250),
  recorded_at INTEGER NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('manual', 'coros')),
  created_at  INTEGER NOT NULL
);
CREATE INDEX hr_user_time ON heart_rate_samples(user_id, recorded_at DESC);

CREATE TABLE sharing_settings (
  user_id           TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  location_enabled  INTEGER NOT NULL DEFAULT 1 CHECK (location_enabled IN (0, 1)),
  share_history     INTEGER NOT NULL DEFAULT 1 CHECK (share_history IN (0, 1)),
  history_hours     INTEGER NOT NULL DEFAULT 24 CHECK (history_hours BETWEEN 1 AND 168),
  share_battery     INTEGER NOT NULL DEFAULT 1 CHECK (share_battery IN (0, 1)),
  share_heart_rate  INTEGER NOT NULL DEFAULT 1 CHECK (share_heart_rate IN (0, 1)),
  telemetry_epoch   INTEGER NOT NULL DEFAULT 0,
  updated_at        INTEGER NOT NULL
);

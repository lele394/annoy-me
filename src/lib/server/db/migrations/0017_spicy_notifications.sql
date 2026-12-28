-- Spicy notifications + per-user opt-out (2026-12-28)
--
-- Spicy pictures and notes now send a content-free doorbell push ("Something spicy happened 🔥")
-- to the other person's enabled subscriptions. There is no message row for Spicy content (the
-- server only holds opaque ciphertext), so `push_jobs` is rebuilt with a nullable `message_seq`
-- and an optional `hint_json` column holding the complete PushHint for non-message pushes.
-- Existing message jobs keep their `message_seq` (and `hint_json` NULL), so message delivery and
-- retries are unchanged.
--
-- users.spicy_notifications: per-user setting (Settings → Spicy), default 1. When 0, the other
-- person adding a Spicy picture or note creates no Spicy push jobs for this user.

CREATE TABLE push_jobs_new (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  message_seq     INTEGER REFERENCES messages(seq) ON DELETE CASCADE,
  subscription_id TEXT NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
  provider        TEXT NOT NULL DEFAULT 'webpush',
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'cancelled')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error      TEXT,
  created_at      INTEGER NOT NULL,
  sent_at         INTEGER,
  hint_json       TEXT,
  UNIQUE (message_seq, subscription_id, provider)
);

INSERT INTO push_jobs_new
  (id, message_seq, subscription_id, provider, status, attempts, next_attempt_at,
   last_error, created_at, sent_at)
SELECT id, message_seq, subscription_id, provider, status, attempts, next_attempt_at,
       last_error, created_at, sent_at
FROM push_jobs;

DROP TABLE push_jobs;
ALTER TABLE push_jobs_new RENAME TO push_jobs;
CREATE INDEX push_jobs_due ON push_jobs(status, next_attempt_at);

ALTER TABLE users ADD COLUMN spicy_notifications INTEGER NOT NULL DEFAULT 1
  CHECK (spicy_notifications IN (0, 1));

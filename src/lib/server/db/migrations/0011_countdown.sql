-- Shared countdown until the two of you see each other again: a single row for the pair (id = 1).
-- `target_at` is a UTC epoch in milliseconds; `set_by` is whoever last set or edited it (NULL if
-- that account is ever gone). Either person can set, edit or clear the countdown.
CREATE TABLE IF NOT EXISTS countdown (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  label TEXT NOT NULL DEFAULT '',
  target_at INTEGER NOT NULL,
  set_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

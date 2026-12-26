-- History map limit (2026-12-26)
--
-- The History map shows only the newest N located pictures. Each person can change N in
-- Settings (1–100, default 30). The old live-map track columns in sharing_settings
-- (share_history, history_hours) are no longer read or written.

ALTER TABLE users ADD COLUMN history_map_limit INTEGER NOT NULL DEFAULT 30
  CHECK (history_map_limit BETWEEN 1 AND 100);

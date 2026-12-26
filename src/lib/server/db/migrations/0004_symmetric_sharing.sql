-- Symmetric sharing (2026-12-26)
--
-- Both people now share location/battery with each other, so both users get their own
-- sharing_settings row (the partner's is created here with the same safe defaults as the
-- owner's; updateSharing/heartbeat/telemetry endpoints operate on the caller's own row and
-- create the row lazily if it is missing). SELECT FROM users keeps this safe on a fresh DB
-- where setup has not seeded the users yet.

INSERT OR IGNORE INTO sharing_settings
  (user_id, location_enabled, share_history, history_hours, share_battery, share_heart_rate, telemetry_epoch, updated_at)
SELECT id, 1, 1, 24, 1, 1, 0, CAST(strftime('%s', 'now') AS INTEGER) * 1000
  FROM users
 WHERE role = 'partner';

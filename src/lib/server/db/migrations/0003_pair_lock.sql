-- Pair lock + never-expiring logins (2026-12-25)
--
-- users.claimed_at: when this person first joined (first device). A person can be invited
-- (person invite) only while claimed_at IS NULL — once claimed, links can only add devices
-- to an existing account (invites.kind = 'device').
-- invites.kind: 'person' (claims an account, once ever) or 'device' (adds a device to an account).
-- sessions.expires_at: 0 = never expires (kept for schema compatibility; sessions are only
-- ended by sign-out, device removal or admin revoke).

ALTER TABLE users ADD COLUMN claimed_at INTEGER;

UPDATE users
   SET claimed_at = COALESCE(
       (SELECT MIN(d.created_at) FROM devices d WHERE d.user_id = users.id),
       (SELECT MIN(s.created_at) FROM sessions s WHERE s.user_id = users.id)
   )
 WHERE claimed_at IS NULL
   AND (EXISTS (SELECT 1 FROM devices d WHERE d.user_id = users.id)
        OR EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = users.id));

ALTER TABLE invites ADD COLUMN kind TEXT NOT NULL DEFAULT 'person' CHECK (kind IN ('person', 'device'));

UPDATE sessions SET expires_at = 0 WHERE expires_at > 0;

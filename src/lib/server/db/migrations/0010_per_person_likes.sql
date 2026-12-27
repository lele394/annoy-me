-- Per-person likes (hearts) (2026-12-27)
--
-- Likes used to be one shared `favorited_at` flag per picture/trip item: either person toggled it
-- for both. Now each person has their own like timestamp:
--   owner_favorited_at / partner_favorited_at (NULL = not liked by that person, ms of their first
--   like on that item; re-liking keeps the timestamp).
-- Existing shared favorites are backfilled as liked by BOTH people so nothing hearted before
-- disappears from the "Liked by you" / "Liked by <name>" / "Liked by both" filters. The old
-- `favorited_at` columns are kept untouched for migration history and are no longer read or
-- written by the app.

ALTER TABLE messages ADD COLUMN owner_favorited_at INTEGER;
ALTER TABLE messages ADD COLUMN partner_favorited_at INTEGER;
ALTER TABLE trip_images ADD COLUMN owner_favorited_at INTEGER;
ALTER TABLE trip_images ADD COLUMN partner_favorited_at INTEGER;

UPDATE messages
   SET owner_favorited_at = favorited_at,
       partner_favorited_at = favorited_at
 WHERE favorited_at IS NOT NULL;

UPDATE trip_images
   SET owner_favorited_at = favorited_at,
       partner_favorited_at = favorited_at
 WHERE favorited_at IS NOT NULL;

-- Spicy likes (flames) (2026-12-27)
--
-- Per-person likes on encrypted Spicy pictures, mirroring messages / trip_images (0010): each
-- person has their own like timestamp (NULL = not liked, ms of their first like), so either of
-- you can flame a picture for yourself without touching the other person's like, and the
-- timeline can filter by "Liked by you", "Liked by <name>" or both.
--
-- Likes are metadata only (which role liked which opaque item id) — never picture content,
-- captions or notes; the ciphertext is untouched and stays opaque to the server.
ALTER TABLE spicy_items ADD COLUMN owner_favorited_at INTEGER;
ALTER TABLE spicy_items ADD COLUMN partner_favorited_at INTEGER;

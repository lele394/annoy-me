-- Favorites ("hearts") + include trip media in the History timeline (2026-12-27)
--
-- favorited_at: NULL = not a favorite, otherwise the ms timestamp when it was hearted (keeping
-- the first heart time when it is already set). Favorites are shared pair state: either person
-- can heart/unheart picture & drawing messages and trip photos/videos, and both see the hearts.
--
-- include_trip_media: per-user setting (Settings -> History) — when 1, the History timeline also
-- lists the photos and videos added to trips, grouped by the month they were taken.

ALTER TABLE messages ADD COLUMN favorited_at INTEGER;

ALTER TABLE trip_images ADD COLUMN favorited_at INTEGER;

ALTER TABLE users ADD COLUMN include_trip_media INTEGER NOT NULL DEFAULT 0
  CHECK (include_trip_media IN (0, 1));

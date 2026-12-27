-- Trip photo metadata from the image itself (EXIF): capture time + per-photo GPS only (2026-12-27)
--
-- taken_at: when the photo was taken, in ms — read from the image's own EXIF date
-- (DateTimeOriginal → CreateDate → ModifyDate), then the file's own date; null = unknown.
-- Rows added before this migration never stored an EXIF date, so they keep the upload date
-- they were grouped by until now.
--
-- Location on trip photos now comes ONLY from the image's own GPS tags: earlier 'device'
-- fallback spots (the uploader's current location) are cleared.
--
-- trip_photo_order: per-user preference for the trip photo wall ('oldest' or 'newest' first).

ALTER TABLE trip_images ADD COLUMN taken_at INTEGER;

UPDATE trip_images SET taken_at = created_at WHERE taken_at IS NULL;

UPDATE trip_images
   SET lat = NULL, lon = NULL, accuracy_m = NULL, location_source = NULL
 WHERE location_source = 'device';

ALTER TABLE users ADD COLUMN trip_photo_order TEXT NOT NULL DEFAULT 'oldest'
  CHECK (trip_photo_order IN ('oldest', 'newest'));

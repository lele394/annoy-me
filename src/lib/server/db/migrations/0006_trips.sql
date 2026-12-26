-- Trips: shared photo albums with a map, free-form notes and per-trip upload rights.
-- A personal trip is owned by its creator (only they may add/remove photos and edit it);
-- a duo trip is owned by both people. Both people can always view every trip.

CREATE TABLE trips (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('personal', 'duo')),
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notes      TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX trips_created ON trips(created_at DESC);

CREATE TABLE trip_images (
  id              TEXT PRIMARY KEY,
  trip_id         TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  media_id        TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  added_by        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  lat             REAL CHECK (lat IS NULL OR lat BETWEEN -90 AND 90),
  lon             REAL CHECK (lon IS NULL OR lon BETWEEN -180 AND 180),
  accuracy_m      REAL CHECK (accuracy_m IS NULL OR accuracy_m >= 0),
  location_source TEXT CHECK (location_source IS NULL OR location_source IN ('exif', 'device')),
  created_at      INTEGER NOT NULL
);
CREATE INDEX trip_images_trip ON trip_images(trip_id, created_at);
CREATE INDEX trip_images_media ON trip_images(media_id);

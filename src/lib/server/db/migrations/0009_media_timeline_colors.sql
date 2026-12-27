-- Media derivatives + dedup, timeline windowing, trips-in-timeline default, accent colours
-- (2026-12-27)
--
-- media_cache: per-picture derivative cache bookkeeping. Pictures are stored as JPEG and served
-- to the app as a smaller WebP (MEDIA_DERIVATIVE_MAX_EDGE, default 1200 px) built on the fly. An
-- image requested more than MEDIA_CACHE_HITS_PER_DAY times in one UTC day (default 2 → on the
-- 3rd hit) is written to the on-disk derivative cache for MEDIA_CACHE_TTL_DAYS days (default 5);
-- each cache hit resets cached_until. When there is no row (or an expired one) the picture is
-- built on the fly and only the hit counter is kept.
--
-- media_sha256: lookup index for upload-time dedup (same normalised picture uploaded twice).
--
-- users.timeline_window / timeline_step: how many tiles the History timeline and trip walls render
-- at once (default 50) and how many load/unload per scroll (default 25).
--
-- users.include_trip_media: now ON by default — existing users who never turned it off get the
-- trips-in-the-timeline view enabled; anyone who explicitly turned it off can turn it back on in
-- Settings → History. Fresh installs default to 1 in ensureInstallRows().
--
-- users.accent_color: each person's chosen colour ("#rrggbb", NULL = role default: owner sky
-- #6b9bff, partner coral #ff6b5c).

CREATE TABLE media_cache (
  media_id     TEXT PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
  day          TEXT NOT NULL,
  hits_today   INTEGER NOT NULL DEFAULT 0,
  cached_until INTEGER NOT NULL DEFAULT 0,
  cache_key    TEXT,
  last_hit_at  INTEGER,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX media_cache_until ON media_cache(cached_until);

CREATE INDEX media_sha256 ON media(sha256);

ALTER TABLE users ADD COLUMN timeline_window INTEGER NOT NULL DEFAULT 50
  CHECK (timeline_window BETWEEN 10 AND 200);
ALTER TABLE users ADD COLUMN timeline_step INTEGER NOT NULL DEFAULT 25
  CHECK (timeline_step BETWEEN 5 AND 100);
ALTER TABLE users ADD COLUMN accent_color TEXT;

UPDATE users SET include_trip_media = 1;

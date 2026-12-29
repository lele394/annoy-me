-- Data migrations (2026-12-29)
--
-- Tracks one-time non-SQL data migrations that run automatically at boot after the numbered
-- schema migrations (e.g. moving existing trip uploads from DATA_DIR/uploads/ into
-- DATA_DIR/trips/<tripId>/). SQL schema changes continue to live in the numbered .sql files
-- and schema_migrations.

CREATE TABLE IF NOT EXISTS data_migrations (
  name       TEXT PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

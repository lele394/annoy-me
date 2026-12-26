-- Reciprocal messaging + photo location history (2026-12-25)

ALTER TABLE messages ADD COLUMN photo_lat REAL;
ALTER TABLE messages ADD COLUMN photo_lon REAL;
ALTER TABLE messages ADD COLUMN photo_accuracy_m REAL;
ALTER TABLE messages ADD COLUMN photo_location_source TEXT;

CREATE INDEX messages_kind_seq ON messages(kind, seq);

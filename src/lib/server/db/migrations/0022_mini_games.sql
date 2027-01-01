-- Mini-games (2027-01-01)
--
-- One active game between the two people at a time (partial unique index on status = 'active').
-- state_json stores the complete game state; every game state carries the required `last_move`
-- field (null before the first move) and last_move_json is a NOT NULL copy of it, written in the
-- same statement (JSON 'null' before the first move). Finished games stay as read-only records;
-- starting another game marks the old active row 'abandoned' in the same transaction.

CREATE TABLE games (
  id              TEXT PRIMARY KEY,
  game_type       TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'finished', 'abandoned')),
  state_json      TEXT NOT NULL,
  last_move_json  TEXT NOT NULL,
  turn_role       TEXT CHECK (turn_role IS NULL OR turn_role IN ('owner', 'partner')),
  winner_role     TEXT CHECK (winner_role IS NULL OR winner_role IN ('owner', 'partner')),
  created_by      TEXT NOT NULL CHECK (created_by IN ('owner', 'partner')),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  finished_at     INTEGER
);

CREATE UNIQUE INDEX games_single_active ON games(status) WHERE status = 'active';
CREATE INDEX games_finished ON games(status, finished_at DESC);

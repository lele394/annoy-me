-- Mini-game switch votes (2027-01-01)
--
-- While a game is active, starting another one requires the other person's agreement: one row is
-- an offer by `proposer` to stop the active game `game_id` and start a new `target_game_type`.
-- At most one vote may be pending at a time (partial unique index), so a new offer replaces any
-- open one. Accepted votes mark the old game abandoned and create the new active game in the same
-- transaction; declined/cancelled votes leave the active game untouched.

CREATE TABLE game_votes (
  id                 TEXT PRIMARY KEY,
  game_id            TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  proposer           TEXT NOT NULL CHECK (proposer IN ('owner', 'partner')),
  target_game_type   TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
  created_at         INTEGER NOT NULL,
  resolved_at        INTEGER,
  resolved_by        TEXT CHECK (resolved_by IS NULL OR resolved_by IN ('owner', 'partner'))
);

CREATE UNIQUE INDEX game_votes_single_pending ON game_votes(status) WHERE status = 'pending';
CREATE INDEX game_votes_game ON game_votes(game_id, status);

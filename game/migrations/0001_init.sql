-- Room snapshots and finished-match history.
--
-- `rooms.state` is the whole room object as JSON: the room is designed to be serialisable
-- (decisions D1/D12), so restoring a room from a snapshot is a parse and nothing else.

CREATE TABLE IF NOT EXISTS rooms (
  code       TEXT PRIMARY KEY,
  game_id    TEXT NOT NULL,
  state      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS matches (
  id            TEXT PRIMARY KEY,
  room_code     TEXT NOT NULL,
  game_id       TEXT NOT NULL,
  game_index    INTEGER NOT NULL,
  started_at    INTEGER NOT NULL,
  finished_at   INTEGER NOT NULL,
  winner_id     TEXT,
  finish_reason TEXT NOT NULL,
  secret        TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

-- One row per player per match: this is what "who did I play with, how did I do" is made of.
-- `user_id` stays NULL until accounts are linked (M1-5); `device_id` lets a guest be recognised
-- across rooms before then.
CREATE TABLE IF NOT EXISTS match_players (
  match_id  TEXT NOT NULL REFERENCES matches (id) ON DELETE CASCADE,
  player_id TEXT NOT NULL,
  name      TEXT NOT NULL,
  user_id   TEXT,
  device_id TEXT,
  attempts  INTEGER NOT NULL,
  solved_at INTEGER,
  position  INTEGER NOT NULL,
  PRIMARY KEY (match_id, player_id)
);

CREATE INDEX IF NOT EXISTS matches_by_game ON matches (game_id, finished_at DESC);
CREATE INDEX IF NOT EXISTS matches_by_room ON matches (room_code, finished_at DESC);
CREATE INDEX IF NOT EXISTS match_players_by_user ON match_players (user_id);
CREATE INDEX IF NOT EXISTS match_players_by_device ON match_players (device_id);

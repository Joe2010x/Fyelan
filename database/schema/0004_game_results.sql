-- Per-user game results — what a profile aggregates.
--
-- One row per finished game for a signed-in player. Early access reports these from the browser
-- (same-origin POST to /api/profile/results); the columns already match the shape a server-verified
-- source (M1-5) can fill later, so the profile page and the aggregation do not change then.
--
-- `client_id` de-duplicates a retried POST; SQLite treats NULLs as distinct, so older rows without
-- one still insert cleanly.
CREATE TABLE IF NOT EXISTS game_results (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  game_id    TEXT NOT NULL,
  result     TEXT NOT NULL,       -- 'win' | 'loss' | 'draw'
  score      INTEGER,             -- best-score games (dino), optional
  detail     TEXT,                -- short human label: opponent / difficulty / finish reason
  client_id  TEXT,                -- idempotency key from the reporting client
  played_at  INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS game_results_by_user ON game_results (user_id, played_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS game_results_dedupe ON game_results (user_id, client_id);

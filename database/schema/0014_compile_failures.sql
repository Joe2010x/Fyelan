-- Failed compiles (D57/D61 follow-up).
--
-- A failed compile stores no `builds` row, so "why did this design not build?" had no durable
-- answer: the model's attempts and the sandbox errors lived only in the 422 response. One row per
-- failed compile keeps the code (`model_output_truncated`, `replay_failed`, …), the errors, the
-- spec and the bounded attempt trace. `scripts/inspect-builds.js --latest-failure` reads it.
CREATE TABLE IF NOT EXISTS compile_failures (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  design_id  TEXT,
  created_at INTEGER NOT NULL,
  code       TEXT,
  spec       TEXT NOT NULL,
  errors     TEXT,
  trace      TEXT
);

CREATE INDEX IF NOT EXISTS idx_compile_failures_design
  ON compile_failures (design_id, created_at DESC);

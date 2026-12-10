-- Builds (D47): a confirmed design → a portable, tested build artifact.
--
-- A build is content-addressed (`id` = sha256 of the spec + the emitted engine source + the generator
-- version), so retrying the same build is idempotent and any change is a new build. The emitted
-- `engine_source` is the standalone ESM file (not the in-process closure); the test report is the
-- acceptance evidence (contract + golden replay), stored with the build so a later fork/upgrade can be
-- compared. Publishing a build as a public artifact is a separate table (0008).
CREATE TABLE IF NOT EXISTS builds (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL,
  spec              TEXT NOT NULL,
  spec_hash         TEXT NOT NULL,
  manifest          TEXT NOT NULL,
  ui                TEXT NOT NULL,
  engine_source     TEXT NOT NULL,
  test_report       TEXT NOT NULL,   -- JSON: { ok, contract, replay, review, generatorVersion }
  generator_version TEXT NOT NULL,
  status            TEXT NOT NULL,   -- tested | failed
  created_at        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS builds_by_user ON builds (user_id, created_at DESC);

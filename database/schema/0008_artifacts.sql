-- Published artifacts (D48): the immutable "定型" of a tested build.
--
-- A build is private to its author. Publishing freezes it into an artifact another client may read,
-- fork and upgrade; the artifact points at the build (which keeps the spec, engine source and test
-- report) and carries the provenance (generator version + report). The id is derived from
-- (build, publisher), so publishing is idempotent; a new artifact is a new build, never an edit.
--
-- A fork copies the artifact's spec into the caller's draft and records `parent_artifact_id`, so the
-- lineage ("what was this upgraded from") is queryable without mutating anything published.
CREATE TABLE IF NOT EXISTS artifacts (
  id                 TEXT PRIMARY KEY,
  build_id           TEXT NOT NULL,
  user_id            TEXT NOT NULL,
  title              TEXT,
  spec_hash          TEXT NOT NULL,
  parent_artifact_id TEXT,
  provenance         TEXT NOT NULL,   -- JSON: { generatorVersion, report, publishedAt, publishedBy }
  created_at         INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS artifacts_by_user ON artifacts (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS artifacts_by_parent ON artifacts (parent_artifact_id);

ALTER TABLE designs ADD COLUMN parent_artifact_id TEXT;

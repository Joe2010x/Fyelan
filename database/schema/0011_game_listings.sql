-- Game listings (Unit A): the mutable face of an immutable build.
--
-- A build is content-addressed and an artifact is an immutable snapshot (D47/D48). Visibility is
-- mutable state, so it cannot live on either: a listing points at the build that plays and, when it
-- is public, at the tested artifact that froze it. The listing is what the owner can rename, keep
-- private or unpublish without touching the build or the artifact.
--
-- `slug` is the public URL (`/g/<slug>`) and is stable across a rename. `visibility` is 'private'
-- until the owner publishes; a public row always has `artifact_id` (the publish gate refuses a build
-- that is not `tested`). The author name is read from `"user"` when a page renders — never copied
-- here — so a rename propagates and there is no second place to drift.
CREATE TABLE IF NOT EXISTS game_listings (
  id           TEXT PRIMARY KEY,
  slug         TEXT NOT NULL UNIQUE,
  user_id      TEXT NOT NULL,
  build_id     TEXT NOT NULL,
  artifact_id  TEXT,
  title        TEXT NOT NULL,
  summary      TEXT,
  icon         TEXT,
  visibility   TEXT NOT NULL DEFAULT 'private', -- 'private' | 'public'
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  published_at INTEGER
);

CREATE INDEX IF NOT EXISTS game_listings_by_user ON game_listings (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS game_listings_public ON game_listings (visibility, published_at DESC);

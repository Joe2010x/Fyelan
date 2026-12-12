-- The Studio's project list (D54): one user may own many game projects.
--
-- Until now a design was "the one draft": the table carried a UNIQUE index on user_id, PUT was an
-- upsert against it, and the page could only ever hold one game. The workbench needs a left-hand
-- list of projects, each with its own conversation, checklist, generated build and code notes, so
-- the one-per-user constraint goes away and a row becomes a project.
--
-- `title` is the project name shown in the sidebar (null means "use the spec's name"); `mechanic`
-- is derived from the spec when a draft is saved, so the list can pick an icon without loading the
-- whole spec. Both are denormalised on purpose: the spec stays the source of truth.
DROP INDEX IF EXISTS designs_one_per_user;

ALTER TABLE designs ADD COLUMN title TEXT;
ALTER TABLE designs ADD COLUMN mechanic TEXT;

CREATE INDEX IF NOT EXISTS designs_by_user ON designs (user_id, updated_at DESC);

-- A build belongs to the project that produced it. A project reopened later restores its latest
-- build into the preview pane; without this link the generated game was only reachable in the tab
-- that compiled it. Content-addressed builds stay content-addressed (the id includes the project
-- when one is supplied), and a build that is referenced by a published artifact is never deleted
-- with its project.
ALTER TABLE builds ADD COLUMN design_id TEXT;

CREATE INDEX IF NOT EXISTS builds_by_design ON builds (design_id, created_at DESC);

-- Backfill the existing drafts so the first project is recognisable in the sidebar without a save:
-- the title and the mechanic are already inside the spec (D1 supports JSON1 functions).
UPDATE designs
   SET title = NULLIF(json_extract(spec, '$.meta.name'), '')
 WHERE title IS NULL AND json_valid(spec);

UPDATE designs
   SET mechanic = NULLIF(json_extract(spec, '$.rules.mechanicKind'), '')
 WHERE mechanic IS NULL AND json_valid(spec);

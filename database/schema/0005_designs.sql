-- The design draft — one per user.
--
-- PromptPlay's design session used to live only in the browser tab: a refresh threw the design
-- away, and the "draft saved" line had nothing behind it (D38). A draft is account data, so it
-- belongs in D1 next to the profile, not in the Worker's memory.
--
-- `spec` and `ledger` are stored as JSON text: the spec is the design contract
-- (promptplay/schema.js), and the ledger is who decided what (promptplay/ledger.js) — the second is
-- what makes "green but not confirmed" survive a reload.
--
-- One row per user (a single working design), so the user_id index is unique and PUT is an upsert.
CREATE TABLE IF NOT EXISTS designs (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  spec       TEXT NOT NULL,
  ledger     TEXT NOT NULL,          -- JSON: { fields: { <field>: { state, source } } }
  phase      TEXT NOT NULL,          -- the conversation state machine's phase at save time
  language   TEXT,                   -- the language the conversation was answered in
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS designs_one_per_user ON designs (user_id);

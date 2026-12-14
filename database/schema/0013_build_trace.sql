-- The build trace (D57, D58): what the compiler was asked, what it answered and what it thought.
--
-- Until now a build stored its code and a small report — not the prompt that produced the code, not
-- the model's reasoning, not the raw answers of failed attempts — so "why is this game bad?" could
-- only be guessed. These columns keep the trace with the build: the successful attempt's system and
-- user prompt (bounded by the endpoint) and a JSON trace with per-attempt thinking/raw/errors plus
-- the restatement, plan and review. A build written before this migration has NULL here; every
-- reader tolerates that.
ALTER TABLE builds ADD COLUMN prompt_system TEXT;
ALTER TABLE builds ADD COLUMN prompt_user TEXT;
ALTER TABLE builds ADD COLUMN trace TEXT;

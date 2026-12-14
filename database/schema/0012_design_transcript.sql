-- The design conversation, kept with the project (D55).
--
-- Until now the chat history lived only in the browser tab: a refresh lost it, and the generation
-- step never saw it. The implementation agent needs the conversation as *context* (what the user
-- actually meant, not only what was classified into fields), and the design agent needs it back
-- after a reopen. One bounded JSON array of { role, text } entries per project; the page caps it
-- (src/design-draft.js cleanTranscript) so a row stays small.
ALTER TABLE designs ADD COLUMN transcript TEXT;

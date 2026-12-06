-- Account profile fields.
--
-- Better Auth reads these through `user.additionalFields` (see src/auth.js). The columns must
-- exist before the Worker serves a session, so apply this migration to local, preview and
-- production D1 before deploying the branch (engineering-notes P6).
ALTER TABLE "user" ADD COLUMN avatar TEXT;
ALTER TABLE "user" ADD COLUMN bio TEXT;

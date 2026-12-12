-- The admin foundation (M0): fields the better-auth `admin` plugin expects, plus the small
-- operational event log the admin overview counts.
--
-- better-auth 1.7.29's admin plugin reads and writes exactly these columns: `role`, `banned`,
-- `banReason`, `banExpires` on `user`, and `impersonatedBy` on `session`. Adding them now means the
-- plugin can be enabled in Unit B without a second, riskier migration at that point.
--
-- `site_events` is deliberately not a request log: one bounded row per sign-up, sign-in, API error,
-- admin action or publish. It carries no IP address and no email — a user id is enough to answer
-- "how many people signed in" and "was there an error" without keeping personal data.
CREATE TABLE IF NOT EXISTS site_events (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,      -- 'signup' | 'login' | 'error' | 'admin_action' | 'publish'
  route      TEXT,               -- bounded route name: '/api/designs/*', 'runtime/healthz', ...
  status     INTEGER,            -- HTTP status when the event is a response
  code       TEXT,               -- the endpoint's error code, or a short action name
  user_id    TEXT,               -- who did it, when known (never an email)
  detail     TEXT,               -- bounded JSON (<= 500 chars), never a stack trace
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS site_events_by_kind ON site_events (kind, created_at DESC);
CREATE INDEX IF NOT EXISTS site_events_by_user ON site_events (user_id, created_at DESC);

ALTER TABLE "user" ADD COLUMN role TEXT NOT NULL DEFAULT 'user';
ALTER TABLE "user" ADD COLUMN banned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "user" ADD COLUMN banReason TEXT;
ALTER TABLE "user" ADD COLUMN banExpires INTEGER;

ALTER TABLE session ADD COLUMN impersonatedBy TEXT;

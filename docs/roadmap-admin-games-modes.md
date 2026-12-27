# Roadmap — game publishing, the admin page, and play modes

**Status:** M0, Unit A and Unit B built and deployed; Unit C is not started. Its runtime prerequisites
**M1-4** (room abuse guards) and **M1-5** (identity) are built and **deployed since 2026-12-27**
(the Image workflow now deploys `main` by itself); M1-5's identity needed the `SESSION_VERIFY_URL`
fix recorded in `docs/engineering-notes.md` P39, deployed the same day. **Scope:** the three product
units that follow the Game Studio (D54): A) a game's lifecycle (draft → build → private/public →
profile → public list), B) the admin page, C) play modes (vs computer, 1v1 live, 1vN live).

Operational counterparts: `docs/promptplay-platform.md` (what we build and why; §4–§9 are the
contracts) and `docs/engineering-notes.md` (decisions D1–D66, pitfalls, acceptance checklists).
This file is the **sequence**: what to build next, in which order, and how each unit is accepted.

Baseline when this plan was written: `npm test` → **512 passing**, `main` clean, the runtime live at
`play.fyelan.com`, D1 migrations `0001`–`0009` applied.

## 1. Decision — the order

| # | Unit | Depends on | Why in this position | Size |
| --- | --- | --- | --- | --- |
| **M0** | telemetry + admin foundation (a slice of B) | — | login and error history cannot be recovered afterwards; the columns the installed `better-auth` admin plugin needs are one migration | ½–1 day |
| **A** | game lifecycle: keep private / publish public / profile / public page | M0's event hooks (optional) | turns the existing Studio + build + artifact + sandbox work into the product's core loop; highest value per day | 3½–5 days |
| **B** | the admin page: overview, users, moderation | A (for meaningful game numbers and a takedown target), M0 (columns + events) | operator value; also the moderation path public games need | 1½–2 days |
| **C** | play modes: vs computer, 1v1 live, 1vN live | runtime **M1-4** (abuse guards) and **M1-5** (identity), then A (public games are what people want to play together) | largest and riskiest; matchmaking multiplies room creation | 6–10 days |

Why not B first: an admin page with no games to show and no login history is a shell. The one part
that must not wait is the event log — hence M0.

Why not C first: `POST /rooms` is still unlimited and unauthenticated (engineering-notes §7, M1-4),
and `match_players.user_id` is still always `NULL` (M1-5). Shipping modes before those two makes
"1v1 against a person" unattributable and opens a cheaper denial-of-service than today.

## 2. Constraints this work must respect

These are already true in the repo; a step that breaks one is a design bug, not a setup problem.

- **No bundler, no framework.** Pages are static HTML plus plain `<script>` files under `scripts/`;
  modules that tests load are UMD (`module.exports` + `root.Fyelan*`).
- **`src/` is ESM, everything a test requires is CommonJS** (P3). `src/` never imports `game/`.
- **Tests are flat in `tests/*.test.js`** (P4). Endpoint tests use a tiny in-memory D1
  (`tests/design-projects.test.js` is the template), page tests use the fake DOM helper pattern from
  `tests/promptplay-design-page.test.js`. `npm test` must be green in every commit.
- **Every user-visible string is an i18n key** in all four languages (en / sv / no / zh-CN);
  `tests/i18n.test.js` fails on a missing key.
- **New Worker routes must be listed in `run_worker_first`** (`wrangler.jsonc`) and rewritten by
  `src/index.js`, the way `/r/*` is (P2).
- **Private directories stay private** via `.assetsignore` (P1). `/games/` is already excluded — it
  holds the room game packages — so a public game page must **not** live at `/games/<slug>`.
- **No email delivery is configured.** Password reset is an admin-generated temporary password, not
  a link (the account page already says so).
- **No Durable Objects, KV, R2 or Queues for hot state** (D1/D2). Counters come from D1; a cron
  trigger is allowed (it is a timer, not storage).
- **The local loop is Node only** (P8): no local Docker, no package manager.
- **Migrations live in `database/schema/NNNN_name.sql`** (P5), applied with
  `npm run db:migrate:local|preview|remote`.

## 3. M0 — telemetry and the admin foundation (½–1 day)

Goal: from this commit on, the site records who signed in, who signed up, and which API calls failed,
so the admin page in Unit B has history. Also apply the columns `better-auth`'s `admin` plugin needs
(the package is installed at 1.7.29 and already exports `listUsers`, `setRole`, `banUser`, `unbanUser`,
`removeUser`, `setUserPassword`, `revokeUserSessions`).

### 3.1 Migration `database/schema/0010_admin_foundation.sql`

```sql
-- The admin plugin's fields (better-auth 1.7.29 expects exactly these names).
ALTER TABLE "user" ADD COLUMN role TEXT NOT NULL DEFAULT 'user';
ALTER TABLE "user" ADD COLUMN banned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "user" ADD COLUMN banReason TEXT;
ALTER TABLE "user" ADD COLUMN banExpires INTEGER;
ALTER TABLE session ADD COLUMN impersonatedBy TEXT;

-- Operational events: what the admin overview counts. One bounded row per event, never a full log.
CREATE TABLE IF NOT EXISTS site_events (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,      -- 'signup' | 'login' | 'error' | 'admin_action' | 'publish'
  route      TEXT,               -- '/api/designs', '/api/games', 'runtime/healthz', ...
  status     INTEGER,            -- HTTP status when the event is a response
  code       TEXT,               -- the endpoint's error code, or a short action name
  user_id    TEXT,               -- who did it, when known
  detail     TEXT,               -- bounded JSON (≤ 500 chars), never a stack trace
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS site_events_by_kind ON site_events (kind, created_at DESC);
CREATE INDEX IF NOT EXISTS site_events_by_user ON site_events (user_id, created_at DESC);
```

**Privacy:** store no raw IP and no email in `site_events`; a user id is enough. Mention operational
logging in `privacy/index.html` in the same commit. Retention: 90 days, pruned daily (§3.5).

### 3.2 `src/events.js`

One helper, best-effort by construction — recording an event must never change a response:

```js
recordEvent(env, ctx, { kind, route, status, code, userId, detail })
```

- returns a promise the caller hands to `ctx.waitUntil` when a `ctx` exists, and drops on the floor
  otherwise;
- swallows every storage error (a deployment without D1 must keep working);
- truncates `route` to 80, `code` to 40, `detail` to 500 characters.

### 3.3 Where events come from

| Event | Hook |
| --- | --- |
| `signup` | `databaseHooks.user.create.after` in `src/auth.js` (id only) |
| `login` | `databaseHooks.session.create.after` — the only accurate "someone signed in" signal; the `session` table alone cannot tell a refresh from a login |
| `error` | one wrapper in `src/index.js`: any handler that throws, or any `/api/*` response with status ≥ 500, records `{ route, status, code }` and is rethrown/returned unchanged |
| `admin_action` | Unit B writes one row per ban / unban / reset / delete |
| `publish` | Unit A writes one row when a listing changes visibility |

The runtime is a separate box: the admin overview probes `GET <PLAY_URL>/healthz` (already returns
`{ ok, rooms, connections, uptimeMs }`) and records a `kind: "error"` event with
`route: "runtime/healthz"` when the probe fails. No new runtime endpoint is required for M0.

### 3.4 Pruning

Add a daily cron to `wrangler.jsonc` and a `scheduled()` export in `src/index.js`:
`DELETE FROM site_events WHERE created_at < now - 90d`. A cron is a timer, not hot state, so it does
not conflict with D1. If a cron is unwanted, the fallback is a probabilistic prune (1 write in 500)
inside `recordEvent` — never a full scan on the request path.

### 3.5 Acceptance (M0)

**Built:** migration `0010`, `src/events.js`, the `src/auth.js` hooks, the `src/index.js` wrapper and
the daily cron, the privacy section, and `tests/events.test.js` — `npm test` 522 green,
`npm run db:migrate:local` applied `0010`.

- [x] migration applies to local D1 (`0010` ✅); the remote apply is the deploy step
      (`npm run db:migrate:remote`), recorded in the commit that deploys it;
- [x] signing in writes one `login` row; signing up writes one `signup` row — verified locally with
      `wrangler dev` (sign-up → `signup` + `login`; sign-in → `login`) and a local D1 query;
- [x] a deliberately broken `/api/*` call writes exactly one `error` row and the client still sees the
      original response (`tests/events.test.js`, the thrown-handler and 5xx cases);
- [x] with `DB` unset every endpoint behaves exactly as before (503), and no event breaks a response;
- [x] `privacy/index.html` states that operational events (no IP, no email) are kept for 90 days;
- [x] `npm test` green (522).

## 4. Unit A — game lifecycle: keep private or publish public (3½–5 days)

### 4.0 Built — server and pages

**Ready (tests green, 546):** `database/schema/0011_game_listings.sql` (applied locally and remotely),
`src/game-listings.js` (`POST` / list / `mine` / one / `source` / `PATCH` / `DELETE`), the
`/api/games*` route, `scripts/game-frame.js` (the one sandbox document, now shared with the Studio),
`scripts/game-icons.js`, `scripts/game-page.js` + `g/index.html` (`/g/` and `/g/<slug>`), the Studio's
publish panel, the profile's "Your games" block, and the `/play` community section. Tests:
`tests/game-listings.test.js` (13), `tests/game-page.test.js` (7), `tests/game-frame.test.js` (4), and
the Studio page test now drives the publish panel.

Verified locally with `wrangler dev` on a real session and the local D1: sign in → publish a tested
build public → a guest reads the list, `/g/<slug>` serves the page and `/api/games/<slug>/source`
returns the engine → `PATCH` private → the guest gets `404` and the list is empty → `/play` and
`/account` serve the new sections. The manual click-through in a real browser and the optional public
author page (§4.4's `/u/<id>`) remain the follow-ups.

### 4.1 The model: a listing, not a mutable artifact

A build is content-addressed and an artifact is **immutable** (D47/D48). Visibility is mutable
state, so it does not belong on either. Add one small table that points at the content:

```sql
-- 0011_game_listings.sql — the mutable face of an immutable build.
CREATE TABLE IF NOT EXISTS game_listings (
  id           TEXT PRIMARY KEY,
  slug         TEXT NOT NULL UNIQUE,          -- /g/<slug>
  user_id      TEXT NOT NULL,
  build_id     TEXT NOT NULL,                 -- the playable content
  artifact_id  TEXT,                          -- set when it is published (tested + frozen)
  title        TEXT NOT NULL,
  summary      TEXT,
  icon         TEXT,                          -- a mechanic key; the UI maps it to a glyph
  visibility   TEXT NOT NULL DEFAULT 'private', -- 'private' | 'public'
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  published_at INTEGER
);

CREATE INDEX IF NOT EXISTS game_listings_by_user ON game_listings (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS game_listings_public ON game_listings (visibility, published_at DESC);
```

Rules:

- `visibility = 'public'` **requires** `artifact_id` — publishing goes through the existing
  `POST /api/artifacts` gate (`status = 'tested'`), so a public game always carries its test report.
- `visibility = 'private'` needs only the build; the source is served to its owner through
  `/api/builds/<id>` as today.
- A **draft** is a Studio project with no listing (or a listing never built). Three states, one
  vocabulary: `draft` (no listing) → `private` → `public`.
- The author name is **read at render time** (`JOIN "user"`), never snapshotted, so a rename
  propagates and no second place can drift.
- Title/summary are prefilled from the spec (`meta.name`, `meta.summary`); the icon is
  `rules.mechanicKind` mapped to an emoji/SVG by a pure helper (`scripts/game-icons.js`) — no image
  generation and no storage.

### 4.2 API — `src/game-listings.js`, routed from `src/index.js`

| Route | Auth | Behaviour |
| --- | --- | --- |
| `POST /api/games` | owner | `{ buildId, title?, summary?, visibility }` → verify the build is the caller's and `tested`; create/reuse the artifact when `public`; insert the listing (slug from the title, `-2`, `-3`… on collision, bounded) |
| `GET /api/games` | public | public listings only, newest first, bounded page (`?cursor=`), with author name, icon, summary, slug |
| `GET /api/games/mine` | owner | every listing the caller owns, including private, plus each one's `latestBuildId` |
| `GET /api/games/<slug>` | public | the listing; a private listing is a 404 unless the caller owns it |
| `GET /api/games/<slug>/source` | public | engine source + manifest + ui + report, only when public (or the owner) |
| `PATCH /api/games/<slug>` | owner | title / summary / visibility; `private → public` re-runs the artifact gate |
| `DELETE /api/games/<slug>` | owner | unpublish: delete the listing, keep the build and any artifact (the public URL stops working) |

Every refusal follows the repo's existing shape: `401 unauthenticated`, `404 not_found` for another
user's row (no existence leak), `422 invalid` for an untested build or a blank title, `503 no_database`.
Guest-readable routes must work with `DB` present but no session.

### 4.3 Studio (the owner's publish control)

`publishBuild()` in `scripts/promptplay-design.js` already posts `/api/artifacts`. Extend that block:

1. the build stays the same; after a successful build, *Publish* opens a small inline panel with
   title, summary, icon preview and a Public/Private choice;
2. one `POST /api/games` call does artifact + listing server-side (no two-step race);
3. a published project shows its state on the canvas head (`Private` / `Public` badge), a
   `/g/<slug>` link and a *Copy link* button;
4. changing visibility is a `PATCH` from the same panel — no rebuild.

### 4.4 Profile — `/account` "Your games"

Add a block above the record sections:

- every Studio project with its state badge (`Draft`, `Private`, `Public`), icon, title, updated date;
- actions per row: *Open in Studio*, *Play* (private → the Studio preview; public → `/g/<slug>`),
  *Make public* / *Keep private*, *Copy link*, *Unpublish*;
- private rows say "Only you can see this", public rows show the public link;
- a guest still sees the sign-in gate, never another user's games.

### 4.5 Public pages

- **`/g/<slug>`** — one public page per game: icon, title, "by <author>", summary, the game in the
  sandboxed frame, a "Made with PromptPlay" tag and a *Report* mail link. A private slug is a 404 page.
- **`/g/`** — the public index (all public games, newest first) so the list has a stable URL.
- **`/play`** — a "Made with PromptPlay" section (first 6 public games + *See all →* `/g/`), rendered
  from `GET /api/games`; the built-in catalogue above it is unchanged.
- **Routing:** copy the `/r/*` pattern — `run_worker_first: ["/api/*", "/r/*", "/g/*"]` and a rewrite
  to `/g/` in `src/index.js`. The page files live in `g/`; the private `games/` directory is not
  touched (hence `/g/`, not `/games/`).
- **Sandbox reuse:** extract `FRAME_DOCUMENT` and the postMessage glue from
  `scripts/promptplay-design.js` into `scripts/game-frame.js` (UMD, testable), and use it from both
  the Studio and the public page. One sandbox implementation, one CSP.

### 4.6 Guards

- cap public listings per user (start at 20) and rate-limit `POST /api/games` (the M1-4 window idea);
- run title and summary through the deterministic `promptplay/safety.js` gate (a blocked value is a
  soft `422`, never stored);
- render every author/title/summary with `textContent` (never `innerHTML`);
- a banned author's public listings are hidden by the admin action in Unit B (join on `user.banned`);
- the public source endpoint must never return a private listing's source, and must not return the
  spec at all (the spec is author-only; the manifest + ui + engine source are the playable contract).

### 4.7 Tests

- `tests/game-listings.test.js` — fake D1: guest 401 on owner routes; untested build 422; public list
  excludes private; owner sees private; another user's slug 404; slug collision suffix; PATCH/DELETE
  ownership; `DELETE` keeps the artifact; 503 without D1.
- `tests/game-page.test.js` — the public page's pure helpers (slug, state → badge, author line,
  source → frame message) without a DOM, plus the fake-DOM render for the `/account` games block.
- `tests/game-icons.test.js` (or fold into the page test) — mechanic → icon fallback.
- `tests/i18n.test.js` stays green: every new key exists in all four languages.

### 4.8 Acceptance (Unit A)

- [x] sign in → Studio → build → **Publish public** → `/g/<slug>` serves the page and the source API
      returns the engine with the author's name and summary (local `wrangler dev`; a browser
      click-through is the remaining manual step);
- [x] **Keep private** → the game disappears from `/g/` and `/play`, `/g/<slug>` is a `404` for a
      guest, and the owner still sees it in `/account` with a `Private` badge;
- [x] a guest cannot read a private listing or its source (404), and cannot patch/delete anything (401);
- [x] a draft (never built) appears as `Draft` in the profile and has no public URL;
- [x] unpublishing leaves the build and the artifact intact, and the old URL 404s;
- [x] `npm test` green (546), including the new files and the i18n guard.

## 5. Unit B — the admin page (1½–2 days)

### 5.0 Built — API and page

**Ready (tests green, 560):** `src/admin.js` (overview, users with counts, ban/unban, one-time
temporary password, delete, the event log), the `/api/admin/*` route, the `better-auth` `admin`
plugin and the `ADMIN_EMAILS` promotion in `src/auth.js`, `admin/index.html` + `scripts/admin.js`
(overview cards, runtime chip, users with moderation actions, recent errors and admin actions), the
`admin.*` strings in four languages, `tests/admin.test.js` (9) and `tests/admin-page.test.js` (5).

Verified against a real local session and D1 with `wrangler dev`: an admin promoted in D1 reads the
overview; a fresh user is banned (the list shows `banned: true` and the audit event records it),
unbanned, given a one-time 32-character password and then deleted (the user list is empty); a guest
gets `401` on `/api/admin/overview`, and `/admin/` serves the page. The runtime chip reported `down`
locally because `npm run game` was not running — the expected result.

**Deployment:** set `ADMIN_EMAILS` as a Worker secret (`npx wrangler secret put ADMIN_EMAILS`), then
sign in once; the first request promotes that email to `role = 'admin'`.

### 5.1 Access and bootstrap

- enable the plugin in `src/auth.js`: `admin({ defaultRole: "user", adminRoles: ["admin"] })`. The
  package is installed (1.7.29) and already provides `listUsers`, `setRole`, `banUser`, `unbanUser`,
  `removeUser`, `setUserPassword`, `revokeUserSessions`.
- bootstrap an admin without a manual SQL step: `ADMIN_EMAILS` (comma list, a Worker secret in
  production, `.dev.vars` locally) is checked in `databaseHooks.session.create.after`; a matching
  email is promoted to `role = "admin"` once. Document that the first sign-in after deployment is
  what grants it.
- `src/admin.js` exposes only `/api/admin/*`, and every route starts with
  `requireAdmin(env, request)` → `403 forbidden` for a signed-in non-admin, `401` for a guest.
  The plugin's own `/api/auth/admin/*` endpoints stay reachable and role-gated, but the page never
  uses them: our handler is the one that also writes the audit row.

### 5.2 API

| Route | Returns / does |
| --- | --- |
| `GET /api/admin/overview` | users total / new 24h / 7d / 30d; active sessions (`expiresAt > now`) and distinct users; logins 24h / 7d from `site_events`; designs, builds, artifacts, listings (private / public); errors 24h + the last 20; runtime probe (`/healthz`, 3 s timeout, 30 s in-isolate cache) |
| `GET /api/admin/users?q=&cursor=` | 25 users per page: id, name, email, role, banned, joined, last session, games owned, public games. `q` matches name or email, bounded |
| `POST /api/admin/users/<id>/ban` | `{ reason?, days? }` → `banUser` + `revokeUserSessions`; the user is refused at the next sign-in and their sessions are gone |
| `POST /api/admin/users/<id>/unban` | clears `banned`, `banReason`, `banExpires` |
| `POST /api/admin/users/<id>/reset-password` | `setUserPassword` with a generated 16-character password, returned **once** in the response, plus `revokeUserSessions`; the password is never logged or stored in `detail` |
| `DELETE /api/admin/users/<id>` | `removeUser` + explicit cleanup of the rows it does not cascade (see §5.4) |
| `GET /api/admin/events?kind=&limit=` | 100 events max, newest first |

Every action writes one `admin_action` event (`user_id` = actor, `detail` = target + action name,
never a secret). The overview reads only aggregates, so the page never loads a user list to compute
a count.

### 5.3 The page — `admin/index.html` + `scripts/admin.js`

- static page, same header/footer as the rest of the site, `<meta name="robots" content="noindex">`,
  not linked from the public nav; the entry appears on `/account` only when the session's own role is
  `admin` (the profile summary returns the caller's `role` — their own record, not a leak).
- **Overview:** cards for users / active sessions / logins 24h / games built / public games /
  errors 24h, a runtime health chip (`ok`, rooms, connections, uptime) with the probe age, a pure-SVG
  sign-up sparkline (30 days, no chart dependency), and the 20 most recent errors.
- **Users:** search box, table with joined / last session / games / status, and per-row actions
  (ban with reason, unban, reset password, delete). The temporary password is shown in a one-time
  panel with a copy button and a "shown once" warning.
- **Events:** tabs for `error` / `login` / `admin_action`, each a bounded table.
- all strings are i18n keys in the four languages; all user content is rendered with `textContent`.

### 5.4 Policies (write them down before coding)

- **Ban** = `banned` + revoked sessions. Unit A's public list joins `"user".banned`, so a banned
  author's games vanish from `/g/` without touching the listing rows; unban restores them.
- **Reset password** is a temporary password (no email is configured). The old password stops
  working, other sessions are revoked, and the temporary one is displayed exactly once.
- **Delete** = `removeUser` (cascades `session` and `account`; `designs` has `ON DELETE CASCADE`) plus
  an explicit `DELETE` for `builds`, `artifacts`, `game_listings` and `game_results` owned by that
  user. The UI asks for the typed email before enabling the button. Audit rows keep the target id
  only, so the log stays useful without keeping personal data.
- **Impersonation is deliberately not in v1.** The plugin supports it; it is a second security
  surface and nothing here needs it yet.

### 5.5 Tests

`tests/admin.test.js` (fake D1 + fake session): guest 401, non-admin 403 on every route; overview
counts from seeded rows; ban calls the plugin path and writes one audit row; unban clears the three
fields; reset-password returns a password once and revokes sessions; delete removes the owned rows
and leaves another user's untouched; events are bounded and newest-first; no D1 → 503.
`tests/admin-page.test.js` (fake DOM): the gate renders for a 403, the overview renders counts and
the runtime chip, an action failure is admitted, and the temporary password is not re-rendered after
the panel closes.

### 5.6 Acceptance (Unit B)

- [x] an ordinary signed-in user gets `403` on `/api/admin/*` (tests); a guest gets `401` (live), and
      the `/admin` page shows the gate;
- [x] an admin sees real counts (users, new sign-ups, active sessions, logins 24h, designs / builds /
      artifacts / listings, errors 24h) and the runtime probe;
- [x] banning a test user writes the flag and the audit event, and the better-auth session hook refuses
      the next sign-in; unban restores it (live: ban → `banned: true` → unban);
- [x] reset password returns a temporary password once and revokes the other sessions (live: a
      32-character password, not in the audit row);
- [x] deleting a test user removes the account and its rows, and the user list no longer shows it;
- [x] `npm test` green (560), including the two new test files and the i18n guard.

## 6. Unit C — play modes: vs computer, 1v1 live, 1vN (6–10 days)

### 6.1 Prerequisites — do not start before these

1. **M1-4 (abuse guards)** — **built and deployed** (2026-12-27; `game/guards.js`: `MAX_ROOMS` + a
   per-address window; the live image reports `maxRooms` on `/healthz`).
2. **M1-5 (identity)** — **built and deployed**: the runtime verifies a socket through
   `SESSION_VERIFY_URL` (`/api/session`) and the account id rides into `match_players.user_id`. The
   verify URL must be the `www.fyelan.com` host — the apex redirects and the cookie is lost
   (`docs/engineering-notes.md` P39); `docker/compose.yaml` now defaults to it.
3. **Unit A** — public listings are the games people will want to play together; modes apply to
   built-in games first, then to listed ones.

### 6.2 One vocabulary

`mode` becomes a shared word, not a per-feature flag:

| Value | Meaning |
| --- | --- |
| `solo` | one player, a score or a puzzle (dino, klotski) |
| `vs-ai` | one human against a server-side bot (new in 3a) |
| `1v1` | two humans, turn-based or race |
| `1vN` | one host against many challengers, or N racers (mastermind already is this) |
| `coop` | reserved; not in scope |

`manifest.modes: ["solo","vs-ai"]` declares what a game supports; the room snapshot already carries
`mode`; the `/play` card and the game page can show which modes exist without a second list.

### 6.3 3a — against the computer (1–2 days)

- **Contract (additive):** `engine.botMove(state, { playerId, rng, now })` optional, pure, injected
  — the same rule as every other engine function (D6).
- **Manifest:** `bots: { count, difficulty }` optional. The room adds bot seats at creation
  (`room.addBot`) and the scheduler applies the bot move after a human move or on `tick`.
- **Games:** Gomoku's room engine gains a `botMove` (the browser AI in
  `scripts/games/gomoku/gomoku.js` is the reference, but the room engine must stay pure — no DOM).
  Mastermind has no seat to hand to a bot: "vs computer" there means a **score target** (finish
  within N attempts) — decide that product rule before writing code.
- **Security:** only **built-in (tier 1)** engines may declare bots. A user-authored engine cannot,
  until the tier-3 sandbox exists; and a bot never receives an unmasked `view` — it plays on the
  server-side `state`, like any engine function.
- **Tests (L1–L3):** the bot moves only on its turn, deterministically for a given `rng`; a match
  against a bot always finishes; the secret never appears in a frame; `tick`-driven bots do not run
  before their turn.
- **UI:** a "Play vs computer" entry on the game card; guests allowed (no account required).

### 6.4 3b — 1v1 live with quick match (2–3 days)

- **Identity first (M1-5):** the runtime verifies the site session through `SESSION_VERIFY_URL`, so a
  signed-in player is a `user_id` in `match_players`; a guest still gets a `playerId` + token.
- **Matchmaking:** `POST /matchmaking { gameId }` → either `{ code, playerId, token }` (paired at
  once) or `{ waiting: true }`; a FIFO queue per game in the runtime's memory, a 30 s timeout that
  creates a room and hands the code back, and `DELETE /matchmaking` to leave. **Single instance
  only** — the runtime is one container with no shared store, so a second instance would split the
  queue; write that constraint down.
- **Reconnect:** the existing grace window keeps the seat; a paired player who never joins drops out
  after the grace period so the other player is not stuck.
- **Rate limits:** reuse the M1-4 window (per-IP creation and join) rather than inventing a second
  limiter.
- **Tests:** two clients pair; a timeout produces a room; leaving removes the entry; a paired player
  who disconnects frees the seat; a guest can play; the limiter still answers `429`.
- **UI:** *Quick match* on the games that declare `1v1`; a waiting state with a cancel button; the
  existing invite link stays as the fallback.

### 6.5 3c — 1vN live (3–5 days)

- **Decide the product rules before the code:** who wins, turn order for turn-based games, what a
  spectator sees, and what happens when the host leaves (host migration already exists for rooms).
- **Room roles:** `player` | `spectator`; `engine.view` already takes a viewer id, so a spectator view
  is a projection, not a second engine.
- **Scope one proof:** Mastermind is already a 1..8 race; the new work is a turn-based 1vN, so take
  Gomoku (one host, N challengers rotating) as the proof rather than generalising first.
- **Tests:** seat assignment, spectator projection never leaks the secret, a host leave hands over,
  the match still finishes on `maxAttempts` / `matchSeconds`.

### 6.6 Acceptance (Unit C)

- [x] M1-4 and M1-5 are deployed and green before 3a starts (2026-12-27; the browser round for
      M1-5's identity is still open — `docs/engineering-notes.md` §7);
- [ ] a guest can start a Gomoku match against a bot from the game page and finish it;
- [ ] two signed-in players pair from *Quick match*, finish, and both see the result on their profile;
- [ ] a queue entry left alone pairs or times out into a room, and never leaks a room with no player;
- [ ] the 1vN proof has a spectator view that never shows the secret;
- [ ] `npm test` green, with the new L3/L4 tests and the runtime smoke updated.

## 7. Index — migrations, routes, files

### Migrations

| File | Unit | Contents |
| --- | --- | --- |
| `database/schema/0010_admin_foundation.sql` | M0 | `user.role / banned / banReason / banExpires`, `session.impersonatedBy`, `site_events` |
| `database/schema/0011_game_listings.sql` | A | `game_listings` (+ two indexes) |
| `game/migrations/0002_*.sql` | C | only if match history needs a new column; `match_players.user_id` already exists |

### Routes

| Route | Handler | Unit |
| --- | --- | --- |
| `/api/games`, `/api/games/*` | `src/game-listings.js` | A |
| `/g/*` (rewrite to `/g/`, `run_worker_first`) | `src/index.js` + `g/index.html` | A |
| `/api/admin/*` | `src/admin.js` | B |
| `/admin` (static, `noindex`) | `admin/index.html` + `scripts/admin.js` | B |
| `POST /matchmaking`, `DELETE /matchmaking` | `game/server.js` (runtime, not the Worker) | C |

`/api/*` already goes through the Worker, so `/api/admin/*` needs no new `run_worker_first` entry;
`/g/*` does.

### New files (planned)

| File | Unit |
| --- | --- |
| `src/events.js` | M0 |
| `src/game-listings.js` | A |
| `src/admin.js` | B |
| `scripts/game-frame.js` (sandbox extracted from `scripts/promptplay-design.js`) | A |
| `scripts/game-icons.js`, `scripts/game-page.js` | A |
| `g/index.html` (serves `/g/` and `/g/<slug>`) | A |
| `scripts/admin.js`, `admin/index.html` | B |
| `tests/events.test.js`, `tests/game-listings.test.js`, `tests/game-page.test.js`, `tests/admin.test.js`, `tests/admin-page.test.js` | M0/A/B |

Edited (not new): `src/index.js`, `src/auth.js`, `src/profile.js`, `wrangler.jsonc`, `account/index.html`,
`account/studio/index.html`, `scripts/account.js`, `scripts/promptplay-design.js`, `scripts/play-hub.js`,
`play/index.html`, `scripts/i18n.js`, `privacy/index.html`, `README.md`.

## 8. Open decisions (answer before the step that needs it)

1. **A public author page** — `/u/<id>` is free today; a pretty `/u/<handle>` needs a unique handle
   column and a backfill. Default: defer; the game page already names the author.
2. **`/g/` index vs only a `/play` section** — default: both, the index is the stable "all games" URL.
3. **Delete a user: hard delete or anonymise?** Default: hard delete with a typed confirmation; revisit
   when there is a real privacy requirement.
4. **Mastermind "vs computer"** — attempt budget vs a real bot seat. Default: budget (the rules have no
   seat to hand over), decide before 3a.
5. **1vN turn order and win condition** — product decision, needed before 3c.
6. **`ADMIN_EMAILS`** — Worker secret (recommended) or `wrangler.jsonc` var. A secret keeps addresses
   out of the repository.

## 9. What not to do

- no Durable Objects, KV, R2 or Queues for room state, counters or the matchmaking queue (D1/D2);
- no bundler, no frontend framework, no chart library — a page is HTML plus a plain script;
- no email-dependent flow (there is no delivery configured) — a temporary password is the honest path;
- no local Docker or package manager on this machine (P8);
- never serve a private listing's source, spec or metadata to a guest (404, not 403);
- never mutate a build or an artifact for a visibility change — a listing is the mutable face;
- never put public game pages under `/games/` — that directory is excluded from the assets;
- no generated images for icons — a mechanic→glyph map is deterministic and free.

## 10. Commit discipline (unchanged from engineering-notes §0)

- one unit = one `feature/...` branch, merged `--no-ff` once CI is green;
- `npm test` green before every commit; update `docs/engineering-notes.md` §2 and
  `docs/promptplay-platform.md` §12 in the same commit;
- a new pitfall goes into engineering-notes §4 in the same commit;
- when a unit in this file lands, tick its acceptance list here and move the "next unit" pointer in
  engineering-notes §0.

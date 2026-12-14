# FYElan (`fyelan.com`)

FYElan is the brand behind **PromptPlay** (the AI party-game platform); **Aijo Studio** is the studio behind it. This site serves the landing page, the studio page (`/aijo`), the game room, the account, and the personal homepage (`/joe`).

## Structure

- `/` (`index.html`) — Landing page: the PromptPlay hero and the single PromptPlay platform card. The header carries the brand and a **Login** button; the footer links to `/aijo`.
- `/aijo` (`aijo/index.html`) — **Aijo Studio**: what the studio is, the three project ideas (PromptPlay, AnimaGift, an AI meeting-note app), and the founder. This is the old "About Us" page, now consolidated here.
- `/about` and `/create` — redirect to `/aijo` (kept so old links keep working).
- `/joe` (`joe/index.html`) — Personal homepage and printable resume for **Dongping Joe Sun**.
- `/privacy` (`privacy/index.html`) — Privacy Policy & legal notice.
- `/account` (`account/index.html`) — Sign-up/sign-in and profile controls backed by Better Auth once Cloudflare bindings are configured.
- `/account/studio` (`account/studio/index.html`) — the private **Game Studio**: a project list on the left, the design conversation in the middle, and Preview / Design / Code on the right. `/promptplay` redirects here.
- `/g/` and `/g/<slug>` (`g/index.html`) — the public game pages: a community index and one playable page per public listing, with the author's name. Rendered from `/api/games`; a private listing is a 404.
- `/admin` (`admin/index.html`) — the admin page (noindex, not linked from the public nav): site counts, the runtime's health, users with ban / unban / temporary password / delete, and the operational event log. The API is the boundary; a non-admin gets a 403.
- `/styles/main.css` & `/scripts/main.js` — Design system, theme toggle, clipboard helpers, interactive preview switcher, and language control.
- `/scripts/i18n.js` — Shared English, Swedish, Norwegian, and Simplified Chinese language selection and translation strings.
- `/tests/i18n.test.js` — Node.js built-in tests for language selection, locale matching, translation application, and page controls.
- `/docs` — internal engineering docs (not served publicly): `promptplay-platform.md` (design of the game platform), `engineering-notes.md` (decisions, pitfalls, per-step acceptance checklists) and `roadmap-admin-games-modes.md` (the next three units: game publishing, the admin page, play modes).

## Game runtime (PromptPlay)

The portable gameplay server lives in `game/` and is started with `npm run game` (honours `PORT`,
`HOST`, `PUBLIC_ORIGIN`). It speaks plain HTTP plus one WebSocket per room:

- `POST /rooms` → `{ code }`, `GET /rooms/<code>` → public snapshot, `GET /rooms/<code>/board` → the
  room's leaderboard (wins / played / win rate; `?minMatches=` hides one-off records),
  `GET /catalogue` → the UI description the room page renders from, `GET /healthz` → liveness;
- `WS /r/<code>` → `join` / `hello` / `guess` / `leave`, broadcast as `state` frames.

The site side is `r/index.html` + `scripts/room.js`; the Worker routes `/r/<code>` and
`/api/play/config` (see `run_worker_first` in `wrangler.jsonc`). Set `PLAY_URL` to point the page at
a runtime on another host. `npm run smoke:worker` boots `wrangler dev` and checks that routing;
`npm run play -- --demo` plays a scripted match in the terminal.

Design and decisions: `docs/promptplay-platform.md` (what and why) and `docs/engineering-notes.md`
(decisions D1–D17, pitfalls, per-step acceptance checklists, and — **start here when picking the
work back up** — §0 "Starting a new task" and §7 "Next action").

## Account API (setup in progress)

The account page calls Better Auth endpoints under `/api/auth/*`. The Worker expects a D1 binding named `DB`, plus `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL`. Copy `.dev.vars.example` to `.dev.vars` for local secrets; never commit `.dev.vars` or expose the secret in browser code. The `fyelan-auth` production D1 database and the isolated `fyelan-auth-preview` database have been created in Western Europe. Both use the Better Auth schema in `database/schema/`.

The production Worker is currently configured as static-assets-only. `wrangler.jsonc` adds a Worker entrypoint, routes `/api/*` through it, and preserves both custom domains plus the `workers.dev` URL. Cloudflare Worker Previews use an isolated D1 database. The account API becomes active when the Git-connected Worker deploys this config and has the `BETTER_AUTH_SECRET` secret set. Schema changes are tracked under `database/schema/` and can be applied to local, preview, or production D1 with `npm run db:migrate:local`, `npm run db:migrate:preview`, or `npm run db:migrate:remote`.

### Player profile

Signed-in players get a profile at `/account`: a **nickname** (Better Auth `name`), a **password** (change with `change-password`), an **avatar** chosen from the built-in locker (`scripts/avatars.js`, stored as the `avatar` field), and a short **signature** (`bio`). Both extra fields are Better Auth additional fields (see `src/auth.js`) backed by `database/schema/0003_user_profile.sql` — apply that migration before deploying, or session reads will fail.

Finished games report a result to `POST /api/profile/results` and the page aggregates them through `GET /api/profile/summary`. This is **early access: results are reported by the browser**, not server-verified yet (engineering-notes D21); the runtime's authoritative results (M1-5) will replace the writer without changing the reader or the page. Records live in `database/schema/0004_game_results.sql`; `client_id` de-duplicates retries, and a win rate only counts decided games (dino solo runs record as `run`, never as wins or losses). The pure parts are covered by `tests/avatars.test.js` and `tests/profile-client.test.js`.

### Game Studio

The profile links to the private Game Studio at `/account/studio`. It is a three-column workspace: the left column lists the user's **projects** (each game idea is its own project with its own conversation, checklist, generated build and code notes), the middle column is the design conversation, and the right column is the canvas — **Preview** (the sandboxed game), **Design** (the 16-field checklist and review) and **Code** (the read-only listing with line notes). A successful build switches the canvas to Preview; “Edit design” stops the game and returns to Design.

Projects live in `database/schema/0009_studio_projects.sql` (the old one-draft `UNIQUE(user_id)` index is dropped, `title`/`mechanic` and `builds.design_id` are added). The API is `GET/POST /api/designs` + `GET/PUT/DELETE /api/designs/<id>` (`src/design-projects.js`); `/api/design/session` remains as a one-release compatibility layer over the newest project, and `/api/builds?designId=<id>` restores a project's latest build into the preview. Coverage: `tests/design-projects.test.js`, `tests/design-session.test.js`, `tests/design-compile.test.js`, `tests/design-artifacts.test.js` and `tests/promptplay-design-page.test.js`.

The design carries a **brief** beside the 16-field checklist (engineering-notes D55, `promptplay/brief.js`): audience, experience, non-goals, a derived scale baseline (`config.look` — cells, surface, group borders), each classic game's conventions (a Sudoku's 3×3 boxes, a Klotski's 4×5 board), acceptance criteria, labelled assumptions/remarks and the user's own words. A size request (“a bit smaller”) becomes a number in `spec.brief.base`; the design turn keeps facts (`updates`), guesses (`assumptions`) and notes (`remarks`) in separate channels, and the confirm self-check makes the user keep or change them. The conversation is stored with the project (`database/schema/0012_design_transcript.sql`) and sent — bounded — to the compiler. Before writing code the implementation model must restate what it understood against every acceptance id; if it does not understand, the build answers `409 needs_clarification` and no build is stored — the questions return to the design conversation. Coverage: `tests/promptplay-brief.test.js`, `tests/design-compile.test.js`, `tests/promptplay-eval.test.js` (eval 7–10), `tests/promptplay-design-page.test.js`.

## Language Selection

The site detects the browser's preferred language on first visit (English is the fallback). A manually selected language is saved in `localStorage` and shared across pages. Run `npm test` to check that each language pack includes every English translation key and that missing keys fall back to English.

## Optional Personalization

1. **Headshot photo**: Save a square portrait photo at `assets/joe.jpeg` and both `/` and `/joe` will display it automatically (currently falling back cleanly to the `JS` monogram).
2. **LinkedIn URL**: Uncomment and fill in your LinkedIn profile link in `joe/index.html`.

## Deploy to Cloudflare Pages

1. Push this repository to GitHub (`https://github.com/Joe2010x/Fyelan.git`).
2. In the **Cloudflare Dashboard**, go to **Workers & Pages → Create → Pages → Connect to Git**.
3. Select the `Fyelan` repository:
   - **Build command**: *(leave empty)*
   - **Build output directory**: `.` (or leave default `/`)
4. Deploy, then open **Custom domains** in the Pages project and bind `fyelan.com` (and optionally `www.fyelan.com`).
5. Once live, both `https://fyelan.com` and `https://fyelan.com/joe` will work immediately.

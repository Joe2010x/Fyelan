# FYElan (`fyelan.com`)

FYElan is the brand behind **PromptPlay** — an AI party-game platform. A player describes a game, an LLM designs and compiles it, a sandbox proves it, and anyone can play it or share a room link. **Aijo Studio** is the studio behind it.

This repository is the whole stack: the static multi-page site, the Cloudflare Worker that serves it and hosts the account / Studio / game APIs on D1, the portable game runtime that runs WebSocket rooms, and the PromptPlay codegen pipeline with its sandbox.

## The game part at a glance

```mermaid
flowchart LR
    subgraph Browser["Browser — static pages served by the Worker"]
        direction TB
        PLAY["/play — game hub<br/>built-in games + community list"]
        ROOM["/r/:code — room page<br/>scripts/room.js"]
        BUILTIN["/dino · /gomoku<br/>browser-1 built-in games"]
        GPAGE["/g/:slug — public game page<br/>engine runs in a sandboxed iframe"]
        STUDIO["/account/studio — Game Studio<br/>chat · Design · Code · Preview"]
        ADMIN["/admin — overview, users, events"]
    end

    subgraph Cloudflare["Cloudflare — fyelan.com (Worker src/index.js + static assets)"]
        direction TB
        ROUTER["Router<br/>/api/* · /r/* · /g/* → Worker<br/>everything else → static assets"]
        AUTH["Better Auth + session check<br/>/api/auth/* · /api/session"]
        STUDIO_API["Studio + publishing API<br/>/api/designs · /api/builds · /api/artifacts<br/>/api/games · /api/runs · /api/profile"]
        CODEGEN["Codegen pipeline<br/>/api/design/compile<br/>promptplay: contract · brief · loop · recipes"]
        GATEWAY["Model gateway<br/>/api/design/llm"]
        D1[("D1 (SQLite)<br/>auth · profiles · designs<br/>builds · artifacts · listings · events")]
    end

    subgraph VM["evroc VM — play.fyelan.com (Docker Compose)"]
        direction TB
        CADDY["Caddy :443<br/>TLS · X-Forwarded-For"]
        subgraph RUNTIME["game/ — portable room runtime :8080"]
            RHTTP["HTTP<br/>POST /rooms · GET /rooms/:code<br/>/rooms/:code/board · /catalogue · /healthz"]
            RWS["WebSocket /r/:code<br/>join · hello · guess · leave"]
            RROOM["room.js · presence.js<br/>match state · grace · rematch"]
            RREG["registry.js<br/>games/*/manifest.json + engine.js"]
            RSTORE[("SQLite volume<br/>/data/fyelan.db")]
        end
        subgraph SANDBOX["sandbox/ — :8082 (internal network, no egress)"]
            SEXEC["execute.js · runner.mjs<br/>validatePackage + canonical replay"]
        end
    end

    LLM["evroc inference<br/>EVROC_CODEGEN_MODEL"]

    PLAY --> BUILTIN
    PLAY --> GPAGE
    PLAY --> ROOM
    ADMIN --> ROUTER
    ROOM --> ROUTER
    GPAGE --> ROUTER
    STUDIO --> ROUTER
    ROUTER --> AUTH
    ROUTER --> STUDIO_API
    ROUTER --> CODEGEN
    ROUTER --> GATEWAY
    AUTH --> D1
    STUDIO_API --> D1
    CODEGEN --> D1
    GATEWAY --> LLM
    CODEGEN -->|"design brief + acceptance ids"| LLM
    CODEGEN -->|"validate / replay"| SANDBOX
    STUDIO_API -->|"/api/runs"| SANDBOX
    RUNTIME -->|"verifies a room socket"| AUTH
    ROOM -.->|"WebSocket to play.fyelan.com<br/>playUrl from /api/play/config"| CADDY
    CADDY --> RUNTIME
    CADDY --> SANDBOX
    RHTTP --> RROOM
    RWS --> RROOM
    RROOM --> RREG
    RROOM --> RSTORE
```

How to read it:

| Part | What it is | Lives in |
| --- | --- | --- |
| **Browser pages** | `/play` (game hub), `/dino` and `/gomoku` (built-in browser games), `/r/:code` (room page), `/g/:slug` (public community game), `/account/studio` (Game Studio), `/admin` | `*/index.html`, `scripts/` |
| **Cloudflare Worker** | Serves the static site, terminates `/api/*`, rewrites `/r/*` and `/g/*` to their pages, holds the auth, Studio, publishing and codegen APIs, and records operational events | `src/index.js`, `src/*.js`, `wrangler.jsonc` |
| **D1** | The site's relational store: Better Auth tables, profiles, designs, builds, artifacts, listings, events (migrations in `database/schema/`) | `database/schema/*.sql` |
| **Room runtime** | One authoritative match per room over HTTP + one WebSocket per room; games are pure plugins loaded from `games/<id>/` | `game/`, `games/` |
| **Sandbox** | The only process allowed to run generated engine code: `validatePackage` + canonical replay in a restricted child process, on an internal network with no egress | `sandbox/` |
| **Model gateway** | Calls evroc inference for the design chat and the codegen; the key never reaches the browser and missing config degrades cleanly | `src/design-llm.js`, `promptplay/llm.js` |

Three kinds of games, three contracts:

| Kind | Where the rules run | Contract | Examples |
| --- | --- | --- | --- |
| Built-in browser (`browser-1`) | Static site, entirely in the browser — no runtime, no network | `createState` · `start` · `tap` · `step` · `isFinished` · `score` · `summary` · `mount` | Dino Run (`/dino`), Gomoku (`/gomoku`), listed by `scripts/games/catalog.js` |
| Room game (`runtime: 1`) | `game/` runtime, one WebSocket room per match | `createState` · `applyMove` · `enlist` · `retire` · `tick` · `view` · `isFinished` · `summary` | Code Breaker (`games/mastermind/`), Gomoku rules (`games/gomoku/`) |
| PromptPlay build | Compiled engine, validated in the sandbox, played in the sandboxed iframe | compiled-engine contract (`promptplay/contract.js`, `engine-contract-6`) + ui kit (`promptplay/uikit.js`, `ui.shell` binds the frame's chrome) + deterministic convention checks (`promptplay/uichecks.js`) | games designed in `/account/studio` and published at `/g/:slug` |

### How a PromptPlay game is made

```mermaid
flowchart LR
    IDEA["1 · Idea<br/>player describes a game in /account/studio"] --> DESIGN["2 · Design<br/>16-field checklist + brief<br/>conversation saved with the project"]
    DESIGN --> CONFIRM["3 · Confirm<br/>every field green and decided<br/>the ledger records who decided what"]
    CONFIRM --> COMPILE["4 · Compile<br/>POST /api/design/compile<br/>model restates the acceptance ids<br/>and writes the engine body"]
    COMPILE --> VALIDATE["5 · Validate<br/>sandbox /validate<br/>validatePackage + canonical replay<br/>up to 3 attempts, no template fallback"]
    VALIDATE --> BUILD["6 · Build<br/>immutable, content-addressed<br/>stored in D1 (/api/builds)"]
    BUILD --> PUBLISH["7 · Publish<br/>POST /api/games<br/>private or public, stable slug"]
    PUBLISH --> PLAY2["8 · Play<br/>/g/:slug in a sandboxed iframe<br/>/play lists public games"]
    PLAY2 --> RECORD["9 · Record<br/>POST /api/profile/results<br/>room matches kept by the runtime"]
    COMPILE -.->|"409 needs_clarification<br/>no build stored"| DESIGN
```

- **Design** — the Studio talks the idea into a complete spec (`promptplay/fields.js`, `promptplay/loop.js`) with a brief beside the checklist (`promptplay/brief.js`: audience, non-goals, scale baseline, acceptance criteria, assumptions/remarks).
- **Confirm** — every field must be green *and* decided by the player (`promptplay/ledger.js`); the model can propose, never confirm.
- **Compile** — `src/design-compile.js` builds `manifest`/`config`/`ui` itself, asks the model only for the engine body, and wraps it with the trusted contract (`promptplay/contract.js`). If the model cannot restate the design against every acceptance id, the build stops at `409 needs_clarification`.
- **Validate** — the sandbox runs `validatePackage` + the canonical replay (`promptplay/build.js`); failures are repaired and retried, and are reported instead of falling back to a template.
- **Build → Publish → Play → Record** — the build is immutable and content-addressed; a listing (`src/game-listings.js`) gives it a stable slug and a visibility; the public page (`g/index.html` + `scripts/game-page.js`) and the Studio's Preview share one sandboxed frame (`scripts/game-frame.js`).

## Repository map

| Path | Role |
| --- | --- |
| `index.html`, `aijo/`, `joe/`, `privacy/`, `account/`, `play/`, `dino/`, `gomoku/`, `r/`, `g/`, `admin/`, `styles/`, `scripts/` | The static multi-page site, no bundler. `account/studio/index.html` + `scripts/promptplay-design.js` are the Studio; `r/index.html` + `scripts/room.js` the room client; `g/index.html` + `scripts/game-page.js` the public game page |
| `src/` | The Worker (ESM): `index.js` router, `auth.js`, `session.js`, `profile.js`, `admin.js`, `events.js`, the `design-*.js` Studio APIs, `game-listings.js` |
| `game/` | The portable room runtime: `registry.js` (loader + validation), `rng.js` (seeded randomness), `room.js` (players, presence, scheduler), `presence.js`, `server.js` (HTTP + WS transport), `store.js` (SQLite snapshots + match history), `guards.js` (room caps, create rate limit), `session.js` (socket identity), `containment.js` (L5 self-proof) |
| `games/` | Server game packages, one directory per game: `manifest.json` + pure `engine.js` + `ui.json` (`mastermind`, `gomoku`) |
| `scripts/games/` | Built-in browser games (`dino/`, `gomoku/`) and the single catalogue `/play` renders from (`catalog.js`, generated `catalog.generated.js`) |
| `promptplay/` | The pure PromptPlay pipeline (UMD, testable without a browser): `schema.js`, `fields.js`, `persona.js`, `ledger.js`, `brief.js`, `loop.js`, `llm.js`, `generate.js`, `contract.js`, `build.js`, `recipes.js`, `mountsmoke.js`, `uikit.js`, `uichecks.js`, `errcodes.js`, `codeview.js`, `review.js`, `knowledge.js`, `safety.js` |
| `sandbox/` | The only place generated code runs: `server.js` (`/run`, `/validate`), `execute.js` (temp dir, timeout, memory cap), `runner.mjs` (imports one engine, replays, prints one JSON line with `codes`/`failures`) |
| `database/schema/` | Numbered D1 migrations (`0001`–`0014`): Better Auth, profile, game results, designs, builds, artifacts, studio projects, admin events, game listings, design transcript, build trace, compile failures |
| `docker/` | The runtime image (`Dockerfile`) and Compose stack (`compose.yaml`): `caddy` on 80/443, `game` on the compose network, `sandbox` on an internal no-egress network |
| `tests/` | `node --test`, CommonJS, flat directory — one suite per module plus page and end-to-end checks |
| `docs/` | Internal engineering docs (not served publicly): `promptplay-platform.md`, `engineering-notes.md`, `roadmap-admin-games-modes.md`, `deploy-evroc.md`, `codegen-quality-findings.md` |
| `wrangler.jsonc` | The Worker, assets routing (`run_worker_first`), D1 bindings, preview isolation, `vars` |

## Game runtime (`game/`)

The portable gameplay server is started with `npm run game` (honours `PORT`, `HOST`, `PUBLIC_ORIGIN`, `ALLOWED_ORIGINS`, `DATABASE_URL`, `MAX_ROOMS`, `SESSION_VERIFY_URL`). It speaks plain HTTP plus one WebSocket per room:

- `POST /rooms` → `{ code }`, `GET /rooms/<code>` → public snapshot, `GET /rooms/<code>/board` → the room's leaderboard (wins / played / win rate; `?minMatches=` hides one-off records), `GET /catalogue` → the UI description the room page renders from, `GET /healthz` → liveness;
- `WS /r/<code>` → `join` / `hello` / `guess` / `leave`, broadcast as `state` frames;
- The runtime never imports a cloud SDK: it depends only on `SESSION_VERIFY_URL`, `DATABASE_URL` and `PUBLIC_ORIGIN`, so moving hosts is a config change (`docs/promptplay-platform.md` §3).

The site side is `r/index.html` + `scripts/room.js`; the Worker routes `/r/<code>` and `/api/play/config` (see `run_worker_first` in `wrangler.jsonc`). Set `PLAY_URL` to point the page at a runtime on another host. `npm run smoke:worker` boots `wrangler dev` and checks that routing; `npm run play -- --demo` plays a scripted match in the terminal.

Rooms live in memory and are snapshotted to SQLite (`store.js`), guarded by `guards.js` (room cap + per-address creation window), and a room socket's account is verified through `GET /api/session` (`game/session.js`, M1-5) while a guest still plays. On the VM the runtime and the sandbox sit behind Caddy (`docker/compose.yaml`); neither publishes a port.

## Game Studio (`/account/studio`)

The private Studio is a three-column workspace: the left column lists the user's **projects** (each game idea has its own conversation, checklist, generated build and code notes), the middle column is the design conversation, and the right column is the canvas — **Preview** (the sandboxed game), **Design** (the 16-field checklist and review) and **Code** (the read-only listing with line notes). A successful build switches the canvas to Preview; “Edit design” stops the game and returns to Design.

- **Projects**: `GET/POST /api/designs` + `GET/PUT/DELETE /api/designs/<id>` (`src/design-projects.js`, `database/schema/0009_studio_projects.sql`); `/api/design/session` is a one-release compatibility layer over the newest project, and `/api/builds?designId=<id>` restores a project's latest build into the preview.
- **Conversation and brief**: stored with the project (`database/schema/0012_design_transcript.sql`) and sent — bounded — to the compiler. The design turn keeps facts (`updates`), guesses (`assumptions`) and notes (`remarks`) in separate channels, and the confirm self-check makes the user keep or change them (D55).
- **Build and codegen**: `POST /api/design/compile` (`src/design-compile.js`) is the only generation path: the model writes the engine body, the sandbox validates it, repairs are retried, and the build (plus its prompt/thinking/uncertainties trace, `database/schema/0013_build_trace.sql`) is stored through `/api/builds`. A build that cannot restate the design returns `409 needs_clarification` instead of storing anything.
- **Publish and run**: `src/game-listings.js` turns an immutable build into a private/public listing with a stable slug (`/api/games`), and `src/design-runs.js` forwards a published artifact to the sandbox (`/api/runs`).

## Worker API surface

| Route | Handler | Purpose |
| --- | --- | --- |
| `/api/auth/*` | Better Auth (`src/auth.js`) | sign-up / sign-in / session |
| `/api/session` | `src/session.js` | `{ user: { id, name } }` or 401 for the room runtime |
| `/api/profile/*` | `src/profile.js` | report a finished game, read the aggregate summary |
| `/api/admin`, `/api/admin/*` | `src/admin.js` | overview, users, moderation, events (admin role required) |
| `/api/design/llm` | `src/design-llm.js` | model gateway (probe + turn/word/extract); 503 degrades to the stub |
| `/api/design/compile` | `src/design-compile.js` | confirmed spec → model-written engine → sandbox → build |
| `/api/design/generate` | `src/design-generate.js` | deterministic baseline package (compatibility hand-off) |
| `/api/designs/*`, `/api/design/session` | `src/design-projects.js`, `src/design-session.js` | Studio projects and the legacy single draft |
| `/api/builds/*`, `/api/artifacts/*` | `src/design-build.js`, `src/design-artifacts.js` | immutable builds (code, trace) and published artifacts / forks |
| `/api/games/*` | `src/game-listings.js` | listings, visibility, public list, playable source |
| `/api/runs` | `src/design-runs.js` | call a published artifact's engine in the sandbox |
| `/api/play/config` | `src/index.js` | `{ playUrl, gameId }` — one value tells a page where the runtime is |
| `/r/*`, `/g/*` | `src/index.js` | rewrite `r/:code` and `g/:slug` to their static pages |

Every `/api/*` 5xx and thrown handler is recorded once as a bounded operational event (`src/events.js`), and the daily cron prunes events past their 90-day retention. The API is the boundary: a non-admin gets a 403, another user's private row is a 404.

## Pages

- `/` (`index.html`) — landing page: the PromptPlay hero and the single PromptPlay platform card; the header carries the brand and a **Login** button, the footer links to `/aijo`.
- `/aijo` (`aijo/index.html`) — **Aijo Studio**: what the studio is, the project cards (PromptPlay, AnimaGift, Meeting Notes, the shipped MovieListApp and the Azur language-flashcard idea), and the founder. `/about` and `/create` redirect here so old links keep working.
- `/play` (`play/index.html`) — the game hub: the built-in browser games and the community list, rendered from `scripts/games/catalog.js` (+ `catalog.generated.js`) and `/api/games`; the design entry appears when signed in.
- `/dino`, `/gomoku` — the built-in browser games (`browser-1`), self-contained and playable without the runtime or the network.
- `/r` and `/r/<code>` (`r/index.html`) — the room page: creates/joins a room on the runtime, renders from `/catalogue`, shows the room board.
- `/g/` and `/g/<slug>` (`g/index.html`) — the public game pages: a community index and one playable page per public listing (the engine runs in the sandboxed frame); a private listing is a 404.
- `/account` (`account/index.html`) — sign-up/sign-in and profile controls backed by Better Auth.
- `/account/studio` (`account/studio/index.html`) — the private **Game Studio**; `/promptplay` redirects here.
- `/admin` (`admin/index.html`) — noindex, not linked from the public nav: site counts, runtime health, users with ban / unban / temporary password / delete, and the operational event log.
- `/joe` (`joe/index.html`) — personal homepage and printable resume for **Dongping Joe Sun**.
- `/writing/` and `/writing/zh/` (`writing/...`, generated) — **Radius / 半径**, Joe's bilingual essay section; posts at `/writing/<slug>/` (EN) and `/writing/zh/<slug>/` (ZH). See “Writing section” below.
- `/privacy` (`privacy/index.html`) — Privacy Policy & legal notice.
- `/styles/main.css` & `/scripts/main.js` — design system, theme toggle, clipboard helpers, interactive preview switcher, language control.
- `/scripts/i18n.js` — shared English, Swedish, Norwegian and Simplified Chinese strings and language selection.

### Accounts, profile and admin

The account page calls Better Auth endpoints under `/api/auth/*`. The Worker expects a D1 binding named `DB`, plus `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL`. Copy `.dev.vars.example` to `.dev.vars` for local secrets; never commit `.dev.vars` or expose the secret in browser code. Production (`fyelan-auth`) and preview (`fyelan-auth-preview`) are separate D1 databases, both using the schema in `database/schema/`; apply migrations with `npm run db:migrate:local`, `npm run db:migrate:preview` or `npm run db:migrate:remote`.

Signed-in players get a profile at `/account`: a **nickname** (`name`), a **password** (`change-password`), an **avatar** from the built-in locker (`scripts/avatars.js`) and a short **signature** (`bio`) — both extra fields backed by `database/schema/0003_user_profile.sql`. Finished games report to `POST /api/profile/results` and aggregate through `GET /api/profile/summary`; browser-reported results are early access (engineering-notes D21) and the runtime's authoritative results replace the writer without changing the reader or the page. `client_id` de-duplicates retries, and a win rate only counts decided games (Dino solo runs record as `run`). The admin page (`/admin`) checks `role = 'admin'` (or an allow-listed `ADMIN_EMAILS`) on every route and writes an audit event.

### Writing section (`/writing`)

`writing/` is generated from `writing/posts/<slug>/{meta.json,en.md,zh.md}` by
`scripts/build-writing.js` (`npm run build:writing`; uses `marked`). Commit both the sources and
the generated HTML — the Worker serves static assets with no build step.

- `meta.json`: `slug`, `date`, `status` (`published` or `draft`), `featured`, `tags`,
  `title_en`/`title_zh`, `summary_en`/`summary_zh`, `cover_en`/`cover_zh`, `cover_alt_en`/`cover_alt_zh`.
- Published posts generate `/writing/<slug>/` + `/writing/zh/<slug>/`, appear in both indexes,
  RSS (`/writing/rss.xml`, `/writing/zh/rss.xml`) and `writing/sitemap.xml`.
- Drafts generate previews under `/writing/_preview/` (EN) and `/writing/_preview/zh/` (ZH) with
  `noindex`, not linked from the public index/RSS/sitemap. Flip `status` to `published` and
  rebuild when a draft is approved.
- Images live in `writing/images/<slug>/`; Markdown `![caption](path)` becomes a `<figure>`.
- Styles: `styles/writing.css` (all `w-` prefixed, built on the `main.css` tokens). The main
  site header/footer link to `/writing`.

## Local development

Requires Node.js (the tests use the built-in test runner; `game/` has its own `package.json` with only `ws`).

```bash
npm test                       # node --test tests/*.test.js — everything, no browser needed
npm run game                   # the room runtime on :8123 (PORT, HOST, PUBLIC_ORIGIN, …)
npm run play -- --demo         # play a scripted Mastermind match in the terminal
npm run dev                    # wrangler dev (Worker + assets + local D1)
npm run smoke:worker           # boot wrangler dev and check /r/* routing + /api/play/config
npm run db:migrate:local       # apply database/schema to local D1 (also :preview, :remote)
npm run build:catalogue        # regenerate scripts/games/catalog.generated.js from scripts/games/*
npm run inspect:builds -- --latest grid-deduction   # dump stored builds (spec/engine/prompt/trace) from D1 for study
npm run inspect:builds -- --latest-failure          # dump failed compiles (code/errors/attempts) from D1
./scripts/vm.sh status         # evroc VM status | start | stop | ssh
```

## Configuration

Local secrets live in `.dev.vars` (see `.dev.vars.example`); production values are `vars` in `wrangler.jsonc` or Worker secrets set with `npx wrangler secret put <NAME>`.

| Where | Variable | Meaning |
| --- | --- | --- |
| Worker | `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `BETTER_AUTH_TRUSTED_ORIGINS`, `COOKIE_DOMAIN` | Better Auth identity; `COOKIE_DOMAIN=.fyelan.com` lets the runtime on `play.fyelan.com` receive the session cookie |
| Worker | `PLAY_URL`, `PLAY_GAME_ID` | the runtime's public origin (returned by `/api/play/config`) and the default room game |
| Worker | `SANDBOX_URL`, `SANDBOX_VALIDATE_URL`, `SANDBOX_TOKEN` | the sandbox run/validate endpoints; without them the endpoints answer 503 |
| Worker | `EVROC_LLM_API_KEY`, `EVROC_LLM_URL`, `EVROC_LLM_MODEL`, `EVROC_CODEGEN_MODEL`, `EVROC_LLM_THINKING`, `EVROC_CODEGEN_THINKING`, `EVROC_CODEGEN_MAX_TOKENS`, `EVROC_CODEGEN_MAX_TOKENS_CAP`, `EVROC_CODEGEN_TIMEOUT_MS`, `EVROC_CODEGEN_MAX_ATTEMPTS`, `EVROC_CODEGEN_LOOP` | the evroc model gateway and the codegen loop; without a key the client falls back to the deterministic provider. D61: the gateway ignores `enable_thinking:false` for gpt-oss-120b, so codegen defaults to 16k tokens (retry at 32k) and helper JSON calls ask for `reasoning_effort:"low"`; D62: the host DOM is only the 3 ids, mount gets the ui kit, and deterministic checks run each attempt (default 4 attempts) |
| Worker | `ADMIN_EMAILS` | comma-separated emails promoted to `role = 'admin'` on first request |
| Runtime | `PORT`, `HOST`, `PUBLIC_ORIGIN`, `ALLOWED_ORIGINS`, `DATABASE_URL` | listening address, public origin, accepted browser origins, SQLite snapshots |
| Runtime | `MAX_ROOMS`, `ROOM_CREATE_LIMIT`, `ROOM_CREATE_WINDOW_MS`, `TRUST_PROXY`, `SESSION_VERIFY_URL` | abuse guards (M1-4) and socket identity via `/api/session` (M1-5) |
| Sandbox | `PORT`, `HOST`, `SANDBOX_TOKEN` | the sandbox service; an unset token disables runs |

## Deploy

- **Site + Worker**: push to GitHub (`https://github.com/Joe2010x/Fyelan.git`) and let the Git-connected Worker deploy `wrangler.jsonc` (static assets + `src/index.js`), with custom domains `fyelan.com` and `www.fyelan.com`; preview builds get their own Worker URL and `fyelan-auth-preview` D1.
- **Runtime + sandbox**: one evroc VM behind Caddy (`docker/compose.yaml`); CI builds the image, runs the containment check, and pushes it to GHCR. A merge to `main` then deploys itself — the `deploy` job in `image.yml` SSHes to the VM, repoints `GAME_IMAGE` and recreates `game`, `sandbox` and `caddy` (first automatic run 2026-12-27). The full runbook is `docs/deploy-evroc.md`; `./scripts/vm.sh` drives the VM.
- **CI**: `.github/workflows/tests.yml` runs `npm test` + the demo match; `image.yml` builds → containment → smoke → pushes GHCR → deploys `main` to the VM.

## Docs

- `docs/promptplay-platform.md` — what the platform is and why: the three layers, the game plugin contract, isolation tiers, the wire protocol, the storage split.
- `docs/engineering-notes.md` — decisions (D1–D60), pitfalls (symptom → cause → fix), per-step acceptance checklists, and §0 “Starting a new task” / §7 “Next action” when picking the work back up.
- `docs/roadmap-admin-games-modes.md` — the product sequence after the Studio: game publishing, the admin page, play modes.
- `docs/codegen-quality-findings.md` — observations from live codegen builds.

## Language and personalization

The site detects the browser's preferred language on first visit (English is the fallback). A manually selected language is saved in `localStorage` and shared across pages; `npm test` checks that each language pack includes every English key and that missing keys fall back to English.

1. **Headshot photo**: save a square portrait at `assets/joe.jpeg` and both `/` and `/joe` display it (falling back cleanly to the `JS` monogram).
2. **LinkedIn URL**: uncomment and fill in the link in `joe/index.html`.

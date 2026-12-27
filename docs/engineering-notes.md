# Engineering notes — decisions, pitfalls, acceptance

**Purpose:** the operating manual for the PromptPlay work. `docs/promptplay-platform.md`
answers *what we are building and why*; this file answers *how it is built, what has already
bitten us, and how to accept a step* — so a new session (or a different task) can pick the work
up without rediscovering anything.

Keep it short, factual and current. When a decision changes, edit the row instead of appending
a second opinion.

---

## 0. Starting a new task

The site code is deployed through **Unit B**; **M1-4** (abuse guards) and **M1-5** (identity) are
built and tested (579) but not yet in the deployed runtime image, so its rebuild is the first step.
The product-level sequence after the Studio — game publishing (private/public), the admin page, and
play modes — is `docs/roadmap-admin-games-modes.md`; its M0/A/B are built and deployed, the next
product unit is **C**, and M1-4/M1-5's image deploy is its only remaining gate.
Run this first:

```bash
cd /Users/js-tm/Projects/Fyelan
git status --short --branch      # expect: clean, on main, level with origin/main
npm test                         # expect 223 passing — green before you touch anything
./scripts/vm.sh status           # expect VMIsRunning Ready + healthz {"ok":true}
curl -sS https://www.fyelan.com/api/play/config   # expect {"playUrl":"https://play.fyelan.com",...}
```

Then read, in this order:

1. §2 (where things stand) and §3 (the decisions that constrain new work);
2. §7 (what to build next, with its acceptance list);
3. `docs/promptplay-platform.md` §4–§9 for the rules, protocol and storage contract.

**Do not redo any of this** — it is done, tested and deployed:

- the Mastermind engine, the room/presence scheduler, the WebSocket transport (`game/`);
- the room page (`r/index.html`, `scripts/room.js`), the Worker routes and `PLAY_URL`;
- the image built in CI and pushed to GHCR, the evroc VM behind Caddy, and persistence on a volume;
- the room board: `GET /rooms/<code>/board` on the runtime and the third card on the room page.

Rules of engagement:

- one unit = one commit on a `feature/...` branch, merged with `--no-ff` once CI is green;
- `npm test` green before every commit; update §2 here and §12 of the design doc in the same commit;
- a new pitfall goes into §4 as symptom → cause → fix, in the same commit;
- if this machine cannot do something (see §4.2), do not fake it — put it in CI or in the runbook.

## 1. Repository map (what lives where, and why)

| Path | Role | Served publicly? |
| --- | --- | --- |
| `index.html`, `joe/`, `privacy/`, `account/`, `r/`, `styles/`, `scripts/` | the static multi-page site, no bundler; `r/index.html` + `scripts/room.js` are the room client | yes |
| `src/index.js`, `src/auth.js` | Worker entry: `/api/auth/*` → Better Auth, everything else → assets | no (`/src/`) |
| `database/schema/*.sql` | D1 migrations (Better Auth tables) | no (`/database/`) |
| `tests/*.test.js` | `node --test`, CommonJS, flat directory | no (`/tests/`) |
| `wrangler.jsonc` | Worker, D1 bindings, preview isolation | no |
| `docs/` | `promptplay-platform.md` (design), `engineering-notes.md` (this file), `deploy-evroc.md` (the VM runbook) | no (`/docs/`) |
| `game/` | runtime: `registry.js` (loader + validation), `rng.js` (seeded randomness), `room.js` (players, presence, scheduler), `presence.js` (grace/host/idle/TTL rules), `server.js` (http + ws transport), `store.js` (SQLite snapshots + match history), `containment.js` (L5 self-proof) | no (`/game/`) |
| `game/migrations/` | numbered `.sql`, applied once at boot with a `schema_version` table | no (`/game/`) |
| `game/package.json` | the runtime's own dependency set — only `ws` (D15) | no |
| `docker/` | `Dockerfile` (the runtime image) + `compose.yaml` (what runs on the VM) | no (`/docker/`) |
| `.github/workflows/` | `tests.yml` (npm test + demo), `image.yml` (build → L5 → L6 → push GHCR) | no (`/.github/`) |
| `scripts/smoke-container.js` | L6: plays a match against a running container with Node's built-in `WebSocket` | yes, like the other scripts |
| `scripts/vm.sh` | `status` / `start` / `stop` / `ssh` for the evroc VM (the CLI has no stop verb, P30) | yes, like the other scripts |
| `games/<id>/` | one game package: `manifest.json` + `engine.js` + `ui.json` | no (`/games/`) |
| `scripts/play.js` | terminal client; `npm run play -- --demo` is the CI smoke test | yes, like the other scripts |

## 2. Current state

**Branch** `main`, level with `origin/main`. The newest unit is D66 (`engine-contract-6`), landed as
`2e9d59b` (the `--no-ff` merge of `feature/engine-contract-6`); M1-3 landed as `f6a88d0` (the
`--no-ff` merge of `feature/leaderboard`). The work before it landed on `feature/game-platform` and
`feature/persistence`, also merged with `--no-ff`. `main` is the only branch that is ever deployed —
and since 2026-12-27 every push to it deploys itself (the Image workflow's `deploy` job).

| Step | State | Proof |
| --- | --- | --- |
| 0 — design + branch | **accepted** | `7b21bf9` |
| 0b — machine limits, CI-first image build | **accepted** | `db24520` |
| 0c — this file | **accepted** | `git log docs/engineering-notes.md` |
| 1 — Mastermind engine, registry, CLI, CI | **accepted** | `git log -- games/mastermind` |
| 2 — room, presence, scheduler (L3) | **accepted** | `git log -- game/room.js` |
| 3 — transport (L4) | **accepted** | `git log -- game/server.js` |
| 4 — room page, `/api/play/config`, `/r/*` | **accepted** | `git log -- r/index.html` |
| 5a — image, L5 containment, L6 smoke, GHCR | **accepted** | `git log -- docker/Dockerfile` |
| 5b — deployed to evroc | **accepted 2026-12-06** | `docs/deploy-evroc.md` header |
| 6a — persistence (rooms, matches, room board query) | **accepted** | `git log -- game/store.js` |
| M1-3 — room board over HTTP and on the page | **accepted** | `git log -- game/server.js` (the `/board` route) |
| M1-4 — room abuse guards (`MAX_ROOMS` 503 + `/healthz maxRooms`; 5 rooms / 10 min per address → 429) | **accepted 2026-12-27** (live `/healthz` reports `maxRooms: 200`) | `game/guards.js`, `game/server.js`, `tests/room-guards.test.js`, `docker/compose.yaml` (§7) |
| M1-5 — identity: the runtime verifies a socket through `/api/session` and the account id rides into the player and `match_players.user_id` | **deployed 2026-12-27**; identity was silently off on the first live images because the verify URL pointed at the apex (P39) — fixed and confirmed in the container the same day | `game/session.js`, `game/room.js`, `game/server.js`, `src/session.js`, `src/auth.js` (domain cookie), `tests/session-verify.test.js`, `tests/session-endpoint.test.js`, `docker/compose.yaml` (P39, §7) |


| Built-in browser fallback game (Dino Run) + `/play` catalogue | **accepted** | `git log -- scripts/games/dino` (D18) |
| Gomoku — browser solo (rule-based AI, end-anytime, scoreboard) + turn-based room game | **ready (tests green)** | `git log -- scripts/games/gomoku`, `git log -- games/gomoku`, `scripts/scoreboard.js` (D20) |
| PromptPlay Phase A — design (contract, 16 deterministic validators, spark loop, `/play` login-gated entry) | **ready (tests green)** | `git log -- promptplay/`, `tests/promptplay-*.test.js`, `scripts/promptplay-design.js` (D15–D17) |
| PromptPlay Phase 2-prep — model gateway (swappable stub/http provider, `resolve` fallback chain, `withFallback`) | **done** | `promptplay/llm.js`, `tests/promptplay-llm.test.js` (D23) |
| PromptPlay Phase 2b — the live provider: `POST /api/design/llm` (the evroc OpenAI-compatible call), the key held server-side, and the design page consumes the gateway | **ready (tests green)** | `src/design-llm.js`, `src/index.js` (the route), `tests/design-llm.test.js` (D23) |
| PromptPlay conversation upgrade — one `turn` (field updates + a spoken reply), the availability probe, the localised deterministic provider with classic-games knowledge, and a page-level DOM test | **ready (tests green, 337)** | `promptplay/phrases.js`, `promptplay/knowledge.js`, `scripts/promptplay-design.js`, `src/design-llm.js` (D26–D27) |
| PromptPlay playable mechanics — Klotski (华容道) and falling blocks (俄罗斯方块) engines keyed by `rules.mechanicKind`, and knowledge questions answered before any preset is applied | **ready (tests green, 337)** | `promptplay/generate.js`, `promptplay/llm.js`, `promptplay/knowledge.js`, `scripts/promptplay-design.js`, `tests/promptplay-engines.test.js` (D28) |
| PromptPlay edit/regenerate loop — “Edit the design” stops and removes the game, checklist rows are inline editors, confirm remounts a fresh board | **ready (tests green, 337)** | `scripts/promptplay-design.js`, `promptplay/generate.js`, `tests/promptplay-design-page.test.js` (D30) |
| PromptPlay live guidance — the turn prompt carries the curated game catalogue and a one-question policy (answer → 2–3 directions → fill many fields → name the next step) | **ready (tests green, 337)** | `src/design-llm.js`, `promptplay/knowledge.js`, `tests/design-llm.test.js` (D31) |
| PromptPlay live reliability — thinking disabled (reasoning model), one retry on a truncated budget, values normalised to the spec's shapes, known-game preset fill, and a visible online/local mode badge | **ready (tests green, 337)** | `src/design-llm.js`, `scripts/promptplay-design.js`, `tests/design-llm.test.js` (D32–D33) |
| PromptPlay input & honesty fixes — unambiguous clicks + drag direction, one generation per confirm, no double nudge after a live reply, localized word intents, bug reports answered honestly | **ready (tests green, 337)** | `promptplay/generate.js`, `scripts/promptplay-design.js`, `src/design-llm.js` (D34) |
| PromptPlay turn split — a turn is two model calls: a JSON note-taker (extraction) and a plain-text designer voice (speech), with one failing never destroying the other | **ready (tests green, 341)** | `src/design-llm.js` (`buildTurnExtractPrompt` / `buildTurnSpeechPrompt`), `promptplay/knowledge.js` (commitment intent), `tests/design-llm.test.js`, `tests/promptplay-llm.test.js` (D35–D36) |
| PromptPlay decision ledger — green ≠ confirmed: `promptplay/ledger.js` records who decided what, and the confirm gate needs the user's decision as well as valid content (reported by the self-check since D45) | **ready (tests green, 411)** | `promptplay/ledger.js`, `promptplay/loop.js`, `scripts/promptplay-design.js`, `src/design-llm.js` (`sources`), `tests/promptplay-ledger.test.js` (D37) |
| PromptPlay draft persistence — the design survives a refresh: `designs` table + `/api/design/session` restore/upsert, autosave on every turn, and a `Save draft` that is honest | **ready (tests green, 411)** | `database/schema/0005_designs.sql`, `src/design-session.js`, `src/index.js`, `scripts/promptplay-design.js`, `tests/design-session.test.js` (D38) |
| PromptPlay question planner — design order instead of checklist order: concept first (not the name), prerequisites, no repeats, and a computed field is never a question | **ready (tests green, 411)** | `promptplay/planner.js`, `promptplay/loop.js`, `scripts/promptplay-design.js` (the `remaining` order), `tests/promptplay-planner.test.js` (D39) |
| PromptPlay agent evaluation — five behavioural properties asserted over scripted conversations, with recorded live turns replayed offline | **ready (tests green, 411)** | `tests/promptplay-eval.test.js` (D40) |
| PromptPlay design review — cross-field checks on the numbers behind the win condition (unreachable target, slack, score without scoring, …), shown as advice and never blocking the gate | **ready (tests green, 411)** | `promptplay/review.js`, `promptplay/schema.js` (`rules.goal`), `src/design-llm.js`, `scripts/promptplay-design.js`, `tests/promptplay-review.test.js` (D41) |
| PromptPlay PoC tracing — the design JSON, ledger and review printed to the console once per event; the Worker logs a one-line turn summary | **ready (tests green, 411)** | `scripts/promptplay-design.js` (`trace`), `src/design-llm.js`, `tests/promptplay-design-page.test.js` (D42) |
| PromptPlay review repairs — one-click arithmetic fixes for a finding, and the win condition's numbers edited beside its sentence | **ready (tests green, 411)** | `promptplay/review.js` (two more rules), `scripts/promptplay-design.js`, `tests/promptplay-review.test.js`, `tests/promptplay-design-page.test.js` (D43) |
| PromptPlay goal-driven generation — a stated target is a real win condition in the generated engine (score/collect/clear, and survive), exposed as `won` in the state and the summary | **ready (tests green, 411)** | `promptplay/generate.js` (`goalOf` / `engineConfig`), `tests/promptplay-generate.test.js` (D44) |
| PromptPlay self-check confirm & comfortable chat — the confirm button reviews the design (blockers, and whose decisions they are), every blocker carries a deterministic repair, feasibility issues join the review with fix buttons, the chat panel is a fixed height, and a user message is its own right-aligned bubble | **ready (tests green, 420)** | `promptplay/persona.js` (`feasibilityIssues`), `scripts/promptplay-design.js`, `scripts/i18n.js`, `styles/main.css`, `tests/promptplay-persona.test.js`, `tests/promptplay-design-page.test.js` (D45) |
| PromptPlay generated-code review & reset — a read-only listing of the mounted engine with line-anchored notes saved in the draft, a copyable review report, a two-step reset that deletes the draft, and wrapping auto-growing textareas | **ready (tests green, 437)** | `promptplay/codeview.js`, `scripts/promptplay-design.js`, `src/design-session.js`, `database/schema/0006_design_notes.sql`, `scripts/i18n.js`, `styles/main.css`, `tests/promptplay-codeview.test.js`, `tests/promptplay-design-page.test.js` (D46) |
| PromptPlay build artifacts — a confirmed spec → a content-addressed, tested build (portable `engine.js` + manifest + ui + report) stored in D1, with owner-only metadata/code endpoints | **ready (tests green, 456)** | `promptplay/generate.js` (source emission), `promptplay/build.js`, `src/design-build.js`, `database/schema/0007_builds.sql`, `tests/promptplay-build.test.js`, `tests/design-build.test.js` (D47) |
| PromptPlay published artifacts — publish a tested build as an immutable public artifact; spec/report public, code downloadable, fork into a draft with lineage, and a minimal Publish action on the page | **ready (tests green, 456)** | `src/design-artifacts.js`, `database/schema/0008_artifacts.sql`, `src/design-session.js` (parent link), `scripts/promptplay-design.js`, `tests/design-artifacts.test.js`, `tests/promptplay-design-page.test.js` (D48) |
| PromptPlay sandbox runs — a token-auth sandbox service (process sandbox: Node permission model, memory/time/output limits) plus `POST /api/runs`, which forwards a published artifact's emitted engine and returns its replay hash | **ready (tests green, 470)** | `sandbox/execute.js`, `sandbox/runner.mjs`, `sandbox/server.js`, `src/design-runs.js`, `docker/Dockerfile`, `docker/compose.yaml`, `docker/Caddyfile`, `tests/sandbox.test.js`, `tests/design-runs.test.js` (D49) |
| PromptPlay Sudoku engine — `grid-deduction` designs build a real 9×9 Sudoku (classic board, easy/medium/hard, click + 1–9 pad, three mistakes, 900 s bound), and the page names the engine that actually ran | **ready (tests green, 478)** | `promptplay/generate.js` (`buildSudokuEngine`, `engineKind`), `promptplay/build.js`, `sandbox/runner.mjs`, `scripts/promptplay-design.js`, `scripts/i18n.js`, `tests/promptplay-engines.test.js`, `tests/promptplay-build.test.js`, `tests/sandbox.test.js`, `tests/promptplay-design-page.test.js` (D50) |
| PromptPlay compiled engines — a confirmed spec → the model writes the engine body, the VM sandbox validates contract + canonical replay, the build is stored, and the page runs it in an opaque-origin iframe; failures are explicit, never a template fallback | **ready (tests green, 489; live model + sandbox smoke passed)** | `promptplay/contract.js`, `src/design-compile.js`, `src/design-llm.js` (`complete`), `sandbox/server.js` / `sandbox/execute.js` / `sandbox/runner.mjs` (`/validate`), `docker/Dockerfile`, `scripts/promptplay-design.js` (iframe), `scripts/i18n.js`, `tests/design-compile.test.js`, `tests/sandbox.test.js`, `tests/promptplay-design-page.test.js` (D51) |
| PromptPlay refine loop — a bug report or code-line notes plus the compiled source go back to the model; the revised build is validated in the sandbox and replaces the frame, a failed refinement keeps the current game, and the parent build is recorded | **ready (tests green, 491; live model refinement smoke passed)** | `promptplay/contract.js` (refinement prompt), `src/design-compile.js` (`base` / `instruction` / `notes`, `parentBuildId`), `scripts/promptplay-design.js` (`refineEngine`, chat action, notes button), `scripts/i18n.js`, `tests/design-compile.test.js`, `tests/promptplay-design-page.test.js` (D52) |
| PromptPlay second-spec compilation — the runtime config carries board/input/difficulty/pacing (engine-contract-2), a Snake design compiles in one live attempt, and a recorded snake engine is a fixture that passes contract + canonical replay + the VM sandbox | **ready (tests green, 492; live model one-attempt smoke)** | `promptplay/generate.js` (`engineConfig`), `promptplay/contract.js` (`engine-contract-2`), `tests/fixtures/snake-compiled.mjs`, `tests/promptplay-compiled-snake.test.js` (D53) |
| Game Studio — `/account/studio` (linked from the profile) is a three-column workspace: a project list, the conversation, and a Preview/Design/Code canvas. Multiple projects per user (`/api/designs`, migration 0009), a project-scoped build that restores into the preview when reopened, a guest gate, inline rename and two-step delete; `/promptplay` redirects here | **ready (tests green, 511)** | `account/studio/index.html`, `scripts/promptplay-design.js`, `styles/main.css`, `src/design-projects.js`, `database/schema/0009_studio_projects.sql`, `src/design-draft.js`, `tests/design-projects.test.js`, `tests/promptplay-design-page.test.js` (D54) |
| PromptPlay design brief & build hand-back — an optional `spec.brief` (audience/experience/non-goals, a derived scale baseline + game conventions, acceptance criteria, labelled assumptions/remarks/quotes), `config.look` + the Sudoku 3×3 grouping, the transcript stored with the project (0012), and a restatement gate that answers `409 needs_clarification` instead of guessing (D55) | **ready (tests green, 623)** | `promptplay/brief.js`, `promptplay/knowledge.js` (base + conventions), `promptplay/schema.js`, `promptplay/generate.js` (`look`, `board.groups`), `promptplay/contract.js` (`buildRestatePrompt`/`checkRestatement`), `promptplay/llm.js`, `promptplay/loop.js`, `src/design-llm.js`, `src/design-compile.js`, `src/design-draft.js`, `src/design-projects.js`, `database/schema/0012_design_transcript.sql`, `scripts/promptplay-design.js`, `scripts/i18n.js`, `tests/promptplay-brief.test.js` (D55) |
| PromptPlay studio decisions & composer — pending gate proposals, open brief items and review findings render as a clickable chat card (tick to accept, "Let Spark decide" names the suggestion, edit/answer), and the composer auto-grow no longer shrinks or jitters while typing (D56) | **ready (tests green, 634)** | `promptplay/decisions.js`, `scripts/promptplay-design.js`, `scripts/i18n.js`, `styles/main.css`, `account/studio/index.html`, `tests/promptplay-decisions.test.js`, `tests/promptplay-design-page.test.js` (D56) |
| PromptPlay build trace & full-history refinement — each build stores its prompt and a trace (per-attempt raw/thinking/errors, restatement, instruction, changes, spec diff, earlier revisions); newest-first transcript/ conversation caps; flush-before-compile; `/api/builds/<id>/trace`, `?designId=&all=1`, and a Code tab "How this build was made" + build history (D57) | **ready (tests green, 642)** | `database/schema/0013_build_trace.sql`, `promptplay/contract.js` (`boundConversation`, `diffSpec`, `previousRevisions`/`specChanges`), `src/design-compile.js`, `src/design-build.js`, `src/design-draft.js`, `scripts/promptplay-design.js`, `scripts/i18n.js`, `styles/main.css`, `tests/design-compile.test.js`, `tests/design-build.test.js`, `tests/design-session.test.js`, `tests/promptplay-design-page.test.js` (D57) |
| PromptPlay thinking indicator, stage stream & codegen reasoning — an animated thinking bubble for every wait that follows the compile's NDJSON stages; code generation thinks by default (reasoning captured, thinking-off fallback); non-blocking restatement `uncertainties` shown with the trace (D58) | **ready (tests green, 646)** | `src/design-compile.js` (`stream: true`, `send(stage)` events), `src/design-llm.js` (`disableThinkingFor`, reasoning capture, `complete` thinking option/fallback), `promptplay/contract.js` (`uncertainties`), `scripts/promptplay-design.js` (`showTyping`, `stageLabel`, `postStream`), `styles/main.css` (spinner), `scripts/i18n.js`, `tests/design-compile.test.js`, `tests/design-llm.test.js`, `tests/promptplay-design-page.test.js` (D58) |
| PromptPlay codegen quality — `engine-contract-4` (static-DOM reference, cell-game verbs in the contract and replay, build notes per mechanic, mount smoke in the sandbox) and the plan → write → validate → self-review → repair loop with `EVROC_CODEGEN_LOOP` (D59/D60) | **ready (tests green, 658)** | `promptplay/contract.js`, `promptplay/mountsmoke.js`, `promptplay/recipes.js`, `sandbox/runner.mjs`, `src/design-compile.js`, `scripts/promptplay-design.js` (plan/review trace), `scripts/i18n.js`, `scripts/inspect-builds.js`, `docs/codegen-quality-findings.md`, `tests/promptplay-mountsmoke.test.js`, `tests/promptplay-recipes.test.js`, `tests/design-compile.test.js`, `tests/sandbox.test.js` (D59/D60) |
| PromptPlay codegen quality II — token budgets, truncation retry and named failure codes, `compile_failures` (D61); one host contract, the pre-tested ui kit as `mount`'s 4th argument, a DOM-faithful mount smoke and deterministic convention checks in the sandbox (D62) | **ready (tests green, 726)** | `promptplay/errcodes.js`, `src/design-llm.js`, `src/design-compile.js`, `database/schema/0014_compile_failures.sql`, `promptplay/contract.js`, `promptplay/uikit.js`, `promptplay/uichecks.js`, `promptplay/mountsmoke.js`, `promptplay/recipes.js`, `sandbox/runner.mjs`, `scripts/game-frame.js`, `tests/promptplay-mountsmoke.test.js`, `tests/sandbox.test.js`, `tests/game-frame.test.js`, `tests/design-compile.test.js`, `docs/codegen-quality-findings.md` (D61/D62) |
| PromptPlay codegen quality III — the sandbox clicks the game (`uichecks.interact`, rendered-board checks for sliding/falling blocks, `ui_score_missing`) and `npm run ab:codegen` for a live loop-on/off A/B (D63); the frame owns the play chrome (`#pp-shell`, `#pp-top`, `#pp-difficulty`, `#pp-hud`, `#pp-footer`, `#pp-status`, `#pp-controls`, `#pp-overlay`, `--pp-*` tokens, live theme) and the ui kit gains a shell adapter (uikit 2.0.0) (D64) | **ready (tests green, 726)** | `promptplay/uichecks.js`, `promptplay/mountsmoke.js`, `promptplay/uikit.js`, `promptplay/contract.js`, `promptplay/errcodes.js`, `promptplay/recipes.js`, `sandbox/runner.mjs`, `scripts/codegen-ab.js`, `scripts/game-frame.js`, `scripts/game-page.js`, `scripts/promptplay-design.js`, `scripts/i18n.js`, `tests/promptplay-mountsmoke.test.js`, `tests/promptplay-shell.test.js`, `tests/sandbox.test.js`, `tests/game-frame.test.js`, `docs/codegen-quality-findings.md` (D63/D64) |
| PromptPlay codegen quality IV — `engine-contract-6`: the engine binds the frame's chrome with `ui.shell(...)` and appends only its board to `#game-surface`; a difficulty control outside `#pp-difficulty` fails `ui_shell_missing`; `restart()` must reset a finished match, hide the card and re-arm the frame loop (the mount smoke runs the match out on the clock first and reports `restart_not_resetting` / `loop_not_rearmed`) (D66) | **ready (tests green, 731)** | `promptplay/contract.js`, `promptplay/mountsmoke.js`, `promptplay/uichecks.js`, `promptplay/recipes.js`, `promptplay/errcodes.js`, `scripts/inspect-builds.js`, `tests/promptplay-mountsmoke.test.js`, `tests/promptplay-shell.test.js`, `tests/promptplay-recipes.test.js`, `tests/promptplay-build.test.js`, `tests/sandbox.test.js`, `tests/fixtures/snake-compiled.mjs`, `docs/codegen-quality-findings.md` (D66) |
| M0 — operational events + admin foundation — `site_events` (sign-up / sign-in / API 5xx / admin action, 90-day retention, daily cron) and the `better-auth` admin columns (`role`, `banned`, …) | **ready (tests green, 522)** | `database/schema/0010_admin_foundation.sql`, `src/events.js`, `src/auth.js` (database hooks), `src/index.js` (the error wrapper + `scheduled`), `tests/events.test.js` (M0 in `docs/roadmap-admin-games-modes.md`) |
| Unit A (server) — game listings: private/public visibility on an immutable build, the public list, the playable source, rename/unpublish | **ready (tests green, 535)** | `database/schema/0011_game_listings.sql`, `src/game-listings.js`, `src/index.js`, `tests/game-listings.test.js` (Unit A in `docs/roadmap-admin-games-modes.md`) |
| Unit A (UI) — the Studio publish panel (name, one-line, public/private), the profile's "Your games" block, `/g/` + `/g/<slug>`, and the `/play` community section — one shared sandbox document for both pages | **ready (tests green, 546)** | `scripts/game-frame.js`, `scripts/game-icons.js`, `scripts/game-page.js`, `g/index.html`, `scripts/promptplay-design.js`, `scripts/account.js`, `account/index.html`, `play/index.html`, `scripts/play-hub.js`, `tests/game-page.test.js`, `tests/game-frame.test.js` (Unit A in `docs/roadmap-admin-games-modes.md`) |
| Unit B — the admin page: overview (users / sessions / logins / games / errors / runtime probe), a user list with counts and moderation (ban, unban, one-time temporary password, delete), the event log, audit rows, and the better-auth admin plugin | **ready (tests green, 560)** | `src/admin.js`, `admin/index.html`, `scripts/admin.js`, `src/auth.js` (plugin + `ADMIN_EMAILS`), `database/schema/0010_admin_foundation.sql`, `tests/admin.test.js`, `tests/admin-page.test.js` (Unit B in `docs/roadmap-admin-games-modes.md`) |





| PromptPlay content guardrail — a deterministic gate (`promptplay/safety.js`) that keeps sex/religion/violence/… out of the spec, with a soft `reframe` (a blocked value never enters the spec; the loop redirects) | **ready (tests green)** | `promptplay/safety.js`, `promptplay/loop.js`, `tests/promptplay-safety.test.js`, `tests/promptplay-loop.test.js` (D24) |
| 6b — catalogue + sandboxes | **ready (catalogue generated + wired, tests green)** | the deploy-time generator (`scripts/games/catalog-build.js`, `tests/catalog-build.test.js`) reads the built-in browser game engines under `scripts/games/<id>/` and builds the catalogue from each engine's `manifest` (the source of truth; `game-catalog.test.js` guards no drift), deriving `href` + `i18n` keys by the catalogue's conventions and adding a sha256 `checksum` per engine. `scripts/build-catalogue.js` generates `scripts/games/catalog.generated.js` (UMD `FyelanGames`, same API + checksum) and `play/index.html` loads it (the hand-authored `catalog.js` stays as a fallback); a test guards the committed generated file against the hand-authored one, so it cannot silently drift. Adding a browser game = drop a package + re-run the build — no catalogue edit (the 6b success criterion); a room game (mastermind — no engine) is a seed. `catalog.generated.js` is now a *build*, not a hand edit: `npm run build:catalogue` regenerates it and a no-drift test + a CI step (`git diff --exit-code`) keep it immutable (6b / 3-min). DB-backed (user games) + tier-2 declarative + tier-3 sandbox remain |
| 7 — PromptPlay Phase B — generation (prompt → live model → game package → tier 3) | the endpoint is ready (2b: `POST /api/design/llm`); the generation-to-tier-3 flow is not started | `tests/design-llm.test.js` · the live model runs behind the gateway (the design page degrades to the stub on any failure) |
| 7-gen — generation baseline (spec → `browser-1` game package, the deterministic generator) | **ready (tests green)** | `promptplay/generate.js`, `tests/promptplay-generate.test.js` (D25): a confirmed all-green spec → a `browser-1` package (`manifest` + a pure, bounded, seeded engine + `ui`); the package's validity is decided by `validatePackage`, not self-reported; a not-complete design is refused (the confirm gate, mirrored). The page's `confirmed` hand-off (`scripts/promptplay-design.js`) calls `POST /api/design/generate` (`src/design-generate.js` — login-gated D14, 503 degrade → the client falls back to the local generator, D23); the endpoint returns the package's *data* (manifest + ui), because the engine is code and cannot cross a JSON boundary — the client rebuilds the engine locally or runs it in a container later (②/6b). The live provider specializes the engine later; "where it runs" (D18 vs §5 tier-3) is a later seam (6b). **The (a) hand-off is wired**: the design page's `confirmed` step now *mounts* the deterministic baseline (`engine.mount(doc, win)` into a live play area — `#game-surface / #game-score / #game-restart`), so a confirmed design is not just announced but actually played in the browser; the specialised mechanic (the live provider) and the container runtime (②/6b) remain later hooks |
| Gomoku room game — 28 masked board shapes (up to 23×23, holes are `-1`), 2–4 players (black / white / red / blue), host-only settings between matches and an instant rematch | **ready (tests green, 726)** | `games/gomoku/shapes.js`, `games/gomoku/engine.js`, `game/room.js` (`updateConfig` / `rematch`), `game/server.js` (`settings` / `rematch` frames, `/catalogue` `options`), `r/index.html`, `scripts/room.js`, `styles/main.css`, `scripts/i18n.js`, `tests/game-gomoku-shapes.test.js`, `tests/game-gomoku.test.js`, `tests/game-presence.test.js`, `tests/game-server.test.js`, `tests/room-page.test.js` (D65) |

**Live (verified 2026-12-06):**

| What | Where / value |
| --- | --- |
| runtime | `https://play.fyelan.com` — Caddy → `game:8080`, Let's Encrypt cert to 2027-03-06 |
| VM | `fyelan-game`, zone `a`, `a1a.s` (2 vCPU / 8 GB), Stockholm, public IP `194.14.81.212` |
| deployed image | the current `main` tip — every push to `main` builds and auto-deploys its own `ghcr.io/joe2010x/fyelan-game:<sha12>` (the D66 merge shipped as `2e9d59b38d56` on 2026-12-27; a later docs-only commit redeploys the same code under its own tag) |
| database | `docker_fyelan-data` volume → `/data/fyelan.db` (WAL) |
| room link | `https://fyelan.com/r/<code>` — the Worker routes `/r/*` and serves `PLAY_URL` |
| room board | `https://play.fyelan.com/rooms/<code>/board` — 200 with the room's history, `404` for an unknown code |
| cost | ~€0.09 for the first 2.5 h ≈ €20–30/month (P31) |

Checked over the public internet: `/healthz`, `/catalogue`, `POST /rooms`, a `101` WebSocket
upgrade with `Origin: https://www.fyelan.com`, a `403` for a foreign origin, a two-player round in
the compose network, and **a container restart restoring a room with its attempt history**
(`persistence: /data/fyelan.db (1 room(s) restored)`).

Checked again on 2026-12-06 after the M1-3 deploy, on `f6a88d0c4a62`:

- `GET /rooms/<code>/board` → `{"code":…,"matches":0,"players":[]}`, `404` for `00000`, `/healthz`
  still `ok` afterwards;
- a real two-client match played to `max_attempts` over `wss://play.fyelan.com` → the board then
  reports `matches: 1` with both players at `played: 1`, and `?minMatches=2` hides them;
- the recreate kept the volume: the log says `1 room(s) restored`;
- `https://www.fyelan.com/r/<code>` serves the new page (the `Board` card) — check with `curl -sSL`,
  see P33.

Checked again on 2026-12-27 after the first automatic deploy (the D66 merge, image `2e9d59b38d56`):

- the Image workflow built, containment-checked, smoke-tested and pushed the image, and its `deploy`
  job then SSHed to the VM, pointed `GAME_IMAGE` at the new tag and recreated `game`, `sandbox` and
  `caddy` — every step green, no manual step on the host (§11 is now wired);
- `GET https://play.fyelan.com/healthz` → `{"ok":true,"rooms":1,"maxRooms":200,…}` — the run carries
  M1-4, which no earlier image did;
- `/catalogue` lists both `gomoku` and `mastermind` and `POST /rooms {"gameId":"gomoku"}` answers a
  code, so the room games in the image are current;
- a Worker deployment followed the same push (Cloudflare's Git integration, created 12:27:46Z), so
  the site (and the `engine-contract-6` prompt the Studio compiles against) shipped with it;
  `/api/play/config` → 200;
- later the same day the `SESSION_VERIFY_URL` fix (P39) went out through the same pipeline: the
  running container now reports `https://www.fyelan.com/api/session` — the apex it had before
  answers `301` to www and Node's `fetch` drops the `Cookie` header on that redirect.

Local loop: `npm test` → **731 tests pass** (~29 s; `tests/promptplay-design-page.test.js` is the slow file), `npm run ab:codegen` (live model A/B, writes nothing), `npm run play -- --demo`, `npm run game`,
`npm run smoke:worker`, `./scripts/vm.sh status|start|stop|ssh`. `node v26.14.0`.

Not runnable on this machine by design (P8): the image build, L5 inside the container, L6. They run
in `.github/workflows/image.yml`. The local substitute for L6 is
`node scripts/smoke-container.js <url>` against `npm run game`, which passes.

CI runs on every push: `Tests` (`npm test` + the demo match) and `Image` (build → L5 → negative
control → L6 → push to GHCR → `deploy` on `main`). Both are green on `main`.

## 3. Decisions

Each row records the choice **and the consequence** — the consequence is what future work has
to respect.

| # | Decision | Consequence (what must stay true) |
| --- | --- | --- |
| D1 | The game runtime is a **separate portable Node container**, not Cloudflare Durable Objects. | No DO / KV / R2 / Queues for room state. Rooms live in memory + snapshots. The Worker never implements game logic. |
| D2 | The runtime may depend on exactly **three external contracts**: `SESSION_VERIFY_URL`, `DATABASE_URL`, `PUBLIC_ORIGIN`. | Never `import` a cloud SDK. Migration to another host is an env-var change. |
| D3 | A game is a **directory** (`manifest.json` + `engine.js` + `ui.json`), not code inside the server. | Adding a game must not require editing `game/server.js`, a migration, or a redeploy of the transport. |
| D4 | `engine.view(state, viewerId)` is the **only** place that redacts server-only state. | The secret never crosses the wire. Any new field is safe by default. L2 asserts this. |
| D5 | Isolation is **tiered**: built-in (in-process) → declarative JSON (in-process) → authored/LLM code (own hardened container). | The Vultre hardening set is used for tier 3 only; do not pay container startup for trusted games. |
| D6 | Time is **injected**: `tick(room, now)`, `applyMove(state, { …, now })`, seeded `rng`. | No `Date.now()` / `Math.random()` inside rules or room code. Tests assert time jumps instead of sleeping. |
| D7 | A match is **bounded**: win, `maxAttempts` (10), or `matchSeconds` (300); then `rematchSeconds` (5) auto-starts the next one. | There is no unbounded match. Manual reset does not exist. |
| D8 | Identity is a server-issued **`playerId` + `token`**, never the display name. | A move is attributed by socket. Reconnect with the token resumes attempts and wins. |
| D9 | Presence: `online → disconnected` (grace 30 s, state kept) `→ left`; host passes to the earliest-joined online player; empty room dies after `ROOM_TTL` (30 min). | Disconnecting is not leaving. The player list shows disconnected players. |
| D10 | Transport is **one WebSocket with JSON frames** (`ws@8`, the only runtime dependency added so far), client is a reducer keyed by `version`. | Adds a dependency. Frames are capped (2 KB) and rate-limited (5 moves/s). SSE stays the fallback if `ws` becomes a problem. |
| D11 | First game mode is **race** (same secret, first to finish wins); `Room.mode` exists for turn-based later. | Do not hard-code race semantics into transport or presence. |
| D12 | Runtime storage starts as **SQLite behind `store.js`**. | Nothing outside `store.js` may know the DB engine. Postgres later is a driver swap. |
| D13 | Container images are built **in GitHub Actions and pushed to GHCR**; the dev machine never runs Docker. | `docker/Dockerfile` must build on `ubuntu-latest` with no host-specific steps. L5/L6 run in CI. |
| D14 | Guests may play (anonymous token); an account only adds persistence. | Joining must never require the auth API to be reachable. |
| D15 | The image builds from **`game/package.json`** (only `ws`), not the root package. | Two lockfiles exist; the `ws` version must match the root one, and `tests/workflow.test.js` fails if it drifts. The runtime never ships `better-auth`. |
| D16 | The GHCR package is **public** so the VM can pull without credentials. *(Temporary — revisit before launch.)* | The image holds no secrets and the runtime refuses credential-looking env vars. The improvement is a private package plus a `read:packages` token on the server; tracked in §7. |
| D17 | `ALLOWED_ORIGINS` lists **where the pages live** (`fyelan.com`), not where the runtime lives. | A browser on `fyelan.com` sends `Origin: https://fyelan.com` to `play.fyelan.com`. Listing only the runtime host rejects every real client (P24). `tests/workflow.test.js` guards the compose file. |
| D18 | Built-in **fallback** games are packaged, pure and **browser-hosted** (`host: "browser"`, `runtime: "browser-1"`), listed in `scripts/games/catalog.js`; server room games keep `runtime: 1`. | A new browser game = a package under `scripts/games/<id>/` (manifest + pure `step(dt, rng)` engine + `mount()`) plus one catalogue entry — never an edit to shared code. These are what `/play` can still offer when the docker runtime and the LLM are down. `tests/game-catalog.test.js` keeps the catalogue and each engine's manifest from drifting. |
| D19 | A **turn-based** room game keeps turn order inside its engine; the room stays game-agnostic. Mastermind-only manifest fields (`config.slots/colors`, `limits.maxAttempts`) are **optional** in `game/registry.js`. | Adding Gomoku touched no transport or room code — only the manifest validation was relaxed. An engine's `summary()` must still return `players[].attempts` (possibly `[]`) because `room.recordMatchEnd` reads it. |
| D20 | The **scoreboard standard** is one shape for every game: `{ matches, players: [{ id, name, wins, played, winRate }] }`, in `scripts/scoreboard.js`. | Solo persists it in `localStorage` (`fyelan:score:<game>`); the room's `GET /rooms/<code>/board` already returns it (keyed `playerId`) and the client normalises it via `scoreboard.fromRoomBoard`. A future account profile aggregates by the same fields — do not invent a per-game result shape. |
| D21 | A **player profile** (nickname, avatar from a built-in locker, signature, per-game record) is account data in D1. Early access **reports results from the browser** to `/api/profile/results` (`game_results`, `client_id` de-dupes retries); a win rate counts decided games only, and dino records as `run` (a score game) so it cannot drag the rate down. | Server-verified room results (M1-5) replace the *writer* later; the reader, table shape and page do not change. The pure parts are guarded by `tests/avatars.test.js` and `tests/profile-client.test.js`. |
| D22 | A **Code Breaker round is decided by fewest attempts**, not by who solved first. It settles only when every seated player has solved or spent all attempts (or the deadline passes); the winner is the fewest-attempt solver, and a tie on attempts goes to the earliest solve. | Cracking the code locks that player out but does **not** end the round, so a slower-but-tidier solver can still win. Single winner keeps the DB/history/leaderboard shape unchanged; `tests/game-match.test.js` covers fewest-attempt, tie, lock and deadline cases. The room page also gained synthesized SFX (`scripts/game-audio.js`) and a win animation on `.room-result`. |
| D23 | The design page's model is a **swappable provider behind a fallback chain** (`promptplay/llm.js`): `resolve` picks the first `available` provider, else the stub; `withFallback` degrades a provider that throws at call time to the stub. The stub is deterministic and is the tested baseline. | A provider only *proposes* field updates and *words* a response — a field's status and the confirm gate are decided by `promptplay/fields.js`/`loop.js`, never the provider (a stub or a live model alike). **The key never reaches the browser**: the design page calls `POST /api/design/llm` (`src/design-llm.js`), which holds `EVROC_LLM_API_KEY` and makes the OpenAI-compatible evroc call, returning only legal updates; the key is a secret, not a public `wrangler.jsonc` var. A missing key or any failure answers **503**, so `withFallback` degrades to the stub — 2b was a code change (the endpoint) plus a config change (the key). `tests/promptplay-llm.test.js` guards the gateway and `tests/design-llm.test.js` guards the endpoint (OpenAI contract, auth, validation, the 503 degrade). |
| D24 | A **content guardrail is a deterministic gate, not the model's discretion** (`promptplay/safety.js`): a proposed value is checked against curated categories (sex, religion, violence, hate, profanity, gambling, self-harm, PII, brand) and a blocked value never enters the spec. For a simple, single-player, family-facing game the categories are curated (high-specificity, word-boundary) so a false positive only costs a turn — the turn budget bounds a run of no-progress turns — and never breaks the design. | The gate sits in `loop.js` (the single choke point every update enters through), so it covers the stub *and* the live provider alike; a blocked value advances nothing (the field stays empty/red) and the loop returns a `reframe` response that the word hook words as a gentle, in-language redirect to the next field (D23's voice, not a hard stop). The model's `PERSONA.dont` also forbids proposing such content as a hint, but the gate — not the model — decides. `tests/promptplay-safety.test.js` guards the blocklist (hit + no false positive + PII patterns), and `tests/promptplay-loop.test.js`/`tests/design-llm.test.js` guard the reframe. |
| D25 | **Generation is a deterministic baseline behind a decided gate** (`promptplay/generate.js`): a *confirmed, all-green* spec (the `canGenerate` gate, mirrored from the loop's confirm) → a `browser-1` game package (`manifest` + a pure, bounded, seeded engine + a declarative `ui`), and the package's validity is decided by `validatePackage`, **never self-reported** by the generator. | The discipline is the same as the design layer: the model/producer only *proposes*, the deterministic validators decide. `validatePackage` proves "pure and bounded" by *running* the engine (a bounded match ends within `matchSeconds`; two runs from a seeded `rng` are identical — D6/D7), not by scanning it (P23). A generated package is honestly labeled `kind: "baseline"` (the runnable baseline a confirmed design yields on its own, the stub-provider analog), not claimed finished; the live provider specializes the mechanic later, exactly as the design's live provider specializes a field the stub only defaults. A not-complete or a red design is **refused**, so a producer cannot turn a red into a game. "Where it runs" (D18 static assets vs the §5 tier-3 container) is a separate, later concern that needs the 6b catalogue/sandbox — the package shape is the fork-robust common ground. **Wiring (the confirmed hand-off):** the page (`scripts/promptplay-design.js`) calls `POST /api/design/generate` (`src/design-generate.js`, login-gated D14) on `confirmed`; the endpoint returns the package's *data* (manifest + ui) and degrades to 503 so the client falls back to the local generator (the same withFallback pattern as D23). Because a package's *engine is code*, it cannot cross a JSON boundary — so the engine is never transmitted: the client rebuilds it locally (the deterministic generator is in the page) or runs it in a container later (②/6b), and server + client agree because they run the same pure generator. `tests/promptplay-generate.test.js` guards the gate, the confirm-gate mirror, the pure/bounded run, and the drift/status refusals; `tests/design-generate.test.js` guards the endpoint (auth, 400/422/503, the data-only 200, idempotency). |
| D26 | **The conversation is one `turn` (updates + reply), and the live provider is chosen by a probe, not a key.** The design page asks `GET /api/design/llm` once (`{ available, reason }`; 401 for a guest) and upgrades from the deterministic provider to the live one; the key never reaches the browser (D23). A turn carries the spec, the remaining fields, the last 12 chat lines and the detected language, and returns `{ updates, reply }` in one call — so the model can answer "do you know Klotski / 华容道?" and fill several fields at once instead of asking one question per turn. | The reply is display-only: `promptplay/fields.js` decides every status and `loop.js` decides the gate. A `reframe` (D24) always discards the model's reply, so a blocked topic is never echoed. A failed live call degrades to the deterministic provider for the rest of the session (`withFallback`'s `onError`), and an unparseable turn answers 503 rather than guessing. The deterministic path is no longer a form-filler: `promptplay/knowledge.js` recognises classic games (Tetris/俄罗斯方块, Klotski/华容道, Sudoku/数独, Snake, 2048, Minesweeper, Breakout) and fills a whole preset in the user's language; `promptplay/phrases.js` localises its wording (en/sv/no/zh-CN, guarded against drift with `scripts/i18n.js`). Guards: `tests/design-llm.test.js` (GET, turn, fenced JSON, reply cap), `tests/promptplay-llm.test.js` (turn, onError), `tests/promptplay-knowledge.test.js`, `tests/promptplay-phrases.test.js`, and `tests/promptplay-design-page.test.js` (the page end to end — the test that would have caught the `win is not defined` boot regression). **Known gap:** the deterministic content blocklist (`promptplay/safety.js`) is still English-only, so a Chinese value is not blocked by the gate yet (the model's `PERSONA.dont` is the only hint there); localising the blocklist is the next guardrail step. |
| D27 | **A producer writes leaf paths, never a parent object.** `promptplay/schema.js` declares `writes` per checklist field and exports `WRITABLE_PATHS` (path → value type). `src/design-llm.js` accepts only those paths, with the matching type; `feasibility` is read-only (the rubric decides), and parent paths (`rules`, `presentation`, `limits`) are rejected. | The old root allowlist would have let `"rules": {...}` replace `mechanic`/`howToPlay`/`scoring` in one update — silent data loss dressed as a field write. The leaf list is also what the prompt enumerates, so the model is told exactly where each answer goes (`rules.win` and `rules.lose`, not `rules`). Guards: `tests/promptplay-schema.test.js` (the table, `feasibility` read-only) and `tests/design-llm.test.js` (a parent object and an invented path are dropped). |
| D28 | **A generated game is played, not just announced, and knowledge is answered before it is acted on.** `promptplay/generate.js` dispatches on `rules.mechanicKind`: Klotski (`sliding-blocks`, a 4×5 slide puzzle whose 2×2 block must reach the exit) and falling blocks (`falling-blocks`, 10×20, rotate/move/soft-drop, row clears, top-out) are real engines; anything else keeps the generic tap baseline. Every engine keeps the same `browser-1` surface and the D6/D7 discipline (pure verbs, a bounded clock, deterministic from a seeded rng), so `validatePackage` still decides validity by running it. `manifest.mechanic` tells the page which it got: a real engine says "playable now" and mounts a grid board; the tap baseline keeps the honest "baseline" wording. **Knowledge is answered before it is acted on:** a message that only asks about a game ("do you know Klotski?") gets an answer plus "shall I design it?", and nothing is written to the spec until the user says yes (`session.pendingGame`); only an explicit request ("make me a Klotski game") fills the preset in one turn. | The user's two complaints were exactly these: a game that only incremented a number, and a question that was answered by filling sixteen fields. A dedicated engine is a real game (the Klotski board moves and the king can reach the exit; the falling board spawns, rotates, drops and clears rows) while the pure/ bounded/ seeded contract is unchanged, so the same validator still guards it. Guards: `tests/promptplay-engines.test.js` (slide/win/illegal move, falling spawn/move/rotate/top-out, bounded, deterministic), `tests/promptplay-llm.test.js` (answer-then-ask, yes fills, explicit request), `tests/promptplay-design-page.test.js` (30-cell Klotski / 200-cell falling board, a click slides a block, one frame paints a falling piece). |
| D29 | **A question never writes a field — enforced, not only prompted.** `src/design-llm.js` applies `knowledge.isQuestion`/`designIntent` (the same UMD rules the deterministic provider uses) to the `turn` hook: when a message only asks about games — a specific one, a general "what games do you know?", or a bare game name — without asking to build it, the model's `updates` are discarded and only its reply is returned. The legacy single-field `extract` hook bars an actual question too, while a bare game name remains a valid field value there. | The system prompt already told the model to answer first; a model can ignore it, and before this gate an ignored instruction would have filled the checklist from a question. The deterministic provider had the same gap for a general question ("what games do you know?" was stored as the game's name), so both paths now share one rule: a question is answered, never written. `replyOnly` on a general answer also stops the page from appending a next-step nudge right after it. Guards: `tests/design-llm.test.js` (a specific, a bare-name and a general question all drop updates; an explicit request passes), `tests/promptplay-llm.test.js` (the general question lists the known games and writes nothing), `tests/promptplay-design-page.test.js` (the chat lists the games, the checklist stays at 3/16, and no "name noted" line). |
| D30 | **A generated game is editable, and a fix is a regeneration.** The play area has an “Edit the design” control; it calls the mount handle's `stop()`, removes the play section and returns the loop to `wait`. Sending a message while a game is mounted does the same automatically. Every checklist row is an inline editor (click its label): a single-write field takes its scalar value, a composite field (`winlose`/`screens`/`sound`) takes a keyed JSON object; the edit goes through `loop.step`, so the content gate and the validators still decide. Confirm then regenerates and mounts a fresh board; the confirm button is disabled while a game is mounted. | Before this there was no way back: the confirm gate only re-ran generation, the engine mounted once (`mounted` guard), and a second mount would have leaked a second requestAnimationFrame loop and a second document key listener. The engines now return `stop()` from `mount`, the page owns the mount handle, and a re-generation tears the old board down before mounting the new one. Guards: `tests/promptplay-design-page.test.js` (edit the name inline and regenerate; the edit button returns to the design and remounts; confirm is disabled while playing). |
| D31 | **The live prompt carries the curated catalogue and a guidance policy.** `buildTurnPrompt` includes the seven known games (name, `mechanicKind`, aliases incl. Chinese, one-line summary) from `promptplay/knowledge.js`, tells the model to recommend only those and which two have a playable engine today, and gives a conversation policy: answer first, at most one follow-up question, offer 2–3 concrete directions, fill every supported field in one pass, then name the single most important remaining field, never ask for a green field. The question gate (D29) still drops `updates` on a question, so guidance is reply-only. | The model had no idea which games the product actually supports: it could invent one, or answer "what games do you know" with nothing concrete. The catalogue is generated from the same table the deterministic provider uses, so the two paths agree and neither drifts. The remaining fields are sent as readable lines instead of raw JSON, so "what next?" has a concrete answer. Guards: `tests/design-llm.test.js` (the catalogue, the one-question policy and the readable remaining fields are in the system prompt). |
| D32 | **The evroc model is a reasoning model: thinking is off by default, and the page shows which mode is active.** `src/design-llm.js` sends `chat_template_kwargs: { enable_thinking: false }` (a vLLM switch) so the model answers instead of spending its whole `max_tokens` on the `reasoning` field — with the 3.8k-char turn prompt at 700 tokens it returned `content: null`, the endpoint correctly answered 503, and the page silently ran the stub even though the key worked. If a provider ignores the switch and still finishes on `length` with empty content, the gateway retries once with double the budget (`EVROC_LLM_THINKING=on` re-enables reasoning). The page also shows a mode badge (`Online model` / `Local rules mode — …`) with the reason and a click-to-recheck, so a fallback is visible instead of looking like the model is dumb. | Verified end to end against evroc: the same prompt with thinking on returns `content: null` at 700 tokens; with thinking off it returns the JSON turn and the design endpoint answers 200. Guards: `tests/design-llm.test.js` (the switch is sent, a length-truncated answer retries once, `EVROC_LLM_THINKING=on` omits the switch), `tests/promptplay-design-page.test.js` (the badge shows live / no-key / sign-in reasons). |
| D33 | **A model's loose values are normalised to the spec's shapes, and a known game the user asked for fills the rest from the deterministic preset.** `normalizeUpdates` keeps the leaf-path/type allowlist, then coerces `game.type` to `single-player`, `game.input` to click/keyboard, `game.board` to `{layout,size}` (accepting `{rows,cols}`), drops an invalid scoring model / difficulty level, completes `presentation.intro/outro`, and never stores the engine id as `rules.mechanic` prose. When the message both names a catalogue game and asks to build it, the server merges `knowledge.preset` for every path the model left out, so the package gets the right engine even when the JSON is thin. | Real model output for 华容道 wrote `game.type: "sliding-blocks"`, `game.board: {rows:5, cols:4}` and `game.input: "swipe or click to slide"` — all wrong for the validators, which would have turned the design red. Normalising keeps the model's intent without letting a shape error become a red field; the merged preset is the same table the deterministic provider uses, so the two paths agree. The model's reply remains the voice; the page still shows the checklist and the confirm gate. Guards: `tests/design-llm.test.js` (the observed bad values are normalised; the known game's mechanicKind/board/etc. are filled). |
| D34 | **Clicks only make unambiguous moves; drags choose the direction — and a live reply is not followed by a second nudge.** The Klotski `tap` verb moves a block only when it has exactly one legal step, or when an empty cell has exactly one block that can enter it; otherwise the mount's pointer drag calls `move(state, id, dx, dy)`, so a newly opened gap is never guessed in the wrong direction. `confirmDesign` holds a `confirming` guard (a double click generates once), the page suppresses the deterministic nudge after a live reply (the model's reply is the guidance; the stub keeps its short ack + nudge), and the live `word` hook words the loop's intent instead of echoing its internal English (the `everything checks out` line). A bug report is answered deterministically on the server and the prompt forbids claiming an engine-code fix — the model cannot change generated engine code. | The transcript showed all of it: a click moving the “wrong way” (first-legal), a second nudge after every live answer, an English `everything checks out`, two generations from a double click, and a model claiming it fixed movement. The engine fix is real; the conversation fixes keep the live voice from fighting the deterministic scaffold. Guards: `tests/promptplay-engines.test.js` (ambiguous click = no move, drag direction honoured, empty-cell pull), `tests/promptplay-design-page.test.js` (double click generates once; a live reply has no extra nudge), `tests/design-llm.test.js` (the word prompt asks for the intent; a bug report never calls the model). |
| D35 | **A turn is two model calls, because it has two different jobs.** `src/design-llm.js` splits the old single `{"updates":…, "reply":…}` turn into `buildTurnExtractPrompt` (the *silent note-taker*: message → `{updates}`, JSON only, temperature 0.2, 400 tokens) and `buildTurnSpeechPrompt` (the *designer's voice*: the same context → plain text, temperature 0.7, 700 tokens). The voice is told what the note-taker just wrote — summarised to at most four checklist items plus "and N more", never a recited list of fourteen — so it can confirm a decision in its own words and invite a correction. One call failing no longer destroys the other: a prose-only extraction leaves the updates empty and the voice still answers; a failed voice leaves the reply empty and the page words the loop's response instead. Only when *both* fail (no key, model down, timeout) does the endpoint answer 503 and the client degrades to the stub. The reply cap rises 400 → 1200 characters and is now a backstop, not a contract. `guardrails()` also renders one `never <rule>` clause per rule, because the old `Never invent a field; skip a state; …` read as a command to skip a state. | The old turn asked one model to record and to converse inside one 700-token JSON budget, and `reply` came *last* in that object: a long reply truncated the JSON, `parseJson` could not balance the braces, and the whole turn answered 503 — so the page silently fell back to the stub. The product was therefore *rewarding* short, mechanical replies and punishing a real design discussion, which is the opposite of what a conversational designer needs. Two calls also let each job have its own temperature (precision for extraction, warmth for the voice) and stop a shape error in one from becoming an error in both. The user's own transcript showed the cost: replies of one sentence, a design decided without discussion. Guards: `tests/design-llm.test.js` (two calls with their own temperature/budget; the voice carries `changed`; a long reply is trimmed to 1200 *and* the field survives; an unparseable extraction still answers; 503 only when both fail; the two prompts split the jobs; the extraction retry and the thinking switch apply per call). |
| D36 | **A commitment to the agent's own suggestion is design intent, not a question.** `promptplay/knowledge.js` adds the commitment phrases (`按你说的`, `照你说的`, `听你的`, `照这个做`, `按这个来`, `go with that`, `sounds good, let's`) to `INTENT`, so `designIntent` — and therefore the D29 gate in both the live endpoint and the deterministic provider — recognises a decision phrased as agreement. | A live turn proved the gap: spark offered two directions, the user answered "那就按你说的做俄罗斯方块吧", and the D29 gate read it as a question *because a catalogue game was named and no imperative matched* — so the extraction was discarded, the preset never applied, and the checklist stayed empty while the agent cheerfully kept talking. The gate's job is to stop a question from writing, not to refuse a decision; agreeing with the agent's own advice is the most common way a user says yes. Guards: `tests/promptplay-llm.test.js` (the commitment fills the preset, while "俄罗斯方块怎么玩？" still writes nothing), `tests/design-llm.test.js` (the same pair through the live gate). |
| D37 | **Green is not the same as confirmed: the ledger records who decided what, and the gate needs both.** A new pure module `promptplay/ledger.js` keeps a per-field `{ state: missing \| proposed \| confirmed, source: user \| assistant \| preset \| default }` beside the spec (never inside it), and `promptplay/loop.js` records every applied path with its provenance: a value the user typed (`source: "user"`) or delegated ("Spark decides", `"default"`) is confirmed, a value the model wrote or a catalogue preset filled is `proposed` *for the five gate fields* (`concept`, `mechanic`, `winlose`, `board`, `difficulty`); everything cosmetic (theme, sound, screens, pacing, randomness, name, input, scoring) is delegated and confirmed, so the conversation does not become a form. The loop's confirm gate is now two facts: every field green (the validators, unchanged) **and** no gate field proposed. An all-green design with proposals returns `review-needed` instead of `confirm-offer`, `confirm`/`review` refuse it, and only a user `accept` event (or an inline edit) can confirm — the model cannot, whatever it returns. `stateOf` always reconciles with the validators, so a confirmed memory can never beat empty or red content, and a green field with no entry is conservative: proposed for the gate, confirmed otherwise. The endpoint reports `sources` per written path (`assistant` for the model's values, `preset` for the catalogue fill) and the stub does the same, so both paths agree. | The live transcript showed the failure exactly: one message ("那就按你说的做俄罗斯方块吧") filled fourteen fields, the checklist went 16/16, and the agent offered to generate while its own reply was still asking what the win condition should be — the user had not decided the win condition, the preset had. Before this, `GREEN` only meant "has valid content", so there was no way to tell a transcribed decision from an invented one, and `canGenerate` was satisfied by a design the agent wrote alone. The ledger is deliberately outside the spec: adding provenance inside it would have changed the generation contract and every field validator. Guards: `tests/promptplay-ledger.test.js` (proposals vs decisions, per-path provenance, delegation, half-written decisions, the ledger never beating the validators, accept/seal/summary), `tests/promptplay-loop.test.js` (the two-step gate, a self-written design still needs one step, a partial accept keeps the rest open), `tests/promptplay-design-page.test.js` (proposed rows and the accept button, generating needs the accept first), `tests/design-llm.test.js` (the endpoint's `sources`). |
| D38 | **The design is account data, so it is saved in D1 — one draft per user — and the "draft saved" line is now true.** `database/schema/0005_designs.sql` adds `designs (id, user_id UNIQUE, spec, ledger, phase, language, created_at, updated_at)`; `POST`/`GET /api/design/session` (`src/design-session.js`) is its only writer and reader: `GET` restores the draft (or `null`), `PUT` upserts it after validating the spec with the same `validateShape` the generator uses, capping the body at 64 KB and falling back to `wait` for an unknown phase. The page restores on load, saves debounced (600 ms, serialised so two PUTs cannot land out of order) after every turn/edit/accept, and `Save draft` saves synchronously before it reports anything. A guest (401), a deployment without the D1 binding (503) and an unreadable row are all "no draft": the page starts fresh and stays usable. | The design lived only in the tab: a refresh lost it, a different device could not see it, and the conclude line claimed a draft had been saved when nothing had been written anywhere. That made the "come back later" promise in the product's own copy false, and it blocked any honest design conversation longer than one sitting. A draft is account data, so it belongs next to the profile rather than in the Worker's memory (which does not survive a request anyway). Guards: `tests/design-session.test.js` (auth, no binding, an empty read, a round-trip including the ledger, the upsert, an invalid spec, an unknown phase, an oversized body, an unreadable row), `tests/promptplay-design-page.test.js` (save on demand, restore with proposals still open, a corrupt draft ignored, a dead endpoint not taking the page down). |
| D39 | **The next question is planned in design order, not checklist order.** A new pure module `promptplay/planner.js` decides *which* field to turn to: blockers first (red, then yellow), then **design order** — concept → mechanic → the mechanic's consequences (win/lose, board, input, difficulty, how-to-play) → scoring → pacing → name → cosmetics — with **prerequisites** (`board`/`input`/`rules`/`winlose`/`difficulty` need a mechanic, `scoring` needs win/lose) and, above all, a **soft rule set rather than a script**: it follows the thread the last turn opened (what that decision makes answerable next), and when nothing was decided it asks the still-open question *again* instead of switching topic — the earlier draft did the opposite and hopped to a new subject whenever a question went unanswered. Prerequisites gate what is worth *asking*, never what may be *written*: a user who answers the board before the mechanic is recorded exactly like an in-order answer, and the main line resumes afterwards. Only writable fields are candidates: `feasibility` is computed, so "let's work on feasibility" is never a question. The loop's `pickNudge` delegates to it, and the page lists the remaining fields to the model in the same order. `name` is deliberately late: a title labels a design, it does not start one. | The old `pickNudge` walked `FIELD_KEYS` priority, and `name` has priority 1 — so the agent's first question, every time, was "what is the game called?", before it had any idea what the game *was*. That is the form-filling feel, and it was hard-coded in the loop rather than a model failing. The same list went to the live model as `remaining`, in the same order, so the LLM was being told to ask for the title first too. Prerequisites matter for quality, not just tone: a board asked before the mechanic is a value the user has to redo. Guards: `tests/promptplay-planner.test.js` (concept first; design order; prerequisites; a red first; an unanswered question re-asked; the thread followed; an out-of-order answer honoured; a computed field never asked; nothing left → null; the loop's own nudge sequence), `tests/promptplay-eval.test.js` (eval 6: a user who jumps around is followed, not marched), `tests/promptplay-design-page.test.js` (the remaining list sent to the model is design-ordered). |
| D40 | **The agent has an offline evaluation, not only a transcript.** `tests/promptplay-eval.test.js` plays scripted conversations through the real loop, ledger and planner and asserts the five properties the product cares about: (1) it asks a valuable question and never one that is already green or computed; (2) a preset-filled design is a `review-needed`, never a `confirm-offer`; (3) only the user can open the gate, and the ledger keeps that decision across later turns; (4) the resulting spec is the catalogue game the user asked for, with no red blockers; (5) two hesitant turns decide nothing on the user's behalf and do not fake a decision. A "live" turn is replayed from its recorded shape (`knowledge.preset` + `sources: "preset"`, exactly what D33/D37 produce), so the live path is evaluable with no key and no network. | "Is the agent good?" could previously only be answered by reading a transcript, which is how five separate conversation defects (short replies, silent decisions, a question misread as a refusal, an unreachable draft claim, a title-first interview) survived a green suite. The evaluation makes each of those a regression test, and it runs in CI with the rest of `node --test`. Guards: the file itself — every scenario is an assertion about behaviour, not about wording. |
| D41 | **The design review: the checks no single field can make.** The win condition gains optional *numbers* — `rules.goal = { kind, target, perLevel, levels }` — because "collect 10 gems across 5 levels" cannot be checked from prose. A new pure module `promptplay/review.js` reads them and reports findings with a stable `id`: an unreachable target (`goalUnreachable`, a *block*), a target below what the design offers so players can miss some and still win (`goalSlack` — the user's own example), a numeric win with no number, a score win in a game with no scoring rule, a survive win with no clock, a collect win in a design that deliberately has no board. The page renders the findings under the checklist, says one line when the set changes, and sends them with the turn so the voice can mention one instead of forming its own opinion. The confirm gate is **unchanged**: a review is advice, never a blocker, and an unwinnable game is still generatable — the user just cannot say they were not told. `rules.goal` is one writable object (it has no checklist field of its own, so writing it cannot overwrite a neighbour), optional in `validateShape` so a draft saved before it existed still restores, and the endpoint keeps only whole positive numbers — it never invents a target or a level count. | A green checklist says every field is valid; it says nothing about whether the design *holds together*, which is exactly what the user asked the agent to notice. The old code could not even try: `rules.win` is prose, and a "review" over prose would be a guess dressed as analysis. Structure was the prerequisite, so the numbers came first and the rules stayed arithmetic — no model, no judgement, no false confidence. Every finding is a pure function of the spec, so a test asserts it and the UI cannot show a concern the validators disagree with. Guards: `tests/promptplay-review.test.js` (no numbers → no lecture; the 5×3 vs 10 case; unreachable; single level; numbers without a kind; score/survive/collect contradictions; `available()`), `tests/promptplay-schema.test.js` (the block is optional and validated), `tests/design-llm.test.js` (normalisation drops what the user could not have said; the review travels to the voice, and is absent when empty), `tests/promptplay-design-page.test.js` (the list renders and the gate is unaffected). |
| D42 | **The design JSON is traced to the console, on purpose and unconditionally (PoC).** The page prints one line per event through `trace(label, payload)`: `ready` (the restored or empty design), `turn` (the message, the model's `updates` and `sources`, the reply, the whole spec, the ledger and the review), `edit`, `accept`, `review-fix`, `generate`. The Worker prints one *compact* line per turn (`[design-llm] turn: N update(s), M sourced, K reply chars`) so `wrangler tail` shows the same flow without dumping a spec into the log. A console that throws never breaks the page. | A proof of concept has to show what the agent actually produced; without this, every conversation defect (a reply that fell back to the stub, a proposal that was never accepted, a review that fired on stale numbers) had to be diagnosed through the UI. The label carries `[promptplay]` so the trace is filterable, and the payload is the real spec and ledger the validators read — not a summary that could drift. It is deliberately *not* behind a `?debug` flag: a flag nobody remembers to add never helps, and this is a PoC; when the product matures the trace becomes a flag or goes. Guards: `tests/promptplay-design-page.test.js` (the ready state and a turn are traced with the full spec, ledger and review). |
| D43 | **A review finding can be repaired where it is shown, and the win condition's numbers are edited with its sentence.** Three findings are pure arithmetic, so the page offers a deterministic repair button — `goalUnreachable` → "lower the target to N", `goalSlack` → "require all N", `goalNoNumber` → "use all N" — applied through the loop as `source: "user"`, so the validators and the ledger still decide. The `winlose` editor gains the three goal numbers (`target`, `perLevel`, `levels`) beside its sentence. Two more certain rules join the review: `clearWithoutBoard` (clearing a board the design says does not exist) and `surviveWithoutLose` (surviving when nothing can end the run — unwinnable, not merely hard). | A review that only describes a problem leaves the user to find the number, which in a demo is the moment the design-partner illusion breaks. The repair is a *button*, never automatic: the ledger has to keep recording the user's decision (D37), so a click is an edit, not a suggestion. Editing the numbers beside the sentence keeps one decision in one place instead of hiding half of it in JSON. Deliberately **not** done: making the planner target a review block — a block can sit on an already-green field, so "let's work on win/lose" would contradict the row's own status, and the stub would overwrite a decided value with the next sentence; the finding is announced, voiced and repairable instead. Guards: `tests/promptplay-review.test.js` (both new rules), `tests/promptplay-design-page.test.js` (the repair button fixes the number and the finding disappears; the numbers are editable beside the sentence and the review reacts). |
| D44 | **The design's numbers reach the engine: a stated goal is a real win condition, not advice.** `goalOf(spec)` reduces `rules.goal` to what a mechanic can honour, and `engineConfig` carries it into the state. The **generic baseline** wins the moment its own score reaches `target` (`collect`/`score`/`clear`; `time` scoring is excluded because a lower number is better there), and `survive` makes the clock running out the win. **Falling blocks** treats `clear N` as N rows cleared and honours `survive`; it does **not** map `collect` or `score` — a falling board has nothing to collect, and inventing a rule would be deciding for the user. With no goal there is no target, so the run simply ends as before. Both engines now carry `won` and `target` in their state and `summary`, matching the sliding-blocks engine that already exposed `won`. | The review could tell the user "you need 10, 15 exist" while the generated game ignored the number entirely: the design and the game disagreed, which is worse than a game with no goal at all. The mapping is deliberately narrow — only where the mechanic's own measure is unambiguous — because a generator that guesses a win condition is the same failure as a model that guesses a field. `dropOnce` also stops after a winning lock: spawning the next piece onto a finished run left an `over` state still holding an active piece. Guards: `tests/promptplay-generate.test.js` (a reachable target wins early; no goal invents nothing; surviving wins only when the design says survive and the clock ran out; `clear N` wins on the clearing lock; an unreachable target keeps playing). |

| D47 | **A build is a stored, content-addressed artifact — not a claim that generation happened.** `generatePackage` now also emits the engine as a standalone ESM module (`engineSource`): the design's manifest/config/constants are inlined and the engine's own functions are emitted verbatim via `Function.prototype.toString` with their closure names, so the module runs the same code outside the page. `promptplay/build.js` takes a confirmed spec and returns `{ buildId, specHash, status, manifest, ui, engineSource, report }`; the report is the acceptance gate — `validatePackage` plus a deterministic golden replay (fixed seed + input script → state hash) — and `buildId` is sha256(specHash + sourceHash + generatorVersion), so any change (design, code, generator) is a new build and retrying the same input is idempotent. `POST /api/builds` stores the build (D1 `0007_builds.sql`); `GET /api/builds/:id` returns metadata/report and `/code` the four files, owner-only until publication. The central guard is a test that imports the emitted module, validates it and compares its replay hash with the in-process engine — source drift is a red test, not a surprise. | The pipeline could already *generate*, but it could not *keep*: the engine was a closure that could not cross a JSON boundary, so there was no artifact to store, test, publish or fork. Emitting the module makes the build real without rewriting the engines; the golden hash makes "same behavior" checkable; content addressing makes retries and upgrades unambiguous and is what later lets a fork be compared with its parent. Deliberately not done yet: running the emitted code server-side (the Worker cannot eval; tier-3 sandbox is P2) and R2 storage (D1 rows are ~20 KB; a swap later). Guards: `tests/promptplay-build.test.js` (content-addressing, source import/validate/replay match, goal/pacing change the hash, files), `tests/design-build.test.js` (auth/400/422, store/idempotency, owner-only metadata/code, 405). |
| D48 | **Publishing freezes a tested build into an immutable artifact another client can fork.** `POST /api/artifacts` publishes a build only when the caller owns it and its status is `tested`; the artifact id is derived from (build, publisher), so republishing is idempotent and an upgrade is a new build + a new artifact. `GET /api/artifacts/:id` is public and returns the spec, manifest, ui, report and provenance (generator version + report); `/code` returns the four files; `/fork` copies the spec into the caller's draft with an empty ledger (the forker must confirm the decisions themselves, D37) and records `parent_artifact_id`; `/lineage` walks the parent chain (max 20). `0008_artifacts.sql` adds the table and the draft's parent link; `design-session` returns `parentArtifactId` so a restored fork says where it came from. The design page gets a minimal Publish action: build → require `tested` → publish, with sign-in/untested/failed outcomes stated honestly (the page never upgrades "built" to "tested"). | A build was private and mutable-in-spirit: no public id, no code download, no way for another client to take it and change it. The artifact makes "定型" concrete and keeps lineage: a fork is a new draft, an upgrade is a new build, and nothing published is ever edited. The empty-ledger fork is deliberate — inheriting the author's ownership would fake a decision. Guards: `tests/design-artifacts.test.js` (auth, idempotent publish, public read/code, fork + parent, lineage, failed/foreign builds, bad parent, 404/503), `tests/promptplay-design-page.test.js` (publish success, failed build not published, guest sign-in). |
| D55 | **The design brief: the background a game needs travels as data, and the implementation step may say "I don't understand".** `promptplay/brief.js` adds an optional `spec.brief` (audience, experience, non-goals, a sparse scale baseline `base`, the game's `conventions`, `acceptance`, `assumptions`, `openQuestions`, `quotes`, `remarks`) — derived deterministically where it can be (`baseFor` from the mechanic's knowledge entry plus overrides, `conventionsFor` from `promptplay/knowledge.js`, `acceptanceFor` from the decided fields) and labelled where it is inferred (assumptions carry confidence/basis/confirmed; remarks carry source/kind/patch/resolved; the model never confirms its own). `promptplay/knowledge.js` gains each classic game's `base` and bilingual `conventions` (a Sudoku's 3×3 boxes, a Klotski's 4×5 board and pieces) and the preset carries the conventions; `promptplay/generate.js` derives `config.look` + `config.board.groups` (engine-contract-3) and the built-in Sudoku draws the 3×3 grouping. The design turn keeps two channels apart: facts in `updates`, guesses in `assumptions` (never as field values), notes that fit no field in `remarks`; a size refinement ("too big / a bit smaller") is a sparse `brief.base` override, with the numbers named in the reply and counted as progress. The confirm self-check reports open brief items and a second press keeps them (the same gate as D37/D45); the transcript is stored with the project (`designs.transcript`, migration 0012) and sent — bounded — to the compiler as context beside the normative brief. `promptplay/contract.js` adds a restatement gate: the model answers understood/not-understood in JSON, must cover every acceptance id, and a question or conflict returns 409 `needs_clarification` with no build — the page puts the questions back into the design conversation as implementation remarks and open questions. | A live transcript showed the cost of a sparse JSON: a user saying "too big, a little smaller" reached an implementation model with no number to shrink, a Sudoku came back without its 3×3 boxes grouped, and a Klotski restatement was "a grid with some pieces" because the live catalogue line carried only the summary. The brief is the contract the sixteen validators cannot be: the checklist stays the gate, nothing in the brief can turn a field green, and the model still only proposes. Guards: `tests/promptplay-brief.test.js` (base/conventions/acceptance/compose/assumptions/remarks/quotes), `tests/promptplay-knowledge.test.js`, `tests/promptplay-schema.test.js` (brief optional + validated), `tests/promptplay-generate.test.js` + `tests/promptplay-engines.test.js` (look/groups + the 3×3 draw), `tests/design-llm.test.js` (the two channels + prompt rules + clamping), `tests/promptplay-llm.test.js` (preset conventions, numeric refinement, assumption/remark), `tests/promptplay-loop.test.js` + `tests/promptplay-eval.test.js` (eval 7–10), `tests/design-session.test.js` + `tests/design-projects.test.js` (transcript), `tests/design-compile.test.js` (brief/conversation/restatement + the 409 gate), `tests/promptplay-design-page.test.js` (brief self-check, 409 bounce, numeric refine, transcript restore), `tests/i18n.test.js` (six new strings in four languages). |
| D59 | **The contract teaches a static DOM, a cell game has real verbs, and the sandbox actually mounts the engine (`engine-contract-4`).** The findings are in `docs/codegen-quality-findings.md`: the reference shape rebuilt its whole DOM every animation frame (and a recorded model engine copied it), `place/erase/withDifficulty` were not in the contract so a Sudoku's core move lived untested inside `mount`, and the canonical replay never called `mount`. Now: the reference `mount` builds its nodes once and the frame loop only updates text; the contract requires `place(state, value)`, `erase(state)` and `withDifficulty(state, level)` for cell games and `replayCompiled` exercises them when present (tap-only engines replay unchanged); the contract text states the DOM rule ("never clear and re-create inside requestAnimationFrame; the sandbox rejects a mount whose rendered nodes are replaced between frames") and raises the guide to ~450 lines; `promptplay/recipes.js` adds per-mechanic build notes (layout / interaction / rendering) to the codegen prompt as `buildNotes`; `promptplay/mountsmoke.js` mounts the engine in a tiny fake DOM (checks: `mount` returns `{getState, restart, stop}`, frames do not throw, the node rendered after the first frame is still attached three frames later, `stop()` ends the loop; reports whether a click changed anything) and the sandbox's validate mode merges its errors into the report (`result.mount` carries the stats). `scripts/inspect-builds.js` (`npm run inspect:builds`) dumps builds + prompt + trace + a static analysis. | The user's report: a very simple Sudoku came back badly designed. The old reference taught the bug, the contract could not express the move, and the sandbox could not see the game. Guard: `tests/promptplay-mountsmoke.test.js` (static engine passes, per-frame rebuild rejected, stop() that does not stop rejected, the reference passes), `tests/sandbox.test.js` (the real sandbox rejects a rebuilding engine), `tests/promptplay-recipes.test.js` (cell verbs in the replay, build notes, inspector analysis), `tests/design-compile.test.js` (localValidate mirrors the smoke and the build notes reach the model), `tests/fixtures/snake-compiled.mjs` (its mount became static; its recorded replay hash is unchanged). |
| D60 | **The code agent is a small loop: plan → write → validate → self-review → repair.** `promptplay/contract.js` adds `buildPlanPrompt`/`parsePlan` (layout, state, interactions, rendering, acceptancePlan, risks) and `buildReviewPrompt`/`parseReview` (`{pass, findings:[{severity, acceptanceId, issue, fix}]}`). `src/design-compile.js` runs the plan call after the restatement (unless `planEngine` is an injected test seam, `complete()` with `thinking:false`, 900 tokens), passes `plan` to the codegen prompt, and after a validation-passing engine runs the review call (800 tokens, `thinking:false`): a `pass:false` review with `block` findings sends the engine back to the writer with the findings as errors (still bounded by `MAX_ATTEMPTS=3`), a passing review or warnings-only is accepted. Plan and review are stored in the trace and `report.compile`, shown in the Code tab's "How this build was made" summary, and the SSE-style stage stream gains `planning`/`planned`/`reviewing`/`reviewed` (+ `repair`). `EVROC_CODEGEN_LOOP=off` returns to the one-shot restate → write → validate loop. | The user asked whether the code agent should become a loop that splits work and reviews it. Plan-before-code and review-before-accept are the two checks a person would add; both are one short JSON call and both fail soft (a skipped plan or unreadable review accepts the build as before). Guards: `tests/design-compile.test.js` ("the build loop plans, writes, self-reviews and repairs a failing review", "`EVROC_CODEGEN_LOOP=off` keeps the original loop"), `tests/promptplay-recipes.test.js` (plan/review prompt shapes + parse), `tests/promptplay-design-page.test.js` (plan + review in the Code tab trace), `tests/i18n.test.js`. |
| D66 | **`engine-contract-6`: the engine binds the frame's chrome instead of building its own, and `restart()` is now a tested promise.** `promptplay/contract.js` bumps to `engine-contract-6`: the host document is the fixed shell (`#pp-shell`, `#pp-top` with `#pp-difficulty`/`#pp-hud` > `#game-score`, the `#game-surface` stage, `#pp-footer` with `#pp-status`/`#pp-controls` > `#game-restart`, the `#pp-overlay` card) and `mount(doc, win, labels, ui)` must bind it with `const view = ui.shell({ doc, labels, levels, value, onChange, onRestart })`, append only its board to `view.stage`, write the HUD through `view.hud.set(...)` and the win/lose state through `view.setResult(...)`/`view.hideResult()`; `restart()` must reset to a fresh RUNNING state, hide the card and re-arm the frame loop. Both reference engines (the tap shape and `REFERENCE_CELL_ENGINE`) are rewritten on `ui.shell`, `promptplay/recipes.js` renders all three mechanics' layouts through it (the difficulty bar now lives in the top bar, the pad's root goes into the grid root), and `buildReviewPrompt` makes a duplicated chrome, a non-frame `getElementById` and a dead restart/loop block findings. The sandbox enforces it: `promptplay/mountsmoke.js` fast-forwards a real match on one monotonic clock at 50 ms a frame (the budget is the design's own `maxSeconds * 20` frames, capped at 20 000 — a 15-minute match is ~55 ms, where a flat 6000-frame cap stopped at 300 s and let a long match's dead restart through), then calls `restart()` and reports `restart_not_resetting` (the finished state survived, or the card is still open) and `loop_not_rearmed` (an engine that had a loop has none after restart); `promptplay/uichecks.js` reports `ui_shell_missing` when a difficulty control is not inside `#pp-difficulty`; all three codes live in `promptplay/errcodes.js`. `scripts/inspect-builds.js` reads its per-frame-rebuild signals from each helper's own brace-matched body, so the built-in engines (a static `loop()` followed by `mount()`'s `createElement`) are no longer flagged by the advisory analysis. | A recorded build could pass every check while showing two top bars, a HUD the frame had already drawn, and a restart button that reset the state but left a finished loop dead — the engine was fighting the shell for chrome and the player got a frozen board after "Play again". Making the shell the only chrome and running the match out before `restart()` turns both into coded failures instead of a review opinion. The mount smoke keeps accepting an engine that never touches `ui` (the legacy three ids still exist, and `makeDocument()` builds the Option-A shell so `resolveChrome` reads it exactly as in production) — a click-only engine with no frame loop is not asked to re-arm one. Guards: `tests/promptplay-mountsmoke.test.js` (the reference shape passes; a restart that leaves `over` fails `restart_not_resetting`; a restart that does not re-request a frame fails `loop_not_rearmed`; a 900-second match is still run out; the contract version is 6), `tests/promptplay-shell.test.js` (a difficulty bar inside the stage fails `ui_shell_missing`), `tests/sandbox.test.js` (the reference cell engine validates with no codes; a real child process returns `restart_not_resetting`, `loop_not_rearmed` and `ui_shell_missing` for the three broken shapes), `tests/promptplay-build.test.js` (the inspector flags no built-in engine as a per-frame rebuild), `tests/promptplay-recipes.test.js` (the contract text and the reference cell engine), `tests/fixtures/snake-compiled.mjs` (`restart()` re-arms the loop). |
| D65 | **Gomoku's settings live on the room, not on the connection, and the board is still a rectangle with holes.** `games/gomoku/shapes.js` holds 28 named masks (up to 23×23); the engine keeps a flat `rows*cols` board where a hole is `BLOCKED = -1`, so no line can cross it and the page keeps one CSS grid. `room.config` is seeded from the manifest, `room.updateConfig` is host-only and refused while a match runs (`no_settings` for an engine without `normaliseConfig`), `room.rematch` deals the next match at once instead of after `rematchSeconds`, and `/catalogue` exposes `engine.options()` (null for games with nothing to configure). The page keys its gomoku panel on `snapshot.gameId`, not on `match`, so the picker and the rematch button show between matches. | Settings must outlive a connection — a host who reloads or rejoins is still the host, and the room is the state that survives both — and must be refused while a match runs, or the board would change size under a game in progress. `rematch` exists because a room of friends should not wait out `limits.rematchSeconds`; the scheduler still deals the next match when nobody asks. A hole is a sentinel (`-1`) in the flat board rather than a second data structure, so no line crosses it and the page keeps one CSS grid. A game with nothing to configure answers `no_settings` and a `null` `options`, so Mastermind needed no special case in the transport. Deliberately not done: per-player settings, a settings vote, and a shape picker for the browser solo game. Guards: `tests/game-gomoku-shapes.test.js`, `tests/game-gomoku.test.js`, `tests/game-presence.test.js`, `tests/game-server.test.js`, `tests/room-page.test.js`, `tests/i18n.test.js`. |
| D64 | **The frame owns the chrome, and the ui kit gains a shell adapter (uikit 2.0.0).** `scripts/game-frame.js` renders a fixed shell — `#pp-shell` with `#pp-top` (`#pp-difficulty` slot and `#pp-hud` slot holding `#game-score`), the `#game-surface` stage, `#pp-footer` (`#pp-status` and `#pp-controls` holding `#game-restart`) and the win/lose overlay `#pp-overlay` (`#pp-overlay-title`, `#pp-overlay-detail`, `#pp-again`) — styled by `--pp-*` tokens that mirror `styles/main.css` in light and dark, and mirrors the page theme live (`documentElement[data-theme]`, a `MutationObserver` posting `theme` messages when it exists). `promptplay/uikit.js` adds `ui.hud` (the `#game-score` line from a values object), `ui.shell` (difficulty bar into `#pp-difficulty`, HUD, status, restart, `setResult`/`hideResult` for the overlay), `resolveChrome` (Option A reads the frame's nodes; Option B `buildRegions` constructs the identical structure, reusing existing `#game-surface`/`#game-score`/`#game-restart`, for cached/old frames and tests) and makes `ui.grid`/`ui.popover`/`ui.difficultyBar` read the tokens; the legacy three ids still exist, so older engines keep working. `promptplay/uichecks.js` and `promptplay/mountsmoke.js` share one `HOST_IDS` list that includes the chrome slots, the difficulty bar may live in the top bar (`#pp-difficulty`) instead of inside the stage, and the frame's labels come from `pp.play.*` keys in every locale. | An engine renders into the shell slots and never builds the top bar, HUD, footer or overlay itself. A new chrome id is added to the frame's `DOCUMENT`, the kit's `CHROME_IDS` and the shared `HOST_IDS` (pinned by `tests/promptplay-shell.test.js`); the `--pp-*` tokens in the frame must keep matching `styles/main.css` (drift test in `tests/game-frame.test.js`); the kit factory must stay serializable (`String(factory)()`) and every `pp.play.*` label must exist in all four language packs. |
| D63 | **The static DOM is not enough: the sandbox clicks the game and checks the other mechanics.** `promptplay/uichecks.js` exports `interact(ctx)`, run by the mount smoke after `run()` passed: on a `grid-deduction` board it clicks a given cell (the pad must stay hidden), an editable cell (the pad must open) and the pad digit (the cell text must become that digit), failing with `ui_cell_interaction_failed` and a message naming the wiring; `run()` requires a rendered board for `sliding-blocks` (at least the 20 cells of the 4×5 board) and `falling-blocks` (at least the 200 cells of the 10×20 well), and a non-empty `#game-score` after mount (`ui_score_missing`). `promptplay/mountsmoke.js` bubbles clicks with `target`/`currentTarget`, honours `stopPropagation()` and `onclick`, supports `[attr]`/`[attr="value"]` in `closest`/`matches` and gives nodes `querySelector`/`querySelectorAll`; `sandbox/runner.mjs` passes `interact: uichecks.interact` and wraps `validatePackage` so a pure verb using the mount-only `ui` is a structured `contract_invalid` with the generated line. `scripts/codegen-ab.js` (`npm run ab:codegen`) runs one spec twice through the real `handleDesignCompile` — loop on vs `EVROC_CODEGEN_LOOP=off` — with an in-memory DB stub so nothing is written; the live samples are in `docs/codegen-quality-findings.md`. | Engines must delegate clicks (an unwired `onCell`/`onDigit` now fails before review); a blank board or an empty falling-blocks score is rejected; a new mechanic gets a deterministic render/score obligation here rather than in prose. `ab:codegen` never touches `builds` or `compile_failures`, and both arms run the same sandbox checks. A click script that clicked real nodes and saw the game react also satisfies the contract's click-input check (`engine-contract-5`), so the generic probe does not click a second time (a script for another mechanic reports no failures without touching anything and is not coverage). Guards: `tests/promptplay-mountsmoke.test.js`, `tests/sandbox.test.js`. |
| D62 | **One host contract, one DOM, one pre-tested kit: the host is only the three legacy ids, the kit is `mount`'s 4th argument, and the deterministic checks live in the sandbox.** `promptplay/contract.js` states the document holds only `#game-surface`, `#game-score`, `#game-restart` and names the ui kit as `mount(doc, win, labels, ui)`'s 4th argument; `promptplay/mountsmoke.js` creates exactly those nodes (no `#game-status`), implements the DOM APIs generated engines use (`classList`, `dataset`, `offset*`, `getBoundingClientRect`, `getComputedStyle`, `parentElement`, `closest`/`matches`, `insertBefore`, `window.innerWidth/Height`), and records every `getElementById` so an unknown host id is `unknown_host_element`. `promptplay/uikit.js` ships `ui.grid` (thick box edges + shade), `ui.difficultyBar`, `ui.popover` (hidden by default), `ui.status`, `ui.rng`, `ui.shuffle`; `scripts/game-frame.js` serializes the factory into the iframe init message, `sandbox/runner.mjs` loads the same kit, and the pages load `/promptplay/uikit.js`. `promptplay/uichecks.js` runs deterministic convention checks right after mount (`unknown_host_element`, `ui_grid_missing`, `ui_difficulty_missing`, `ui_difficulty_not_on_top`, `ui_pad_missing`, `ui_popover_visible_initially`, `convention_group_border_missing`, `convention_group_shade_missing`); `REFERENCE_CELL_ENGINE` is in the contract, the review prompt must report every finding in one pass, and the attempt budget defaults to 4 (`EVROC_CODEGEN_MAX_ATTEMPTS`, max 6). | Browser and sandbox run the same kit, so the factory must stay self-contained (`String(factory)()`, no outer references). A new host id or DOM API is added to the contract, `mountsmoke.js` and the `HOST_IDS` list `uichecks.js` shares — never `#game-status`. A convention violation is a coded sandbox failure, not a review opinion. Guards: `tests/promptplay-mountsmoke.test.js`, `tests/sandbox.test.js`, `tests/promptplay-recipes.test.js`, `tests/game-frame.test.js`, `tests/design-compile.test.js`. |
| D61 | **Token budgets, truncation handling and error codes: a cut-off answer is a failure, and every failure names its code.** A `length` finish retries the codegen call at double the budget up to a cap (default 16000 tokens, cap 32000, `EVROC_CODEGEN_MAX_TOKENS` / `EVROC_CODEGEN_MAX_TOKENS_CAP`, timeout 180 s); helper JSON calls (restate/plan/review) use 4000 tokens with `reasoning_effort:"low"`, because the evroc gateway ignores `enable_thinking:false` (measured: 3326 reasoning chars vs 23 with low effort). Every size cap was raised (baseSource 120k chars, previous 80k, brief 12k, conversation 48k, `MAX_PROMPT_USER` 200k, `MAX_TRACE_RAW` 128k, `MAX_SOURCE_BYTES` 512 KB, sandbox child timeout 5 s) and `trace.attempts[]` carries `finishReason`, `usage` and `maxTokens`. `promptplay/errcodes.js` names the failure codes (`model_output_truncated`, `model_unavailable`, `sandbox_unavailable`, `contract_missing_function`, `contract_invalid`, `replay_failed`, `summary_failed`, `mount_smoke_failed`, `engine_not_deterministic`, `engine_import_failed`, `review_blocked`, `source_too_large`); the 422/503 body returns `code`, `attempts[]` carries per-attempt `code`/`failures`, the sandbox returns `codes`/`failures` with the failing verb and generated line, replays pure verbs twice to reject `Math.random`, and failed compiles are stored in `compile_failures` (0014) for `npm run inspect:builds -- --latest-failure`. | A truncated model answer is a failure with a code, never a silent `missing function`. New model calls report `finishReason`/`usage`; new failure paths use a code from `errcodes.js`; the sandbox must stay deterministic (two replays must agree). Guards: `tests/design-llm.test.js`, `tests/design-compile.test.js`, `tests/sandbox.test.js`, `tests/promptplay-recipes.test.js`, `tests/promptplay-design-page.test.js`. |
| D58 | **Waiting is visible and the builder's thinking is shown: an animated thinking line follows the compile's stages, code generation thinks by default, and uncertainties are recorded without stopping the build.** The Studio's `chat-typing` bubble is now a rotating mark + a label (CSS `pp-spin`, static under `prefers-reduced-motion`), shown for every long wait (a model turn, the "Spark decides" default, a compile, a refinement) and removed cleanly when the answer lands. `POST /api/design/compile` accepts `stream: true` (or an `accept: application/x-ndjson` header) and answers an NDJSON stream of stage events (`started`, `restating`, `restated`, `clarify`, `codegen`, `codegen-done`, `validating`, `validated`, `done`, `failed`) ending with the same `{status, body}` the JSON path returns; the plain JSON path is unchanged (a no-op emitter), and the page falls back to plain JSON when the response has no body stream. The page's `postStream` reads the lines and `setTypingLabel(stageLabel(event))` rewrites the bubble, so a 30 s build shows what it is doing instead of a silent wait. `src/design-llm.js` reads the model's reasoning (`reasoning_content` / `reasoning`, bounded), **code generation thinks by default** (`disableThinkingFor(env, codegen)`: the chat keeps thinking off, codegen is on unless `EVROC_LLM_THINKING=off` or `EVROC_CODEGEN_THINKING=off`), and a reasoning model that never answers gets one last call with thinking off before the build fails; the restatement call passes `thinking: false` and a 700-token budget. The default codegen budget is 8 000 tokens (room for reasoning + code). `contract.buildRestatePrompt` asks for a non-blocking `uncertainties` list (`{text, about}`) when the model understood; `parseRestatement` keeps it and `checkRestatement` ignores it (only `questions`/`conflicts`/missing acceptance ids block, D55), so an honest guess is shown with the trace ("It was unsure about") instead of failing the build. | The user asked to see the agent thinking instead of a silent wait, to see the generating model's reasoning and its uncertainty, and whether the code agent should loop. This unit makes the wait and the thinking visible; the loop itself is the separate `feature/codegen-loop` unit. Guards: `tests/design-compile.test.js` (NDJSON stages + result, uncertainties parse/verdict/prompt), `tests/design-llm.test.js` ("code generation thinks by default, reports its reasoning and falls back to thinking off"), `tests/promptplay-design-page.test.js` (thinking bubble with spinner + label, `stream: true` + NDJSON result), `tests/i18n.test.js` (ten new strings in four languages). |
| D57 | **Every build keeps its trace, and the compiler is told the whole conversation and every earlier revision.** `database/schema/0013_build_trace.sql` adds `builds.prompt_system`, `builds.prompt_user` and `builds.trace` (JSON: per-attempt raw answer / thinking / errors, the restatement, the instruction, notes, changes, spec diff, previous revisions). `src/design-compile.js` stores the successful attempt's prompt and a bounded trace, returns `trace` with the build (and with a 422/503 so a failed build is studiable too), and records `instruction`/`notes`/`specChanges` in `report.compile` so the next refinement's chain can read them back. A refinement now walks the stored `parentBuildId` chain (`previousRevisions`, oldest first) and derives `specChanges` with `contract.diffSpec(parent, current)` — the page never sent `changes`, so this is where the explicit change list finally comes from. `cleanTranscript` (src/design-draft.js) and `boundConversation` (promptplay/contract.js) now keep the **newest** lines instead of the oldest (P37), with larger caps (120 lines / 64 KB / 4 000 chars stored; 120 lines / 24 KB sent); `transcriptOf` matches; the Studio flushes `saveNow()` before `/api/design/compile` so the message that asked for the build is in the database when the server reads it. `GET /api/builds?designId=&all=1` lists a project's builds; `GET /api/builds/<id>/trace` (owner only) returns the prompt + trace; the Code tab shows "How this build was made" (restatement / changes / prompt toggle / thinking toggle / attempt errors) and the project's build history with a Trace button per build. | The user asked whether the generated code and its prompt are kept and said refinement seemed to lose earlier conversation. The code was kept (`builds.engine_source`) but the prompt, the model's thinking and the earlier asks were not; and both transcript caps dropped the newest line when the conversation got long. Guards: `tests/design-compile.test.js` (trace stored + returned, parent chain + spec diff in the prompt, contract newest-first + diffSpec), `tests/design-build.test.js` (trace owner-only, history list owner-only), `tests/design-session.test.js` (newest-first transcript), `tests/promptplay-design-page.test.js` (trace in the Code tab, build history + on-demand trace). |
| D56 | **Pending decisions are a clickable card, not a count in prose — and the ledger/loop stay the only authority.** The confirm self-check and the review used to announce numbers ("2 decisions are still my suggestion", "5 design points worth a look") while the things to decide lived in the Design tab; `promptplay/decisions.js` turns the same deterministic facts — the ledger's gate proposals, `brief.unresolved` (assumptions, remarks, questions) and the review findings with their deterministic `repairOf` — into flat items, each with explicit options: a checkbox to accept, "Let Spark decide" **with the concrete suggestion written on the button**, an edit link to the row's editor, or (for a build question) a jump back to the chat input. The page renders one card per pending set (refreshed in place, never duplicated, removed with "nothing left to decide" when empty); a click only produces the loop event the page already used (`accept`, or an `utterance` with `source: "user"`), recomputed from the current spec so a stale item cannot overwrite a later decision. Nothing in `decisions.js` can confirm anything: the validators, the ledger and the two-press self-check (D37/D45) are unchanged. The same unit fixes the composer: `autoGrow` read `scrollHeight` before resetting the height and wrote a border-box height without the border, so every keystroke shrank the box by 2px (P36); `.chat-bar` is `flex: none` and the chat log keeps a `min-height` floor. | The user's report: the chat kept saying "2 need confirming, 5 need attention" without showing what to confirm, and the bottom input got smaller and jittered while typing. The card is data-driven so the language switch re-words it, and the options are the same events the page already trusted — no new gate. `tests/promptplay-decisions.test.js` (items, suggestions, apply per option, stale-item safety, fingerprint), `tests/promptplay-design-page.test.js` (tick one row → only that field confirmed; brief assumption confirmed from the card; review repair applied from the card; card leaves when empty; autoGrow never shrinks), `tests/i18n.test.js` (15 new strings in four languages). |
| D54 | **The design page is a Studio: projects on the left, the conversation in the middle, the thing itself on the right.** `/account/studio` (linked from the profile) is a three-column workspace. The left column lists **projects**; each is one game requirement with its own conversation, checklist, generated build and code notes (`designs` loses its `UNIQUE(user_id)` index, gains `title`/`mechanic`; `builds` gains `design_id` — migration 0009). The middle column is the chat; the 16-item checklist and the review move into the right-hand **Design** tab, so the chat stays a chat. The right column is the canvas: **Preview** (the existing opaque-origin sandbox iframe), **Design**, and **Code** (the read-only listing). A passing compile switches the canvas to Preview; *Edit design* stops the frame and returns to Design; reopening a project restores its latest build through `GET /api/builds?designId=`. The collection is `GET/POST /api/designs` + `GET/PUT/DELETE /api/designs/<id>` (`src/design-projects.js`); `/api/design/session` stays as a one-release compatibility layer over the newest project, and the page falls back to it when `/api/designs` does not answer. A build's content address includes the project id when one is supplied, so two projects may hold the same design without sharing "the latest build"; deleting a project removes its unreferenced builds but keeps any build a published artifact points at. A guest sees a sign-in gate, and every API still answers 401. | The old page appended the generated game and the code listing as full-width sections below a two-panel form-like layout: the game existed, but the workspace did not. A three-column shell is the interaction people already know from ChatGPT/Claude Code — threads on the left, conversation in the middle, the artifact on the right — and it makes \"build it, play it, change it\" a loop that never leaves the page. Multi-project is the part the old data model could not express: one draft per user meant a second idea destroyed the first. The compatibility layer is deliberate: a cached page must keep working, and the page degrades to the draft endpoint when the new collection is not deployed yet. Guards: `tests/design-projects.test.js` (CRUD, ownership 404, cap, delete-vs-artifact, rename), `tests/design-session.test.js` (the legacy layer), `tests/design-compile.test.js` (project-scoped build id, foreign project 404), `tests/design-artifacts.test.js` (fork creates/reuses a project), `tests/promptplay-design-page.test.js` (project list/switch, preview restore, tab switch, guest gate), `tests/i18n.test.js` (the new page and keys). |

| D49 | **Generated code runs only in a sandbox service — the Worker never evals.** The game image now also carries `sandbox/`: `server.js` (token-auth `POST /run`, health), `execute.js` (writes the emitted module to a private temp dir, spawns a child with Node's permission model — `--permission --allow-fs-read=<tempdir>,<runner>` — a 64 MB heap, a hard 2.5 s timeout, capped stdout/stderr and a minimal env) and `runner.mjs` (imports the engine, replays the same fixed script as `promptplay/build.js`, prints one JSON line). The service runs as a second compose service from the same image, on an `internal: true` network shared with Caddy only, read-only root, tmpfs `/tmp`, cap-drop, non-root, memory/pids limits; Caddy routes `/sandbox/*` to it, and the Worker's `POST /api/runs` (login-gated) fetches a published artifact's `engine_source` and forwards it with `SANDBOX_TOKEN` (a secret set on both sides). The sandbox hash is compared with the build's golden replay hash, so the artifact that was tested is the code that runs. | The Worker cannot eval (D5), and running generated code inside the runtime container would hand it the runtime's network and database. A separate hardened service plus a process sandbox is the smallest honest step: it proves "the published artifact runs and behaves as tested" without pretending a per-run container exists. The script is deliberately the fixed replay; arbitrary inputs and a frame protocol come with the per-run container (P2b). The token is required, and a deployment without it answers 503 rather than running anything. Guards: `tests/sandbox.test.js` (hash matches the build, fs denied, timeout, oversized/empty, token/health/no-token), `tests/design-runs.test.js` (auth, exact forwarding, 502/503/504), `tests/workflow.test.js` (assets/context). |
| D53 | **The compiled model has no global spec: config carries the design constants, and a second game proves the path.** The first Snake live smoke failed on attempt 1 with `Cannot read properties of undefined (reading 'size')` — the model used `game.board.size`, but only `manifest`/`config` exist at runtime. `engineConfig` now includes `board {layout,size}`, `input`, `difficulty` and `pacing`; the contract (`engine-contract-2`) says there is no `spec`/`game`/`rules` global and lists the config fields. The same Snake spec then compiled in **one attempt** (10.4 s, 7397-byte source, canonical hash `fc27…`), and a recorded fixture test validates it through `validatePackage`, the canonical replay and the real sandbox. Reference engines ignore the extra config fields; old recorded builds keep their embedded config and remain valid. | The Sudoku smoke could hide a runtime-context gap because its model happened to hard-code the board; Snake exposed it. Putting the design constants in `config` is the smallest honest fix: the wrapper still owns the trusted metadata, and the model no longer guesses at globals. The fixture is a *recording*, not a hand-written engine: it proves the contract/sandbox accept a second mechanic and gives a regression target. Guards: `tests/promptplay-compiled-snake.test.js` (manifest/mechanic/config, contract, expected hash, real sandbox validate), the full suite; the page iframe focuses the frame on pointerdown/init so keyboard games receive keys. |

| D52 | **A refinement is a new build, not an edit of the old one: the user's report/notes and the compiled source go back to the compiler.** `POST /api/design/compile` accepts `{ base: { source, buildId }, instruction, notes }`; the prompt includes the base module and asks for the full revised function body (no manifest/config/export lines); the same sandbox contract/replay gate decides it, the new build records `parentBuildId` and `baseSourceHash`, and the page replaces the frame only on success. The bug report now offers *Refine the engine* (the compiled path) alongside *Open the generated code*; the code notes panel has *Refine with these notes*. A failed refinement leaves the current frame running (the user can retry), unlike a failed first compile which mounts nothing. | The whole point of compilation is that a bug report can change the artifact without a developer: the old page said it could not change the engine and only opened a listing. Sending the source + the report back to the model makes the user's feedback an input to the same tests, and the parent hash makes the chain auditable. The model's output is still a proposal: the sandbox decides, and a failure is visible. The live smoke with the Sudoku build (`openai/gpt-oss-120b`) applied a number pad and an end-on-win revision in one attempt (11.5 s, parent recorded). Guards: `tests/design-compile.test.js` (base/instruction/notes reach the provider, parent/base hashes, child build), `tests/promptplay-design-page.test.js` (bug-report refine action + open action, notes-refine button, revised source reaches the frame, failure keeps the old frame), `tests/sandbox.test.js` (the revised module still has to pass the contract/replay). |

| D51 | **Generation is synthesis, not dispatch: the model writes the engine body, the server owns the metadata, the sandbox decides validity, the browser runs the result in an opaque-origin iframe.** `POST /api/design/compile` builds `manifest`/`config`/`ui` deterministically from the confirmed spec, asks a code model for only the contract functions (no imports/exports, pure verbs, bounded clock, `tap` on integer board coordinates, `mount` for the DOM), wraps the body with the trusted metadata, and sends the module to the VM sandbox's `POST /validate`; the sandbox imports it, runs `validatePackage` (manifest/contract/determinism/clock) and the canonical `compiled-v1` replay, and returns the report/hash. A failure feeds the previous source and the errors back to the model (3 attempts total); then the endpoint answers 422/503 and mounts nothing. A passing build is stored in `builds` and returned; the page sends `engineSource` into a sandboxed iframe (`sandbox="allow-scripts"`, CSP without network/storage, Blob import) and the frame posts ready/error; the code panel lists the model's actual source. The old `buildEngine` dispatch and the tap baseline remain only as reference fixtures/tests; the page no longer calls them. | The previous "generation" selected a hand-written engine by `mechanicKind`; adding a Sudoku engine for the sample was overfitting, and the page's "playable" line hid the gap. The compiled path makes the artifact the thing the model wrote, which is the only honest answer to "a game from this spec": no per-game commit, no silent fallback, and a failure the user can see and retry. The VM sandbox already existed for runs; extending it with a validate mode reuses the same isolation. The iframe is the page-side counterpart: the Worker never evals, and the page origin never executes model code. The live smoke (Sudoku spec, `openai/gpt-oss-120b`, real local sandbox) passed on the second attempt after one repair; `openai/gpt-oss-120b` is the default `EVROC_CODEGEN_MODEL`. Deliberately not done: a DSL/interpreter (B) and per-run play containers (P2b); the frame is the first browser runtime. Guards: `tests/design-compile.test.js` (fake model + real local validator: success, repair, 422/no fallback, non-determinism, auth/confirm gates, 503s), `tests/sandbox.test.js` (`/validate` good/mount-not-a-function/non-deterministic/malformed, service token), `tests/promptplay-design-page.test.js` (compile → frame → code panel; failure mounts nothing; guest sign-in; edit/recompile; publish the compiled id). |
| D50 | **A mechanic's name is not an engine: build the one the design asked for, and say which engine actually ran.** The reference design has always been a Sudoku (`grid-deduction`), but the generator only had Klotski, falling-blocks and the generic tap baseline, so a Sudoku design produced real JSON and real code wrapped around a tap baseline — and the page still called it "playable". `buildSudokuEngine` closes that gap: a fixed, valid 9×9 solution and the classic board, easy/medium/hard masks (42/30/18 givens), pure `tap` (select) / `place` / `erase` / `withDifficulty` verbs, three mistakes or the 900 s bound ending the run, and `won` only on a full valid grid; `mount` renders the grid, a 1–9 pad and the difficulty row. `engineKind` now travels on the package and the build report (`sudoku`/`sliding-blocks`/`falling-blocks`/`generic`); the page uses it for the controls hint and the confirmation line, and a named mechanic without an engine gets `pp.noEngine` ("this is the generic tap baseline, not your … game") instead of a false "playable". The build's golden replay and `sandbox/runner.mjs` gained a Sudoku script (select + place), so the emitted artifact, the build hash and the VM sandbox agree. | The JSON/code existing is not the same as the designed game existing: the old message made a fallback look like a success, which is exactly the "code is there but the game is not" report. One real engine proves the path end to end (pure verbs, bounded clock, source emission, build replay, sandbox hash) without pretending a general code generator exists. Deliberately not done: arbitrary mechanics still fall back (and now say so), and difficulty is a fixed mask rather than a generated puzzle. Guards: `tests/promptplay-engines.test.js` (engineKind, givens, correct/wrong/three-strike, solve, bound), `tests/promptplay-build.test.js` (source import/validate/replay, report engineKind), `tests/sandbox.test.js` (Sudoku hash), `tests/promptplay-design-page.test.js` (grid + pad play, honest no-engine line), `tests/promptplay-generate.test.js` (generic tap tests opt into `tap` explicitly). |



| D45 | **Confirm is a self-check, not a button that waits — and the conversation stops being a form.** The page no longer paints the ledger onto the checklist: a green row shows the validator's status, and the separate “confirm my suggestions” control is gone. The confirm button is enabled as soon as no field is undecided, and a press runs a self-check: a design with blockers gets a chat line per blocker with an action (a deterministic feasibility repair, the field's default via “Spark decides”, or the row's editor); a green design whose gate decisions are still the agent's gets one line naming them, and a second press on an unchanged design accepts them and builds; only then does the loop's `confirm` → `review` run. Feasibility is now structured (`persona.feasibilityIssues`: code, severity, field, value, and the known `fix` updates), `assessFeasibility` keeps its strings, and the outro's custom sound is checked too; the issues join the design review as findings with one-click repairs, so “this is too complex” is reported after the user's own turn as well as at confirm. A fingerprinted report (spec + ledger) means any edit makes the next press review again instead of silently keeping stale suggestions. Owner-facing polish: `.chat-log` has a fixed height instead of growing to an old max-height, and a user line is rendered as `chat-user` (right-aligned, accent) — `buildLine` defaulted every entry to `chat-spark`, so the bubble that already existed had never been used. | The reported transcript was a dead end: 15/16 green, the last row “can this be built?” yellow because a custom sound is a valid `sound` but an unshippable asset, the planner (correctly) never targets a computed field, so the agent could only answer “no idea” and the confirm button was disabled forever. Green ≠ confirmed was the right invariant (D37), but its only visible consequences were a disabled button and a badge; the fix is to make confirm explain itself and repair what can be repaired, never to weaken the ledger. Two of the fixes were literal bugs: `chat-${entry.kind \|\| "spark"}` ignored the role (`.chat-user` was dead CSS), and `max-height` let the whole card stretch with the conversation. Guards: `tests/promptplay-persona.test.js` (structured issues and their repairs; the outro sound; absent ≠ infeasible), `tests/promptplay-design-page.test.js` (the stuck 15/16 design explains itself and the repair clears it; the first press only reports the five suggestions and the second builds; a double click builds once; a user bubble is `chat-user`), `tests/i18n.test.js` (every new string exists in all four languages). |
| D46 | **A generated game is code, so the review points at code — and the design can be thrown away.** The generated package now has a read-only listing (`promptplay/codeview.js`): `design.json`, `manifest.json`, `ui.json`, and `engine.js` — the mounted engine's public verbs via `Function.prototype.toString`, with a header saying it is a listing of the code that runs, not a standalone bundle. Under the game the page renders `#generated-code`: file tabs, line-numbered source, a note editor on any line, a `Review notes (N)` list that jumps back, and a markdown report (clipboard plus a visible textarea) the user can hand to whoever maintains the engine. Notes are account data: `0006_design_notes.sql` adds `designs.notes`, the draft endpoint keeps only the allow-listed file, a positive line and bounded text/snippet, and the page saves them with the draft — drift is accepted, so a note keeps the snippet it was written against. A bug report carries `bugReport: true` from both providers, and when a game exists the page answers with "open the generated code and leave a note" instead of pretending Spark can change engine code (D34). A two-step `Reset` button (`DELETE /api/design/session`) clears the spec, ledger, history, game, notes and the saved draft; the first click only arms it, and a failed DELETE is admitted. The chat input and the checklist's prose/JSON editors are wrapping, auto-growing textareas (`Enter` sends, `Shift+Enter` wraps; number fields stay number inputs). | The transcript was a dead end of the honest kind: the engine's click rule became ambiguous after a move (the board *is* re-evaluated; the ambiguous click is dropped), Spark correctly said it cannot change engine code, and there was nowhere to put that finding — so the design conversation kept drifting instead of recording it. Showing the mounted functions and anchoring a note to a line turns "fix the movement" into an actionable review item without giving the model write access to code. Reset exists because the only way out of a wrong direction was to edit every field; the textareas exist because a one-line input for a JSON board or a win condition made a readable design unreadable. Drift between a note and a later listing is accepted for the MVP; a GUID plus a stored listing can make the anchor stable later. Guards: `tests/promptplay-codeview.test.js` (the listing, files, verbs, report), `tests/promptplay-design-page.test.js` (the panel, a note → draft + report, the bug-report button, two-step reset + DELETE, textarea Enter/Shift+Enter, restored notes), `tests/design-session.test.js` (notes round-trip/sanitise, DELETE, 401/503). |







## 4. Pitfalls

Format: **symptom → cause → fix**. Everything here was either hit for real or read out of the
provider docs; nothing is speculative.

### 4.1 Repository and Cloudflare

**P1 — every file in the repository is a public static asset.**
`wrangler.jsonc` sets `assets.directory: "."`, so *every* file is downloadable unless excluded.
`/src/`, `/tests/`, `/database/`, `/docs/` are covered by `.assetsignore`; `game/`, `games/`,
`docker/` are reserved there in advance.
*Verify:* `curl -sI https://fyelan.com/docs/engineering-notes.md | head -1` → expect `404`.
Note that on `main` this is trivially true (the file does not exist there); the meaningful check
is on a **preview build of this branch** (see P16), where the file exists but must still 404.
*When adding a directory that must stay private, add it to `.assetsignore` in the same commit.*

**P2 — the room link `/r/<code>` returns 404.**
The homepage already promises `fyelan.com/r/k9x2`, but `run_worker_first` only listed `/api/*`
and a static site has no file at `/r/k9x2`.
*Fix:* `"run_worker_first": ["/api/*", "/r/*"]`, and the Worker rewrites `/r/…` to `/r/` before
asking the asset handler.
*Resolved in step 4*, and guarded twice: `tests/workflow.test.js` reads the config, and
`npm run smoke:worker` boots `wrangler dev` and fetches the link for real.

**P3 — `require()` of an ES module fails.**
`package.json` has no `"type": "module"`, and `npm test` uses CommonJS `require`. Anything
imported by a test must be CommonJS (`module.exports`).
*Fix:* `game/*.js` and `games/*/engine.js` are CommonJS; `src/index.js` stays ESM (wrangler
bundles it) and must never import the game runtime. Mixing gives `ERR_REQUIRE_ESM`.

**P4 — a new test file is silently not run.**
`npm test` is `node --test tests/*.test.js` — a flat glob.
*Fix:* keep test files directly in `tests/` (`tests/game-rules.test.js`), not a subdirectory.

**P5 — SQL ends up in the wrong folder.**
Two candidate directories exist: `migrations/` (present, empty, unused) and
`database/schema/` (the real `migrations_dir` of the D1 binding).
*Fix:* always add migrations to `database/schema/NNNN_name.sql`.

**P6 — preview deploy has an empty or missing database.**
Cloudflare Worker Previews use the isolated `fyelan-auth-preview` D1, not production.
*Fix:* `npm run db:migrate:preview`, and keep `previews.vars.BETTER_AUTH_URL` equal to the real
preview URL. A mismatch shows up as a 503 "Authentication database is not configured." from
`src/index.js`, or as broken sign-in.
*Live defect:* `wrangler.jsonc` used to pin `previews.vars.BETTER_AUTH_URL` to the
`feature-user-management` preview, so every other branch's preview inherited that host and its
cookies/redirect mismatched.
*Resolved in step 4* for this branch (it now names `feature-game-platform-fyelan.aijo26se.workers.dev`).
The rule stands: **when a new preview alias is created, update `previews.vars` in the same commit**,
and `tests/workflow.test.js` fails if the preview URL is ever equal to the production one.

**P7 — secrets leak or the session breaks.**
`.dev.vars` is gitignored; never paste its contents into a commit, a log, or a browser file.
`BETTER_AUTH_SECRET` must be at least 32 random characters. Browser code must never read it.
`EVROC_LLM_API_KEY` (the PromptPlay design LLM key, 2b) is set the same way — a Cloudflare Worker
secret, never a public `wrangler.jsonc` var and never in the browser: `npx wrangler secret put EVROC_LLM_API_KEY`.
Until it is set, `POST /api/design/llm` answers 503 and the design page degrades to the deterministic
stub (D23), so the page works with no key and the live model is a config change, not a code change.

For **local** live-model testing, put the same key in `.dev.vars` (`EVROC_LLM_API_KEY=...`) — `wrangler dev`
exposes it as `env.EVROC_LLM_API_KEY`. The design endpoints are login-gated (D14), so the probe
(`GET /api/design/llm`) answers 401 until you sign in at `/account`; with a key and a session it answers
`{ available: true }` and the page upgrades to the live model. Generation itself
(`/api/design/generate`) is deterministic and needs no key — only the design conversation calls a model.

### 4.2 The development machine

**P8 — this Mac cannot run containers.**
`iMac13,2` (2012), `i7-3770`, OpenCore Legacy Patcher macOS 15.3.2: no brew install, OrbStack is
Apple-Silicon-only, Docker Desktop is unreliable. Details in `promptplay-platform.md` §14.
*Fix:* images are built in GitHub Actions → GHCR; the local loop is `node` only. Any step that
assumes local Docker is a design bug, not a setup problem.

**P9 — modern binaries may refuse this hardware.**
Pre-2013 CPUs lack AVX2, and installers that check `hw.model` see an unsupported iMac.
*Fix:* prefer single-binary distribution (`curl … | bash`) or a runtime that already works
(`node v26.14.0` does). Do not introduce tooling that needs a package manager on the dev box.

**P34 — `npm run game` came up on a random port, so "create room" failed locally.**
Symptom: clicking "Play with a friend" on `/gomoku` (or "Create a room" on `/r`) reported an error
and created no room, even though the runtime was running.
Cause: the standalone `listen()` defaulted to `PORT 0` (an ephemeral port), while `.dev.vars` sets
`PLAY_URL=http://localhost:8123`, so `/api/play/config` pointed the page at a port nothing answered on.
*Fix:* the `require.main` entry now defaults to `PORT 8123` (the container still sets `PORT=8080`).
Run `npm run game` (8123) and `npx wrangler dev` (8787) together; `POST /rooms {gameId:"gomoku"}`
then returns `{ code }`, proven live on 2026-12-06.

**P35 — the live `/gomoku` "Play with a friend" button failed with "Could not create a room".**
Symptom: on `fyelan.com/gomoku`, clicking "Play with a friend" showed the generic invite error and
opened no room, while "Create a room" on `/r` (Mastermind) still worked.
Cause: the deployed runtime answered `POST /rooms {gameId:"gomoku"}` with `400
{"code":"unknown_game","message":"no game called gomoku"}` — its image had been built **before**
`games/gomoku` existed and was never rebuilt, so `/catalogue` listed only `mastermind`. The site
code was correct: the transport, CORS preflight (`204` for `Origin: https://fyelan.com`) and the
client fetch all worked; the game simply was not in the running image.
*Fix:* rebuild the runtime image from `main` and redeploy (`docker compose pull && docker compose up
-d`, section 7 of `docs/deploy-evroc.md`). To stop it recurring, the container smoke
(`scripts/smoke-container.js`) now **creates and plays a Gomoku room** as well as a Mastermind one,
so an image that cannot host a published game fails CI instead of shipping. Verify live with
`curl https://play.fyelan.com/catalogue` — it must list `gomoku` before `/gomoku` can invite.

**P36 — the chat textarea shrank a couple of pixels on every keystroke and jittered.**
Symptom: typing in the Studio composer made the input box flicker and get shorter and shorter, so
the message area grew while the field seemed to shrink.
Cause: `autoGrow` read `scrollHeight` *before* resetting `height: auto`, and with `box-sizing:
border-box` it wrote that value (content + padding, no border) back as the full height — so each
`input` event measured from a box already 2px too short and wrote a height another 2px shorter,
clamped only by the CSS `min-height`. The fixed-height flex column amplified each change.
*Fix:* reset to `auto` first, add the border (1px + 1px), clamp to the CSS `max-height`, and skip
the write when the height is unchanged; `.chat-bar` is `flex: none` and `.chat-log` keeps a
`min-height` floor so a growing composer never crushes the transcript. Guard:
`tests/promptplay-design-page.test.js` ("the chat box grows with its content and never shrinks
while typing").

**P37 — the compiler never saw the message the user just sent.**
Symptom: a long design conversation seemed to "lose" the latest instruction: a refinement or a build
acted as if the last few messages did not exist.
Cause: both caps walked the transcript from the oldest entry and `break`-ed when the budget ran
out — `cleanTranscript` (60 entries / 24 KB) and `contract.boundConversation` (40 entries / 12 KB) —
so when a chat got long the **newest** lines were the ones dropped. The Studio also saved with a
600 ms debounce and called `/api/design/compile` without awaiting it, so `/api/design/compile`
(which reads `designs.transcript` from the database) could see a transcript missing that turn.
*Fix:* both loops now walk from the end and reverse back into chronological order (newest kept),
with larger caps; `compileGame` flushes `saveNow()` before the POST; the refinement reads the stored
build chain and a server-side spec diff. Guards: `tests/design-session.test.js` ("the oldest lines
are the ones dropped", "the newest line is kept"), `tests/design-compile.test.js`
("the compiler keeps the newest conversation lines"), `tests/promptplay-design-page.test.js`.

**P38 — four persistence tests failed on Windows and the runner never printed a summary.**
Symptom: `a room with players survives a restart`, `a finished match is written down and shows on
the room board`, `the board route honours minMatches and caps its rows` and `a room that is reaped is
removed from the database too` failed with `EPERM`, and `node --test` then hung with no summary at all.
Cause: `node:test` runs `t.after` hooks in registration order and both files registered the temp-dir
`rmSync` before the hook that closed the store. POSIX unlinks an open SQLite file without complaint;
Windows does not, and the leaked handle kept the runner alive.
*Fix:* `tests/persistence.test.js` removes its directory from `boot()`'s hook after
`await server.close()`, the account-id test closes both handles in a `finally`, and `createStore`
closes its connection before rethrowing a failed migration so a broken migration no longer leaks it.

### 4.3 evroc

**P10 — the VM is unreachable after creation.**
Without `--security-group` the VM firewall **drops all traffic** (evroc docs, verbatim), including
SSH — there is no partial fix, the VM has to be recreated.
*Fix:* pass `default-allow-ssh`, `default-allow-egress`, `default-allow-intra-vpc` and
`default-allow-web-protocols`.
*Checked on this project:* `default-allow-web-protocols` already allows ingress **TCP 80 and 443**
(v4 and v6), so no custom security group is needed for Caddy. Verify with
`evroc networking securitygroup get default-allow-web-protocols`.

**P11 — `virtualmachine create` rejects the call.**
`--subnet` is required and must be in the same zone; zones are `a|b|c` (short for
`se-sto-a|b|c`); `--disk` and `--boot-from` are required, so a boot disk must exist first.
*Fix:* `evroc compute disk create <name> --zone=a --image=ubuntu.24-04.1`, then the VM, then
attach a public IP object.

**P12 — assumed platform services do not exist.**
evroc offers compute, S3-compatible object storage, file store, an L4 load balancer, IAM and
hosted inference — **no** managed container registry, **no** managed Kubernetes, **no** managed
Postgres. Self-managed K8s exists only via Cluster API / CSI.
*Fix:* GHCR for images, one VM + `docker compose` for the runtime, SQLite for data (D12).

**P13 — waiting for an API token that does not exist.**
evroc user authentication is email + password (+ MFA), not "user API tokens"; the CLI stores a
session in `~/.evroc/config.yaml`. Non-interactive use (CI) requires a **service account
credential** (`evroc iam serviceaccount credential create`).
*Fix:* local work uses `evroc login`; only automated deployment needs a service account, kept in
GitHub Secrets. Nobody has to hand a token to anyone.

**P14 — the credit is not applied.**
The 30-day credit must be redeemed in the console (Billing → redeem a credit code) before
resources start being billable.

**P15 — installing the CLI with a package manager.**
Not needed and not possible here: `curl -fsSL https://docs.evroc.com/install.sh | bash` handles
`darwin_amd64` and writes the binary to `/usr/local/bin`.

### 4.4 Do not inherit these from the old projects

| From | Trap | What we do instead |
| --- | --- | --- |
| `Master-mind-backend` | identity = display name → impersonation | `playerId` + `token` (D8) |
| `Master-mind-backend` | unbounded match + manual `Reset` | three exit conditions + auto rematch (D7) |
| `Master-mind-backend` | `static List<Game>`, lost on restart | in-memory + snapshot to `DATABASE_URL` |
| `Master-mind-backend` | `AllowAnyOrigin` CORS | `Origin` allow-list on the WS upgrade |
| `Master-mind-frontend` | polls `Status` every 2 s, misses events | server push over one socket (D10) |
| `Master-mind-frontend` | CRA + `react-beautiful-dnd` (archived, dead on React 19) | plain DOM on the existing static site |
| `Master-mind-frontend` | base URL hard-coded to a LAN IP | `playUrl` from one config value |
| `VultreAgentRuntime` | `--network none`, 20 s batch lifetime | `--internal` network + idle TTL; hardening kept for tier 3 (D5) |

### 4.5 Previews and CI

**P16 — pushing a branch does not create a preview.**
`git push` uploads code only; there is no GitHub-connected Worker build. The existing preview at
`feature-user-management-fyelan.aijo26se.workers.dev` was produced by hand.
*Fact:* the `previews` section of `wrangler.jsonc` is consumed by
`npx wrangler versions upload --preview-alias <name>`, which creates
`https://<name>-fyelan.<subdomain>.workers.dev`.
*Consequence:* step 4 acceptance must name the command that produced the URL it was checked on,
otherwise "it works on the preview" is unverifiable. Pushing still matters — it is what a
reviewer and CI act on.

**P17 — a workflow file that is not valid YAML fails in 0 seconds.**
Symptom: the Actions run shows `X … 0s`, `gh run view` shows no steps, and GitHub says "This run
likely failed because of a workflow file issue".
Cause: `.github/workflows/*.yml` is YAML. A JavaScript-style header (`/** … */`, copied by habit
from the source files in this repo) makes the whole document unparseable.
*Fix:* use `#` comments, and parse the file before pushing:
`ruby -ryaml -e 'YAML.load_file(".github/workflows/tests.yml")'`.
`npm test` says nothing about YAML, so this is invisible locally.

**P18 — Actions action versions drift.**
`actions/checkout@v4` and `actions/setup-node@v4` emit a "Node.js 20 is deprecated" warning (the
runner forces them onto Node 24). Latest releases are `v7`. Bump both next time the workflow is
touched, and check with `gh api repos/actions/<name>/releases/latest --jq .tag_name` rather than
guessing.

**P33 — a deploy looks like it did not happen, because `curl` followed no redirect.**
Symptom: right after merging to `main`, `curl -sS https://fyelan.com/scripts/room.js | grep parseBoard`
prints `0`, so the change looks missing; `npx wrangler deploy` then says
`No updated asset files to upload`, which reads like a stale upload.
Cause: `fyelan.com` answers `301` to `www.fyelan.com`, and the body of that redirect is Cloudflare's
small HTML page — grepping it can never match. The assets were already the new ones.
*Fix:* use `curl -sSL` (or fetch `https://www.fyelan.com/...` directly) before believing a negative,
and make the check name what it looked for:
`curl -sSL https://www.fyelan.com/r/<code> | grep -c leaderboard-card` → `1`.
"No updated asset files to upload" means the edge already had identical content — compare the md5 of
the served file with the local one instead of assuming the deploy failed.

**P39 — the apex redirect silently turned every socket into a guest (M1-5).**
Symptom: none. `/healthz` healthy, rooms work, a guest plays; but `match_players.user_id` stays
`NULL` for signed-in players, and nothing in the runtime logs an error.
Cause: `docker/compose.yaml` defaulted `SESSION_VERIFY_URL` to `https://fyelan.com/api/session`. The
apex answers `301` to `www.fyelan.com`, and `fetch` (undici, Node) **strips the `Cookie` header on a
cross-origin redirect** — the Worker then answers `401` and `game/session.js` treats any failure as a
guest (P33 is the same redirect seen through `curl`, which does forward a hand-set cookie, so curl
cannot reproduce this one). The VM's `docker/.env` never set `SESSION_VERIFY_URL`, so the default
was what ran.
*Fix:* the default is `https://www.fyelan.com/api/session`, guarded by a test in
`tests/workflow.test.js`; `docker/.env.example` says why. Check the container, not the file:
`ssh ubuntu@play.fyelan.com 'docker exec docker-game-1 printenv SESSION_VERIFY_URL'` (the container
is `docker-game-1`, not `game` — compose prefixes the project name).

### 4.6 Transport code

**P19 — an unhandled `error` event on a socket kills the runtime.**
Symptom: the test file passes every case, then the runner reports
*A resource generated asynchronous activity after the test ended… "RangeError: Max payload size
exceeded"* — or, in production, the process exits.
Cause: `ws` rejects a frame larger than `maxPayload` by emitting `error` on that socket and closing
with `1009`. An `error` event with no listener is rethrown by Node.
*Fix:* always `ws.on("error", () => {})` (or log) on every accepted socket. A misbehaving client
must lose its own connection and nothing else. The same applies to `http.on("error")` for the
server socket, and to any promise nobody awaits.

**P20 — the frame-size guard is not the one that fires.**
`WebSocketServer({ maxPayload })` closes oversized frames before the `message` handler runs, so an
explicit `if (data.length > MAX_BYTES)` check is defence in depth, not the primary guard.
Keep both, but do not expect the `message` handler to be reached for a huge frame.

**P21 — every `/r/…` path serves the room page, deliberately.**
`/r/TOOLONGCODE` returns 200 with the room page; the page then finds no valid code and offers to
create a room. This is a product decision, not a routing bug: a broken shared link should land
somewhere useful instead of on a 404. Do not "fix" it into a 404 without changing the page too.

**P22 — an npm "install scripts not approved" warning does not mean the binary is missing.**
Wrangler's log printed `npm warn install-scripts workerd@… (postinstall: node install.js)` and the
warning is easy to read as "workerd never downloaded, `wrangler dev` cannot run".
Reality on this machine: `node_modules/@cloudflare/workerd-darwin-64/bin/workerd` was present
(159 MB) and `wrangler dev` booted fine.
*Rule:* before writing a limitation into the docs, check the artifact
(`ls node_modules/@cloudflare/workerd-*/bin`) or run the command — a warning is not a fact.

**P23 — `access("/", W_OK)` cannot detect a read-only root.**
Symptom: a containment check "passes" with the hardening removed, so it is testing nothing.
Cause: `/` is owned by root with mode 0755, so an unprivileged uid fails `W_OK` on a **writable**
filesystem too. The probe answers "not writable" either way.
*Fix:* read the mount flags (`/proc/mounts`, second field `/,` fourth field contains `ro`), and
treat "cannot determine" as a failure. Ship a **negative control** next to the positive one: in CI
the same check runs without `--read-only` and must exit non-zero, otherwise the check is theatre.

**P24 — the Origin allow-list is about the pages, not the runtime.**
Symptom: every browser handshake is refused with 403 while `curl` and the test suite pass — because
neither of those sends an `Origin` header at all.
Cause: the room page is served from `https://fyelan.com` and connects to `wss://play.fyelan.com`,
so the browser sends `Origin: https://fyelan.com`. Configuring the runtime with only its own host
(`PUBLIC_ORIGIN=https://play.fyelan.com`) leaves the list missing the origin that actually arrives.
*Fix:* put the site origins in `ALLOWED_ORIGINS` (D17). Guarded by `tests/workflow.test.js` (the
compose file must pass it) and by a server test that reproduces the production shape.
*Lesson:* an allow-list that is only ever exercised by requests **without** the header passes its
tests while rejecting all real traffic.

**P25 — a fixed `sleep()` in a socket test is a flake waiting to happen.**
Symptom: `npm test` passes three times, then fails once in CI on a test with a bare assertion.
Cause: `await sleep(50)` after `socket.close()` assumes the server processes the close within 50 ms.
On a loaded runner it does not, so the reconnect races the disconnect.
*Fix:* wait for an observable **state**, never for time — `/healthz` reports live connections, so
the test polls until `connections === 0` and then asserts it. The same rule that makes `tick(room,
now)` testable (D6) applies to the transport: if a behaviour is worth asserting, it is worth
exposing a fact to poll.

The companion rule, learned the hard way on a broadcast test: **make the predicate name the frame**.
`snapshot.match` matched both the match-start state and the guess state, so two clients each grabbed
a different frame and the test compared two different moments (version 4 vs 5). Waiting for "a player
I know has exactly one attempt" is unambiguous, and it is the thing the test is actually about.

**P26 — GHCR answers `401` to an unauthenticated `/v2/…` request even for public packages.**
Symptom: the package shows **Public** in GitHub's UI, yet
`curl -o /dev/null -w '%{http_code}' https://ghcr.io/v2/<owner>/<name>/tags/list` prints `401`, so
the "check" declares it private and sends everyone chasing a non-problem.
Cause: the registry is token-gated for every client. The flow is: request an anonymous token from
`https://ghcr.io/token?service=ghcr.io&scope=repository:<owner>/<name>:pull`, then send it as a
bearer token. A bare request proves nothing about visibility.
*Fix:* do the two-step flow (`docs/deploy-evroc.md` §1 has a copy-paste version); `200` plus a tag
list is what public means, and the real proof is `docker pull` without a login.
*Lesson:* a verification that returns the same answer in both states is worse than none — it
manufactures confidence. Check what the runtime actually does, not what a proxy endpoint says.

**P27 — a port probe is not a service check, and "Connection refused" right after boot means "wait".**
Two separate traps, both seen during the step 5b deploy:
- `ssh` immediately after `virtualmachine create` prints **Connection refused**. That is not a
  firewall problem (a dropped packet times out instead); sshd simply is not up yet. Wait 30–60 s,
  then `cloud-init status --wait`.
- `nc -z 194.14.81.212 80` reports **open** while nothing listens on 80 at all; the same second,
  `curl` gets `Connection reset by peer`. evroc's public IP answers the TCP handshake for ports the
  security group allows, whether or not a process is behind it.
*Fix:* trust an application-level answer (`curl -o /dev/null -w '%{http_code}'`) and read the
container's own `health` status; treat any bare port probe as a hint at most.

**P28 — a WebSocket upgrade needs HTTP/1.1, so an h2 test looks like a routing bug.**
Symptom: a manual handshake test returns `404` for a room that clearly exists.
Cause: `curl` negotiated HTTP/2 by default; `Connection: Upgrade` / `Upgrade: websocket` have no
meaning in h2, so the request took the ordinary HTTP route and hit the runtime's 404.
*Fix:* `--http1.1` on the probe (`101 Switching Protocols`), and remember that the same request
without `--http1.1` still exercises the `Origin` check — which is how the `403` for a foreign
origin was confirmed in production.

**P29 — `new URL(req.url)` in a handler is a remote crash.**
Symptom (live, minutes after the port opened):
`TypeError: Invalid URL … input: '//%2e%2e%2f%2eenv' … at Server.<anonymous> (game/server.js:305)`.
The process exits, Docker restarts the container, and **every room is lost** — from one
unauthenticated request.
Cause: a scanner sent an encoded `../.env` probe. `new URL("//%2e%2e%2f%2eenv", base)` raises
`ERR_INVALID_URL`, the handler is `async` so the throw became an unhandled rejection, and Node
treats that as fatal.
*Fix (three layers, all cheap):*
1. parse defensively — `safeUrl()` returns `null` and the caller answers `400`;
2. wrap the request handler so a throw becomes a `500`, never an exit;
3. wrap the WebSocket frame dispatcher so a bad frame costs one socket, not the process.
*Lesson:* the internet starts probing a new port within minutes, so treat **every** byte that
arrives from a socket as hostile. Any parser that can throw (`new URL`, `JSON.parse`,
`structuredClone` on odd input) needs a boundary around it. The regression tests replay the exact
path with a raw socket, because normal clients normalise it away and never reproduce the crash.

**P30 — evroc has no `virtualmachine stop` / `start` subcommand.**
Symptom: `evroc compute virtualmachine stop fyelan-game` prints the command list instead of doing
anything; there is no `start` either. The CLI's VM verb list is only
`console-logs create delete get label list update`.
Cause: lifecycle is a property, not a verb — `--running` on `update`.
*Fix:* `evroc compute virtualmachine update <name> --running=false|true` (`scripts/vm.sh` wraps it).
Two facts worth keeping:
- cloud-init does **not** run again after a start, so Docker and the compose project survive and
  both containers return on their own in ~30–40 s;
- deleting a VM leaves attached disks and public IPs behind, **still billing**.

**P31 — the cost of this deployment is small; do not optimise it away.**
Measured after ~2.5 h: €0.09 total (Compute €0.07, Networking €0.01, Storage €0.01), i.e. roughly
€20–30/month against a €100 credit. The temptation to stop the VM between sessions buys €0.03/hour
and costs a 40 s cold start on every test cycle.
*Rule:* check the Cost Explorer before designing an idle-shutdown mechanism. The real resource
question is not this VM, it is **tier-3 sandbox containers**, which will be created per generated
game and must be reaped on a TTL.

**P32 — a deploy host that checks out a feature branch silently stops updating.**
Symptom: `git pull` on the VM printed nothing, `docker compose up -d` recreated the container, and
the new `compose.yaml` (with the database volume) was nowhere to be found — `DATABASE_URL` missing,
no volume, so persistence was silently off in production while all the tests passed.
Cause: the first deploy cloned `--branch feature/game-platform`, everything after that was merged
to `main`, so the VM was tracking a branch nobody pushed to any more.
*Fix:* the runbook now clones `--branch main`, and the VM was moved over with
`git fetch origin main && git switch -C main FETCH_HEAD` (a shallow clone has no `origin/main`
ref, so `git switch main` alone fails).
*Rule:* after changing which branch is deployed, prove it — `git log --oneline -1` on the host must
show the commit you think you deployed, and the effect of the change must be visible in
`docker compose config` or the logs.
*Seen again on 2026-12-06*, this time from a plain `main` clone: `git pull` printed `Already up to
date` while `main` was two commits behind (`git rev-parse --is-shallow-repository` said `false`, so
shallowness was not the cause). `git fetch origin main && git switch -C main FETCH_HEAD` moved it, and
`git log --oneline -1` proved `f6a88d0`. Trust the fetch-and-switch pair plus the log line, never the
`git pull` message.

## 5. Acceptance checklists

A step is accepted only when **every box is ticked and the command was actually run**. Copy the
list into the commit message or the PR description so the next session can see what was proven.

### Step 1 — Mastermind engine (pure, no IO)

- [x] `games/mastermind/manifest.json` loads, declares `runtime: 1`, `slots: 4`, `colors: 6`
- [x] `game/registry.js` **refuses** a manifest with an unknown `runtime` version (test)
- [x] scoring: 4 exact / all wrong / **repeated colours** `[1,1,2,3]` vs `[1,2,1,1]` → 1 exact, 2 misplaced
- [x] reject: wrong slot count, colour out of range, repeats when disabled, move after `finished`,
      move after the deadline, guess by an exhausted player, guess by a non-player
- [x] `view()` never exposes `secret` while playing (asserted on `JSON.stringify`), reveals it when over
- [x] match ends on win, on `maxAttempts` (only when **every** player is spent), and on the deadline
- [x] `applyMove` does not mutate its input (asserted by deep-comparing the state before/after)
- [x] `npm test` green (43) · `npm run play -- --demo` plays two matches and exits 0
- [x] `.github/workflows/tests.yml` runs `npm test` on push and pull request — green, run `47638083483` (22 s)

### Step 2 — Room and presence (pure, clock-injected)

- [x] join creates `playerId` + `token`; rejoining with a token resumes the same player
- [x] a wrong token is refused (`bad_token`), a left player cannot resume (`player_gone`)
- [x] duplicate names get a suffix and never exceed 10 chars; bad names are refused
- [x] room is capped by `manifest.players.max` (`room_full`)
- [x] `tick(room, t0 + 29_000)` after a disconnect → still `disconnected`; `t0 + 30_000` → `left`
- [x] attempts and wins survive a disconnect/reconnect cycle
- [x] host hand-off goes to the earliest-joined **online** player, immediately on leaving and after grace
- [x] empty room → `idleSince` stamped once → dropped after `ROOM_TTL`, not before
- [x] second connection with the same token → older connection comes back in `superseded`
- [x] leaving retires the player from the running match (`finishReason: "abandoned"` when last out)
- [x] a player joining mid-match is enlisted with a full attempt budget
- [x] the next match starts by itself after `rematchSeconds`; wins carry over
- [x] `tick` with the same clock is a no-op: same object back, no events
- [x] the whole suite runs in ~0.37 s (proves nothing sleeps)

### Step 3 — Transport

- [x] `npm run game` serves `GET /healthz` → 200 and upgrades `/r/<code>`
- [x] `POST /rooms` creates a room; `GET /rooms/<code>` returns its public snapshot; unknown → 404
- [x] an `Origin` outside the allow-list is rejected on upgrade (403), unknown room → 404
- [x] a frame over 2 KB closes the socket with `1009`
- [x] more than 5 moves/s is rate-limited (`rate_limited`), not disconnected
- [x] two clients end up on the same `version` after every move, and see each other's attempts
- [x] a `hello` with a foreign token is rejected (`bad_token`)
- [x] a second connection with the same token gets `superseded` and the first socket is closed `4001`
- [x] `leave` is announced to the rest of the room
- [x] a malformed frame returns `bad_frame` and leaves the socket usable
- [x] a reconnect restores the attempt history and reports `presence: "online"`
- [x] `/healthz` reports room and connection counts

### Step 4 — Room page

- [x] `run_worker_first` includes `/r/*`; `/r/AB12C` returns the room page — `npm run smoke:worker`
- [x] `/api/play/config` answers `{ playUrl, gameId }`; the page falls back to its own origin
- [x] the palette comes from `GET /catalogue` on the runtime, not a copy of `ui.json`
- [x] every new UI string exists in `en`, `sv`, `no`, `zh-CN` (the i18n test now covers `r/index.html`)
- [x] the frame reducer is exercised against the server's **real** frames, not fixtures
- [x] identity is stored per room; a corrupt entry is ignored; `player_gone` clears it
- [ ] two browser tabs complete a match with no page reload — needs a human in a real browser
- [ ] closing a tab and reopening inside the grace window restores the attempt list — same

### Step 5a — Image built in CI

- [x] CI builds the image and pushes to GHCR with the commit SHA as a tag
- [x] the image installs production dependencies only (`game/package.json`, `ws` alone) and runs as `65532`
- [x] L5 containment passes inside the image: non-root, read-only root, no `docker.sock`, no credential-looking variables
- [x] a **negative control** runs the same check without `--read-only` and requires it to fail
- [x] L6 smoke: two standard `WebSocket` clients (Node's built-in, not our `ws`) join and exchange a guess
- [x] `.dockerignore` keeps `.git`, `tests/`, `docs/`, `node_modules/` and `.dev.vars` out of the build context
- [x] `npm test` green (110 tests), which is also where the Dockerfile/compose/ws-parity guards live

### Step 5b — Running on evroc

Verified on 2026-12-06 (details and the evidence in `docs/deploy-evroc.md` §10):

- [x] VM reachable over 443 with a valid Let's Encrypt certificate (to 2027-03-06)
- [x] `docker compose up -d` with `restart: unless-stopped`; both services up, `game` healthy
- [x] the runtime publishes no host port — only Caddy is reachable
- [x] `POST /rooms` over HTTPS returns a code; `/catalogue` carries the palette
- [x] WebSocket upgrade returns `101` for `Origin: https://fyelan.com` and `403` for a foreign one
- [x] a two-player round finishes inside the compose network
- [x] `reboot` → both containers came back by themselves (verified live on 2026-12-06)
- [ ] two human browsers in one room — needs a person in front of two browsers

### Step 6a — Persistence

- [x] migrations run once and are idempotent; a broken migration fails loudly instead of half-applying
- [x] a room with players round-trips through the database and comes back after a restart
- [x] a reaped room is deleted from the database as well as from memory
- [x] a finished match is recorded once — replayed events do not double-count — and appears on the room board
- [x] a player who never solved anything is still recorded as having played
- [x] the room board ranks by wins and honours a `minMatches` filter
- [x] `compose.yaml` mounts the volume and passes `DATABASE_URL`; the Dockerfile creates `/data` owned by
      65532, because a read-only root would otherwise break the first write
- [x] with no `DATABASE_URL` the runtime still runs memory-only — which is exactly what the CI container
      smoke test uses

### M1-3 — the room board, over HTTP and on the page

- [x] `GET /rooms/<code>/board` → `{ code, matches, players: [{ playerId, name, wins, played, winRate }] }`
- [x] `?minMatches=2` hides one-off records; `0`, `-3`, an empty value or garbage falls back to `1`
      instead of answering `400`
- [x] rows are capped at 50 (`BOARD_ROW_LIMIT`) however many players the room has had
- [x] unknown room → `404`, and `/healthz` still answers afterwards — a read-only route that never
      calls `persist()`
- [x] without `DATABASE_URL` the board is empty, not an error: nothing was written down to show
- [x] a finished match reaches the board (`matches`, the winner's `wins`/`played`/`winRate`) over real
      HTTP against a real database — `tests/persistence.test.js`
- [x] the win is broadcast to every socket as a `match_finished` event, which is what makes the page
      refetch without polling and without a reload
- [x] the board is never in the state frame; the page fetches it once after `welcome` and again after
      each `match_finished`
- [x] `parseBoard` / `formatRate` are pure and tested: junk rows are dropped one by one, an unknown
      rate renders as `—`, never `NaN%`
- [x] four languages: `room.board`, `room.boardMatches`, `room.boardPlayed`, `room.boardEmpty`
- [x] `npm test` green (136)
- [x] CI green on `feature/leaderboard` and again on `main` (`f6a88d0`), image `f6a88d0c4a62` deployed
      to `play.fyelan.com` — board route, `404`, `minMatches` and a real finished match checked live
- [ ] watching the third card fill in after a finished match — needs a human in a real browser

### Steps 6b–7

Defined when reached; the contract they must satisfy is D3 (a new game needs no server change)
and D5 (tier-3 code never runs in-process).

## 6. Conventions

| Area | Rule |
| --- | --- |
| commits | imperative, sentence case, no `feat:` prefix (matches `Add user accounts with Better Auth and D1`) |
| commits | one step per commit; the tree must be green at every commit |
| tests | `node --test`, CommonJS, flat in `tests/`, name the behaviour not the function |
| code style | 2-space indent, double quotes in JS (matches `src/`, `scripts/`), no semicolon-free style debates |
| dependencies | a new dependency needs a row in §3 explaining why, and must not require local Docker or brew |
| docs | touch §2 here and §12 of the design doc in the same commit as the step |
| secrets | `.dev.vars` never leaves the machine; no key in browser code; no key in a container env |

## 7. Next action — Unit C: play modes

**M1-4 and M1-5 are deployed** (2026-12-27, automatically: the Image workflow's `deploy` job). The
site side (`/api/session`, the `.fyelan.com` cookie) shipped with the Worker, and the runtime image
now reports `maxRooms` on `/healthz`. M1-5's identity was **not** working on the first live images
because the verify URL pointed at the apex (P39); the fix shipped on 2026-12-27 and was confirmed in
the running container (`docker exec docker-game-1 printenv SESSION_VERIFY_URL` → the `www.` host).
The remaining acceptance item on both is a real browser round.

**M1-4 (abuse guards)** — `game/guards.js` + `game/server.js`. `POST /rooms` is no longer free:
`MAX_ROOMS` answers `503 { error: "room_capacity" }` and `/healthz` reports `maxRooms`, while a
per-address sliding window (5 rooms / 10 min) answers `429 { error: "rate_limited" }` with
`retry-after`. `X-Forwarded-For` is only read behind `TRUST_PROXY=1` (a spoofed header cannot invent
an identity); `docker/compose.yaml` sets it and accepts `MAX_ROOMS`.

### M1-4 acceptance

- [x] with `MAX_ROOMS=200`, the 201st `POST /rooms` is `503`, and `/healthz` still answers `ok`
- [x] six rooms from one address inside the window: the sixth is `429`; the window reopens afterwards
- [x] with `TRUST_PROXY` unset the limiter counts the socket address, so it works locally too
- [x] `npm test` green (568): `tests/room-guards.test.js` plus four HTTP guard cases
- [x] the rebuilt image on `play.fyelan.com` reports `maxRooms` (`{"ok":true,"rooms":…,"maxRooms":200}`, 2026-12-27)
- [ ] a live flood of 201 rooms against production is refused with `503` (the 503 path is covered by
      `tests/room-guards.test.js`; production was not driven to the ceiling)

### M1-5 acceptance (built)

`game/session.js` forwards only the socket's `Cookie`/`Authorization` to `SESSION_VERIFY_URL`; the
Worker's `GET /api/session` answers `{ user: { id, name } }` or a 401 (never the email). A verified
socket's player carries `userId`, `connect()` fills it on a resume, and `recordMatch` already writes
`match_players.user_id`. Production needs a `.fyelan.com` cookie (`COOKIE_DOMAIN`) so
play.fyelan.com receives it; the helper keeps that off localhost and preview hosts.

- [x] a signed-in player's `match_players.user_id` is their account id; a guest stays `NULL`
- [x] `userId` never crosses the wire (the public-snapshot test)
- [x] a wrong/expired cookie or a verify failure is a guest; play lasts
- [x] `/api/session` returns only an id and a name
- [x] local end-to-end: cookie → `/api/session` → room join → the stored snapshot has the account id
- [ ] the rebuilt image on `play.fyelan.com` verifies real browsers: the image and the `.fyelan.com`
      cookie are live (2026-12-27) and the verify URL is now the `www.` host (P39), but no signed-in
      browser round has confirmed that a socket carries a `userId` in production yet

### Then, in order

| Unit | Scope | Size | Why it matters now |
| --- | --- | --- | --- |
| **Unit C — play modes** (`docs/roadmap-admin-games-modes.md` §6) | vs computer (`engine.botMove` + bot seats), 1v1 live with quick match, 1vN with a spectator projection; its runtime prerequisites M1-4 and M1-5 are deployed, so this is the next unit | 6–10 days | the prerequisites that held it back are live |
| **6b catalogue + sandboxes** | games from the database with sha256 + `runtime` version gate; tier-2 declarative games; tier-3 container per authored game with TTL reaping and the Vultre hardening | 2–3 days | "pick a game someone else made" |
| **7 PromptPlay** | multi-turn prompt → manifest + engine + tests → sandboxed test run → publish | 3–4 days | the headline feature on the homepage |
| **M4 profile** | avatar, signature, personal record page | 1 day | last, because it depends on M1-5 |

Smaller items that can ride along with any unit:

| Item | Note |
| --- | --- |
| Make the GHCR package private again (D16) | needs a `read:packages` token on the VM; public works today |
| `play.fyelan.com` behind the Cloudflare proxy | optional, DNS-only is fine |
| Rematch policy (automatic countdown vs host-only) | `docs/promptplay-platform.md` §13 |
| `GET /` on the runtime returns a self-describing JSON | avoids "error not found" confusion when someone opens the host |

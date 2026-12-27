# Why a generated Sudoku looked bad — findings and fixes (D59/D60)

The complaint: a simple Sudoku came back visibly worse than the hand-written baseline engine. This
note records what the code showed when the report came in, what could be verified from the repo,
and what changed. It is the reference for reading a bad build with `npm run inspect:builds`.

## What was verifiable from the repository (before the fix)

| # | Finding | Evidence |
| --- | --- | --- |
| 1 | **The reference shape taught a per-frame DOM rebuild.** `REFERENCE_ENGINE.mount` called `render()` from the `requestAnimationFrame` loop, and `render()` did `surface.textContent = ""` then `createElement` for every button. A model "following the shape" copies that into a 9×9 grid: 81 nodes rebuilt ~60 times a second, clicks/focus thrown away, flicker. The snake fixture (a recorded real compilation) had copied it too. | `promptplay/contract.js` (`REFERENCE_ENGINE`), `tests/fixtures/snake-compiled.mjs` (old `render()`), P36-style shape reuse |
| 2 | **The contract had no verb for a cell game's core move.** The required exports were `createState/start/tap/step/isFinished/score/summary/mount`. A Sudoku's `place(state, digit)`, `erase(state)` and `withDifficulty(state, level)` did not exist in the contract, so the game logic ended up inside `mount` closures — untested and easy to get wrong. | `promptplay/contract.js` `REQUIRED_EXPORTS` (before D59), `promptplay/generate.js` built-in Sudoku's `place/erase/withDifficulty` |
| 3 | **The sandbox never ran the game.** `replayCompiled` did `tap(0,0) tap(1,0) tap(0,1)` + 100 steps. No digit placed, no keypad, no box borders, no selection — and `mount` was never called, so a broken UI passed every check that existed. | `promptplay/contract.js` `replayCompiled`, `sandbox/runner.mjs` (validate mode before D59) |
| 4 | **The prompt squeezed the engine.** "Keep it under about 300 lines", default `maxTokens` 6000 with thinking off, and a prompt carrying spec + brief + transcript + manifest + config + reference. | `promptplay/contract.js` `CONTRACT_TEXT`, `src/design-compile.js` |
| 5 | **No quality loop.** `MAX_ATTEMPTS=3` retried only on contract/validation errors; there was no plan, no self-review, no per-mechanic guidance beyond the brief's three convention bullets. | `src/design-compile.js` |
| 6 | **Even the analysis data was missing.** The prompt, the model's reasoning and the raw failed attempts were not stored, so "why was it bad?" could only be guessed. | `database/schema/0007_builds.sql` (before D57's 0013) |

## What changed in this branch

- **D57** keeps the build trace (prompt, reasoning, restatement, attempts, spec diff, earlier
  revisions); `npm run inspect:builds -- --latest grid-deduction` dumps the recent builds plus a
  static analysis (`perFrameRebuild`, `hasPlace`, `usesLook`, line count).
- **D58** makes codegen think by default and shows the reasoning; the restatement may list
  `uncertainties` without blocking.
- **D59** is `engine-contract-4`:
  - the reference shape builds its DOM once and only updates text per frame;
  - `place(state, value)`, `erase(state)` and `withDifficulty(state, level)` are required for cell
    games and exercised by the canonical replay when present;
  - the contract text states the DOM rule explicitly and raises the guide to ~450 lines;
  - `promptplay/recipes.js` adds per-mechanic build notes (layout / interaction / rendering) to
    the codegen prompt as `buildNotes`;
  - **`promptplay/mountsmoke.js`** mounts the engine in a tiny fake DOM inside the sandbox: `mount`
    must return `{getState, restart, stop}`, frames must not throw, the nodes rendered after the
    first frame must still be attached three frames later (rejects a per-frame rebuild), and
    `stop()` must end the frame loop. The result travels in the sandbox report as `mount`.
- **D60** makes the code agent a small loop: restate → **plan** (JSON: layout, state, interactions,
  rendering, acceptance plan, risks) → write → validate (contract + replay + mount smoke) →
  **self-review** (JSON pass/findings against the brief) → repair with the block findings when the
  review fails, bounded by the same 3 attempts. `EVROC_CODEGEN_LOOP=off` returns to the one-shot
  loop. Plan and review are stored in the trace and shown in the Code tab.

## How to read a bad build (after this branch)

```bash
npm run inspect:builds -- --latest grid-deduction        # remote D1 (needs `npx wrangler login`)
npm run inspect:builds -- --local --latest grid-deduction # local D1 after `wrangler dev` usage
npm run inspect:builds -- --design <design-id> --limit 10
```

The printed line per build shows `place=`, `look=`, `perFrameRebuild=` and whether a trace exists;
`/tmp/fyelan-builds.json` holds the full prompt, the model's thinking, the restatement, the plan,
the review and every attempt's errors. A build created before migration 0013 has no trace; its
source analysis still runs.

## What is still open (measured, not asserted)

- A live before/after comparison on the same Sudoku spec (the `EVROC_CODEGEN_LOOP=off` switch makes
  this a two-command A/B once the key is configured): compare the mount-smoke result, the review
  findings and a human look at the grid.
- Whether the review call's judgment is strict enough in practice; its prompt says `pass:false` only
  for a broken criterion or a non-playable game, so cosmetic issues should show as warnings.
- The sandbox image must include `promptplay/mountsmoke.js` (the Dockerfile already copies the whole
  `promptplay/` directory to `./contract`, so a rebuild picks it up; the VM image redeploy is the
  remaining gate, as for any contract change).

## Second pass: why the *regenerated* Sudoku was still unplayable (measured, D59/D60 follow-up)

The first pass fixed the DOM rebuild, but three regenerated builds (`0ad8ac61`, `724a6da1`,
`0734d592` — all `status: tested`, `report.ok: true`) still failed the user's requests. What the
stored spec, source and trace showed:

| # | Finding | Evidence |
| --- | --- | --- |
| 1 | **The user's requests were only `warn`s in the self-review.** The brief's `acceptance` list is derived from `rules/game/limits` only; the remarks ("keypad floats under the clicked cell, not for a given cell; difficulty at the top") and the verbatim quotes live beside it. The review prompt said `pass:false` only for a broken acceptance criterion, so the model named the defect correctly and answered `pass:true` with `severity: "warn"` — and `src/design-compile.js` only repaired on `pass === false && block.length > 0`. | `0ad8ac61` trace: `review: {pass:true, findings:[{severity:"warn", issue:"Difficulty masks are deterministic patterns…"},{severity:"warn", issue:"Digit pad is always visible instead of floating…"}]}` |
| 2 | **A failing review on the last attempt was stored as tested.** The repair condition had `attempt < MAX_ATTEMPTS`; on attempt 3 the loop fell through and saved the build with `review.pass === false` and a `block` finding. | `0734d592` report: `ok:true`, `compile.review.pass:false`, block "game does not enforce the 900-second match limit". |
| 3 | **The cell verbs were never exported, so the replay branch was dead.** `REQUIRED_EXPORTS` has the base eight; `wrapEngineSource` exported only those, while `extractEngineBody` rejects `export` in the body. `typeof engine.place === "function"` was therefore always false in `replayCompiled` and in `sandbox/runner.mjs`'s Sudoku branch. | `0ad8ac61` source ends `export { createState, start, tap, step, isFinished, score, summary, mount };` though the body defines `place/erase/withDifficulty`; importing it raised `mod.withDifficulty is not a function`. |
| 4 | **The plan and restatement never parsed.** Every build had `restatement: {skipped, reason:"unreadable restatement"}` and `plan: null` with no raw text to inspect. `complete()` returned truncated content (non-empty, `finishReason: "length"`) without retrying, and the restate/plan calls asked for only 700/900 tokens; `planOnce` also never recorded reasoning on the `complete()` path. | trace on all three builds; `src/design-llm.js` `complete` returns `first.content` before the `length` retry. |

| 5 | **The build notes and the persisted conventions taught the opposite.** `promptplay/recipes.js` said "Below the grid: a 1–9 pad… difficulty row" and "fixed canonical solution… deterministic"; the spec's stored `brief.conventions` also said the pad sits below the grid, while the new request was only in remarks/quotes. Regenerating sent no `base` (`parentBuildId: null`, `instruction: ""`), so the same prompt produced the same defects. | `spec.brief.conventions[2]`, `report.compile` on all three builds, `scripts/promptplay-design.js` confirm path. |
| 6 | **The engine itself:** `getMask(level)` is `i % divisor < threshold` (easy = every even cell, medium = every third, **hard has 0 givens**, identical every restart); the pad is static; `style.borderTop = "2px"` is invalid CSS and the box-edge test used `i % 9`, not `group.rows/cols`; a duplicate ends the game with no message and a stopped loop; `restart()`/difficulty after game over never reschedule the frame loop. | `/tmp` analysis of `0ad8ac61` (`hard givens=0`), source lines 98–131, 231–276, 303–311, 319–360. |
| 7 | **Diagnostics gaps:** `validateInSandbox` dropped the sandbox's `mount` stats; the review read only the extracted body (no `manifest`/`config`), so it reported `config.maxSeconds` as undefined on a config that sets it; `inspect-builds`' `clearsContent` flagged the one-time `surface.textContent = ""` in `mount()` as a per-frame rebuild. | `src/design-compile.js` `validateInSandbox`/`reviewOnce`, `scripts/inspect-builds.js` `analyze`. |

What changed in the follow-up:

- `wrapEngineSource` appends `place/erase/withDifficulty` to the export list when the body declares
  them; `replayCompiled` returns `cellVerbs` and the sandbox validates with it; `inspect-builds`
  reports `exportsCellVerbs`.
- `reviewOnce` receives `manifest` and `config`; the review prompt marks any violation of the brief
  (acceptance, confirmed assumptions, remarks, conventions, verbatim quotes) as `block`, and
  `pass:false` whenever a `block` exists. `compileDesign` repairs on **any** `block` finding (even
  with `pass:true`) and **returns 422 without storing** when the last attempt still has a blocking
  review.
- `restateOnce`/`planOnce` keep the raw answer in the trace (`restateRaw`/`planRaw`), use 1200 tokens
  and retry once at 2400 when the answer was truncated (`finishReason: "length"`); `planOnce` records
  its reasoning. `reviewRaw` is stored too.
- `validateInSandbox` propagates `mount`/`cellVerbs` into `report.mount`/`report.cellVerbs`.
- `scripts/promptplay-design.js`: confirming a design that already has a build sends that build as
  `base` (a refinement, with `parentBuildId`), and the parent build's review findings travel to the
  next codegen call via `previousRevisions[].reviewFindings`.
- `promptplay/recipes.js` and `promptplay/knowledge.js` now describe the requested Sudoku behaviour
  (top difficulty selector, hidden popover pad under the selected non-given cell, seeded random
  scattered givens with a unique solution, no empty hard board, complete CSS borders from
  `group.rows/cols`, explicit win/lose message, restart/difficulty keep the loop alive).
- Guards: `tests/design-compile.test.js` (block finding repairs with pass:true; last-attempt blocking
  review is 422 and stores nothing; review receives config; mount stats in the report; raw restatement
  stored), `tests/promptplay-recipes.test.js` (wrapper exports cell verbs; notes reject the old
  guidance), `tests/sandbox.test.js` (the replay really exercises the exported cell verbs),
  `tests/promptplay-design-page.test.js` (regenerate sends the previous build as `base`).

Still open: a live regeneration on the same Sudoku spec to confirm the model produces a good puzzle
with the corrected prompts, and the sandbox image redeploy for `mountsmoke.js` / `cellVerbs`.

## Third pass (D61): token budgets, truncation handling and error codes

The next regeneration failed with a bare `replay: Cannot read properties of null (reading 'slice')`
and nothing else, after three undiagnosable attempts. Measured against the live evroc gateway
(`openai/gpt-oss-120b`, 2026-12-16):

| Observation | Evidence |
| --- | --- |
| `chat_template_kwargs:{enable_thinking:false}` is ignored | the same restate prompt at `max_tokens:1200` still produced **3326 reasoning chars**, `finish_reason:"length"`, content 1748 chars (cut-off JSON) → `restatement: skipped (unreadable)` on every build |
| `reasoning_effort:"low"` works | same prompt → `finish:"stop"`, completion 504 tokens, **reasoning 23 tokens**, valid JSON |
| The gateway accepts big budgets | `max_tokens` 32000 and 64000 both answer 200/stop |
| Truncated output was returned as an answer | `complete()` only retried when `content` was null — a non-empty cut-off answer became `missing function step()` |
| Silent size caps bit bigger games | `baseSource` 30k chars, `previousSource` 20k, `brief` 6k, conversation 24k, `MAX_TRACE_RAW` 32k, `MAX_SOURCE_BYTES` 256KB, sandbox child timeout 2.5s, prompt "under about 450 lines" |
| Plan parsing failed on nested JSON | gpt-oss-120b double-escaped `acceptancePlan` objects (`[{\"id\":…}]`) → `parsePlan` returned null |

What changed:

- **Budgets**: codegen default 16000 tokens (`EVROC_CODEGEN_MAX_TOKENS`, `wrangler.jsonc` vars) with
  a `length` retry at double the budget up to `EVROC_CODEGEN_MAX_TOKENS_CAP` (32000); codegen
  timeout 180s (`EVROC_CODEGEN_TIMEOUT_MS`); helper JSON calls (restate/plan/review) 2000 → 4000
  tokens with `reasoning_effort:"low"`; `callModel` sends `reasoning_effort:"low"` when thinking is
  off. `requestCompletion` returns `usage` (prompt/completion/reasoning tokens) and warns when the
  gateway keeps reasoning despite `enable_thinking:false`.
- **Bigger programs**: prompt line hint no longer says 450 lines; `baseSource` 120k chars, `previous`
  80k, `brief` 12k, conversation 48k, `MAX_PROMPT_USER` 200k, `MAX_TRACE_RAW` 128k,
  `MAX_SOURCE_BYTES` 512KB (Worker + sandbox), sandbox child timeout 5s. Every `trace.attempts[]`
  now carries `finishReason`, `usage` and `maxTokens`.
- **Error codes** (`promptplay/errcodes.js`): `model_output_truncated`, `model_unavailable`,
  `sandbox_unavailable`, `contract_missing_function`, `contract_invalid`, `replay_failed`,
  `summary_failed`, `mount_smoke_failed`, `engine_not_deterministic`, `engine_import_failed`,
  `review_blocked`, `source_too_large`. The 422/503 body returns `code`; `attempts[]` carries
  per-attempt `code`/`failures`; the page prints the code (`pp.compileCode`) and logs the failure
  trace to the console with the attempt list.
- **Sandbox**: `runner.mjs` returns `codes`/`failures` with the failing verb, the generated line and
  its source snippet (`place(state, 1) threw: … (engine line 412: "const board = state.board.slice();")`),
  wraps syntax errors as `engine_import_failed`, and replays twice to reject a pure verb that calls
  `Math.random` (`engine_not_deterministic`). `replayCompiled` now calls `withDifficulty` before
  `place`/`erase` and labels every verb call; `mountsmoke.js` keeps stacks so mount errors get a line.
- **Diagnostics**: failed compiles are stored in `compile_failures` (migration 0014) with code,
  errors, spec and bounded attempt trace; `npm run inspect:builds -- --latest-failure` dumps them;
  `compileDesign` logs `console.error("[compile-failed]", …)` and `wrangler.jsonc` enables
  observability so those logs are searchable.
- **Plan prompt** asks for flat `"<id>: <how>"` strings; `parsePlan` accepts both forms and repairs
  the double-escaped `acceptancePlan` value.

Guards: `tests/design-llm.test.js` (truncated content retries with doubled budget + cap; usage;
`reasoning_effort`), `tests/design-compile.test.js` (`model_output_truncated`, sandbox code/failures,
review_blocked code, `compile_failures` row), `tests/sandbox.test.js` (verb + line/snippet,
`Math.random` in `withDifficulty`, mount-smoke line, structured import failure),
`tests/promptplay-recipes.test.js` (replay order/error label, flat and escaped plan parsing,
inspect-builds failure helpers), `tests/promptplay-design-page.test.js` (code + de-duplicated reasons).

## Fourth pass (D62): the system, not one bug — host contract, ui kit, deterministic checks

The next compile failed with `review_blocked` on "3×3 groups do not have a thicker border". The
trace (`compile_failures` / `inspect:builds --latest-failure`) showed **three root causes**, not one
bad rule:

| # | Root cause | Evidence |
| --- | --- | --- |
| 1 | **Host DOM contract was implicit and the test double diverged from the real frame.** The iframe provides only `#game-surface`, `#game-score`, `#game-restart` (`scripts/game-frame.js`), but all three attempts queried `doc.getElementById("difficulty-selector")` and `#game-message` — null in production, so the difficulty selector and the win/lose message never existed. The fake DOM also had an extra `#game-status` and lacked `classList`, so attempt 1 failed on `popover.classList.add("hidden")` (valid browser code) and the model removed `classList` from later attempts. | `att1..3.js` lines ~265 `getElementById('difficulty-selector')`; attempt 1 error `mount: Cannot read properties of undefined (reading 'add') (engine line 424)` |
| 2 | **The spec knowledge was not reusable.** The hand-written Sudoku baseline already draws box borders correctly (`generate.js:1049-1056`) and the model was shown only a 3×3 tap `REFERENCE_ENGINE` plus a vague "border on the box edges" sentence. All three attempts wrote `border:2px` on every cell. | `att1.js:293`, `att2.js:290`, `att3.js:297` |
| 3 | **Verification was generic and the LLM review was serial/unreliable.** No deterministic check read the DOM, so a missing difficulty control passed mount smoke (`if (diffContainer)` guard) and review missed it. Review attempt 2 reported only `lose-rule`; the border finding surfaced on attempt 3 — the last one — so the writer never received it. | trace attempts #2/#3 reviews, both 1 finding each |

What changed:

- **One host contract, one DOM.** `promptplay/contract.js` states the document holds ONLY the three
  ids and names the `ui` kit as `mount`'s 4th argument; `promptplay/mountsmoke.js` now creates
  exactly those three elements (no `#game-status`) and implements `classList`, `dataset`,
  `offset*`, `getBoundingClientRect`, `getComputedStyle`, `parentElement`, `closest/matches`,
  `insertBefore`, `window.innerWidth/Height`, … — and records every `getElementById` lookup so an
  unknown host id that the engine never built becomes a failure.
- **Pre-installed ui kit** (`promptplay/uikit.js`): `ui.grid` (correct thick box edges + shade),
  `ui.difficultyBar`, `ui.popover` (hidden by default, positioned under the anchor), `ui.status`,
  `ui.rng`, `ui.shuffle`. It is loaded by the sandbox runner and injected into the iframe
  (`scripts/game-frame.js` serializes the factory into the init message; CSP allows `blob:` imports),
  so browser and tests run the same code. The pages (`account/studio/index.html`, `g/index.html`)
  load `/promptplay/uikit.js`.
- **Deterministic convention checks** (`promptplay/uichecks.js`), run by the sandbox right after
  mount and before any click: `unknown_host_element`, `ui_grid_missing`, `ui_difficulty_missing`,
  `ui_difficulty_not_on_top`, `ui_pad_missing`, `ui_popover_visible_initially`,
  `convention_group_border_missing` (flat identical borders / thin box edge),
  `convention_group_shade_missing`. Failures already carry codes and go into the writer's next
  attempt.
- **A complete cell-game reference** (`REFERENCE_CELL_ENGINE`, included in CONTRACT_TEXT) that
  uses the kit and passes validate + mount smoke + convention checks in the tests.
- **Review prompt**: must report EVERY finding in one pass, gets the conventions list and the host
  DOM / kit rules, and the repair list was widened to 6; attempts default to **4**
  (`EVROC_CODEGEN_MAX_ATTEMPTS`, max 6) so a finding first seen on attempt 3 still gets a repair.

Regression proof: running the three real failed engines through the new sandbox rejects each with
`unknown_host_element` ×2, `ui_difficulty_missing`, `convention_group_border_missing`; attempt 1 no
longer fails on `classList`. Guards: `tests/promptplay-mountsmoke.test.js` (DOM APIs, lookups),
`tests/sandbox.test.js` (reference cell engine passes; unknown host id / flat border rejected),
`tests/promptplay-recipes.test.js` (ui kit, contract text, review prompt),
`tests/game-frame.test.js` (kit source in init), `tests/design-compile.test.js` (attempt budget 4).

## Follow-up (D63): the static DOM is not enough — a click script and the other mechanics

The D62 checks read the mounted DOM but never clicked it, and only for `grid-deduction`. Two holes
were left:

| # | Hole | Effect |
| --- | --- | --- |
| 1 | Convention checks only inspected the static DOM. | A mount that built the kit (grid, pad, difficulty bar) but wired `onCell`/`onDigit` to nothing looked perfect — and was unplayable. |
| 2 | `sliding-blocks` and `falling-blocks` had no deterministic check at all (only buildNotes prose). | An engine that mounted an empty surface, or a falling-blocks board with no visible score, passed validate + mount smoke. |
| 3 | The fake DOM dispatched a click only to the target's own `click` listeners, with no `target` and no bubbling, and `matchesSelector` knew no attribute selectors. | An engine that delegated clicks (`board.addEventListener("click", (e) => e.target.closest("[data-cell]"))`) would fail a click script even though it works in the frame. |

What changed:

- **`promptplay/uichecks.js` → `interact(ctx)`**, run by the mount smoke right after `run()` passed
  and before the generic click: on a `grid-deduction` board it clicks a **given** cell (the pad must
  stay hidden), an **editable** cell (the pad must open), then the pad's **digit** (the cell's text
  must become that digit). Failures carry `ui_cell_interaction_failed` and a message naming the
  wiring (`ui.grid`'s `onCell` → `tap` + `show`, `ui.popover`'s `onDigit` → `place` + re-render).
- **`run()` covers the other mechanics**: `sliding-blocks` must render at least the 20 cells of the
  4×5 board, `falling-blocks` at least the 200 cells of the 10×20 well (the same fixed board the
  platform's own falling-blocks engine renders; the spec's `board.size` is a column count there and
  a cell count for sliding, so it is not the expected node count), and a falling-blocks `#game-score`
  that is empty after mount fails with `ui_score_missing`. Both reuse `ui_grid_missing` for a blank
  surface. The checks count element leaves inside `#game-surface`, so `ui.grid` (row-major
  `[data-cell]` buttons), a flat list of cells, or nested row containers all pass.
- **`promptplay/mountsmoke.js`**: `run()` calls `options.interact` (passing `pump`) once the
  convention checks are clean; `node.click()` now bubbles a `click` with `target`/`currentTarget`,
  honours `stopPropagation()` and `onclick`, `matchesSelector` supports `tag`, `#id`, `.class`,
  `[attr]` and `[attr="value"]` parts, and nodes have a real `querySelector` / `querySelectorAll`.
- **`sandbox/runner.mjs`** passes `interact: uichecks.interact` along with `checks`.
- **Prompts**: `CONTRACT_TEXT` gained a "Click script" line and the `sliding-blocks` /
  `falling-blocks` build notes state the rendered-board and `#game-score` obligations.
- **`promptplay/errcodes.js`**: `ui_cell_interaction_failed`, `ui_score_missing`.

Guards: `tests/promptplay-mountsmoke.test.js` (reference cell engine passes the click script;
unwired `onCell`, unwired `onDigit` and pad-on-given-cell each rejected; sliding/falling blank board
and empty score rejected; bubbled click + `closest("[data-cell]")` + `stopPropagation`),
`tests/sandbox.test.js` (the unwired digit click is rejected end-to-end with
`ui_cell_interaction_failed`; a sliding-blocks engine that mounts an empty surface is rejected with
`ui_grid_missing`; a pure verb calling the mount-only `ui` is a structured `contract_invalid`).

### Live A/B (same model, same specs)

`npm run ab:codegen` (`scripts/codegen-ab.js`) runs one design through the real
`handleDesignCompile` twice — the loop on (default) and `EVROC_CODEGEN_LOOP=off` — against the real
model (`openai/gpt-oss-120b`) and a sandbox running this contract (D63). It uses an in-memory DB
stub, so nothing is written to `builds` or `compile_failures`.

| Spec | Arm | Attempts | Result | Time | Tokens |
| --- | --- | --- | --- | --- | --- |
| sample Sudoku (`schema.sampleDesign()`) | loop-on | 1 | ok; review pass, 0 findings; mount 102 nodes; cellVerbs | 29.6 s | 17.8k |
| sample Sudoku | loop-off | 1 | ok; mount 102 nodes; cellVerbs | 19.2 s | 13.2k |
| Falling Blocks (catalogue preset) | loop-on | 2 | ok: attempt 1 `sandbox_internal_error` (`ui is not defined` in a pure verb), attempt 2 repaired; review pass; mount 227 nodes | 46.6 s | 32.2k |
| Falling Blocks | loop-off | 1 | ok; mount 227 nodes | 28.3 s | 15.1k |

What this says, and what it does not: both arms now produce engines that pass the contract, the
replay, the mount smoke and the D62/D63 checks — the largest quality jump came from the
contract/kit/checks, not from the loop's extra calls. On these single samples the loop cost
~35–55% more tokens and ~50–65% more time; its measurable value showed on falling-blocks, where
attempt 1 failed and the loop repaired it on attempt 2 (the loop-off sample happened to pass on its
first attempt). One sample per arm is noise-sensitive: the restatement gate itself can answer 409
`needs_clarification` (seen on an inconsistent hand-edited spec), and `EVROC_CODEGEN_LOOP=off`
still runs the same sandbox checks — this is a loop A/B, not a before/after of the whole D59–D63
series.

Found while running it: `generate.validatePackage` runs the engine's pure verbs outside the
runner's try/catch, so a pure verb that used the mount-only `ui` (falling-blocks attempt 1) surfaced
as `sandbox_internal_error: ui is not defined`. The runner wraps it now and reports
`contract_invalid` with the generated line (`validatePackage threw: … (engine line N: …)`), so the
writer's next attempt and `compile_failures` get the true code. Guard:
`tests/sandbox.test.js` (a pure verb calling `ui.rng(1)`).

Still open: `interact` clicks only a cell game's grid/pad (sliding/falling interaction — a piece
click or a keyboard drop — is not scripted yet), and the `sliding-blocks` / `falling-blocks` checks
only prove the board is rendered, not that a move changes it. `scripts/inspect-builds.js`'s
`suggestsPerFrameRebuild` used to flag both falling-blocks engines' `render()` because it clears the
status line with `textContent = ""`; since D66 the clear only counts when the same helper body also
refills (creates or appends nodes), and the scan stops at the helper's own closing brace — the mount
smoke is still the authority on a real rebuild.

## Follow-up (D66): the engine fought the frame for chrome, and `restart()` was an untested promise

Two defects survived the D62/D63 checks, because both are about *who owns the shell* and *what
happens after the match*:

| # | Hole | Effect |
| --- | --- | --- |
| 1 | The kit built the chrome but nothing forbade building it again. | An engine that drew its own top bar, difficulty selector, HUD, footer, restart button or result card passed every check — and the player saw two top bars, a HUD the frame had already drawn and a restart button that fought the real one. |
| 2 | `restart()` was never called by any script. | A restart that repainted a finished match (or reset the state but left the finished loop dead) validated cleanly; the player got a frozen board after "Play again". |

What changed:

- **`engine-contract-6`** (`promptplay/contract.js`): the host document is the frame's shell
  (`#pp-shell`, `#pp-top` with `#pp-difficulty` / `#pp-hud` > `#game-score`, the `#game-surface`
  stage, `#pp-footer` with `#pp-status` / `#pp-controls` > `#game-restart`, the `#pp-overlay` card).
  `mount(doc, win, labels, ui)` binds it with `const view = ui.shell({ doc, labels, levels, value,
  onChange, onRestart })`, appends only its board to `view.stage`, writes the HUD through
  `view.hud.set(...)` and the win/lose state through `view.setResult(...)` / `view.hideResult()`;
  `restart()` must reset to a fresh RUNNING state, hide the card and re-arm the frame loop. Both
  reference engines, the three recipes in `promptplay/recipes.js` and the recorded Snake fixture are
  rewritten on the shell, and the review prompt makes a duplicated chrome, a non-frame
  `getElementById` and a dead restart/loop block findings.
- **`promptplay/uichecks.js`**: a difficulty/level control outside `#pp-difficulty` fails
  `ui_shell_missing` (the check walks the mounted nodes and asks whether the slot is an ancestor).
- **`promptplay/mountsmoke.js`**: the smoke now *runs the match out* on one monotonic clock at 50 ms
  a frame, then calls `handle.restart()` and reports `restart_not_resetting` (the state is still
  `over`/`won`/…, or the card is still open) and `loop_not_rearmed` (an engine that ever scheduled a
  frame has none after restart). Restarting a fresh match proves nothing, which is why the run-out
  comes first; a click-only engine (`sawLoop === false`) is not asked to re-arm a loop, and a
  clockless engine only gets the "restart must not kill a live loop" half. The run-out budget is
  `maxSeconds * 20 + 40` frames capped at 20 000 (~55 ms for a 15-minute match): the first version
  capped at 6000 (300 s), so a 900-second match never finished and the check quietly passed —
  measured on the sample design, whose `limits.matchSeconds` is 900. `stats.ranOut` records whether
  the match actually reached its end.
- **`promptplay/errcodes.js`**: `ui_shell_missing`, `restart_not_resetting`, `loop_not_rearmed`.
- **`scripts/inspect-builds.js`**: the advisory analysis reads its per-frame-rebuild signals from
  each helper's own brace-matched body instead of a fixed character window (which crossed `loop()`'s
  closing brace and read `mount()`'s `createElement`), and a clear only counts when the same body
  refills — no built-in engine is flagged any more.

Guards: `tests/promptplay-mountsmoke.test.js` (the reference shape passes; a restart that leaves
`over` fails `restart_not_resetting`; a restart that does not re-request a frame fails
`loop_not_rearmed`; a 900-second match is still run out), `tests/promptplay-shell.test.js` (a
difficulty bar inside the stage fails `ui_shell_missing`), `tests/sandbox.test.js` (a real child
process returns all three codes for the three broken shapes and the intact reference engine still
validates), `tests/promptplay-recipes.test.js` (contract text and reference engine),
`tests/promptplay-build.test.js` (the inspector flags no built-in engine), `tests/fixtures/snake-compiled.mjs`.

Still open (a separate unit, not on any production path): the four pre-D51 baseline engines inside
`promptplay/generate.js` (generic, sliding-blocks, sudoku, falling-blocks) still build their own
chrome and predate the shell, so mounting one fails today's smoke — the click probe, and for the
Sudoku baseline `ui_shell_missing` and `ui_pad_missing` as well. They are not migrated here: D51
made the compiled engine the only generation path, `POST /api/design/generate` answers manifest + ui
only (never the engine code) and nothing in the Studio or the public game pages calls it. The
endpoint itself still works (its package gate is `generate.validatePackage`, which does not mount).


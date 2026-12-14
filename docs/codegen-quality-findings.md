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

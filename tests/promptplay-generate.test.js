const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");
const generate = require("../promptplay/generate.js");

/**
 * Contract tests for the PromptPlay *generation* layer (stage B, part ①): a confirmed design `spec`
 * → a runnable `browser-1` game package (promptplay/generate.js). These run in node (no DOM, no
 * network, no container — the local loop is node only, P8): the generator is pure and the engine is
 * exercised like the built-in games' (tests/game-catalog.test.js), proving "pure and bounded" by
 * running it (D6/D7) instead of static-analysing it.
 */

/** The confirmed, all-green reference design (every field green — promptplay/schema.js). */
function confirmedSpec() {
  return schema.sampleDesign();
}

/**
 * The sample is a Sudoku now (D50), so the generic-tap tests ask for the tap baseline explicitly.
 * The sample's fields are still all green; only its mechanic changes.
 */
function tapSpec() {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "tap";
  return spec;
}

/** A spec that is all-green except one blanked field — the confirm gate must refuse it. */
function incompleteSpec() {
  const spec = schema.sampleDesign();
  spec.meta.name = ""; // blanking the name turns it red/empty → not complete
  return spec;
}

/** A fresh, not-complete spec (the emptyDesign is not all-green). */
function draftSpec() {
  return schema.emptyDesign();
}

/** A seeded rng for the tests: a fixed sequence, so two runs with it are identical (D6). */
function seededRng() {
  let i = 7;
  return () => {
    i = (i * 1103515245 + 12345) & 0x7fffffff;
    return i / 0x7fffffff;
  };
}

/** Run a generated engine to its bounded end, returning the final state (the match is bounded, D7). */
function runToCompletion(engine) {
  let state = engine.createState();
  state = engine.start(state);
  let guard = 0;
  while (!engine.isFinished(state) && guard < 2_000_000) {
    state = engine.step(state, 0.05, seededRng());
    guard += 1;
  }
  return { state, guard };
}

test("a confirmed, all-green design generates a valid browser-1 package", () => {
  const result = generate.generatePackage(confirmedSpec());
  assert.equal(result.ok, true, result.errors.join("; "));
  assert.equal(result.kind, "baseline");
  assert.ok(result.package, "a generated package is returned");

  const { manifest } = result.package;
  assert.equal(manifest.host, "browser");
  assert.equal(manifest.runtime, "browser-1");
  assert.equal(manifest.mode, "solo");
  assert.deepEqual(manifest.players, { min: 1, max: 1 });
  assert.equal(manifest.name, "Sudoku");
  assert.equal(manifest.id, "sudoku-20261207-0001");
});

test("generation is refused when the design is not all-green (the confirm gate, mirrored)", () => {
  const result = generate.generatePackage(draftSpec());
  assert.equal(result.ok, false);
  assert.equal(result.kind, "refused");
  assert.match(result.reason, /not complete/i);
});

test("canGenerate agrees with the design confirm gate", () => {
  assert.equal(generate.canGenerate(confirmedSpec()), true);
  assert.equal(generate.canGenerate(draftSpec()), false);
  assert.equal(generate.canGenerate(incompleteSpec()), false);
});

test("the generated engine is the browser-1 surface the catalogue expects", () => {
  const { package: pkg } = generate.generatePackage(confirmedSpec());
  const { engine } = pkg;
  for (const name of ["createState", "isFinished", "summary", "mount"]) {
    assert.equal(typeof engine[name], "function", `engine exports ${name}()`);
  }
  // The engine manifest does not drift from the package manifest (the same guard the catalogue test).
  assert.deepEqual(engine.manifest, pkg.manifest);
});

test("the generated engine is pure and bounded: it ends within its deadline (D6/D7)", () => {
  const { engine } = generate.generatePackage(confirmedSpec()).package;
  const { state, guard } = runToCompletion(engine);
  // It ends (a bounded match), not running to the guard.
  assert.ok(guard < 2_000_000, "the match is bounded, it ended on its own");
  assert.equal(engine.isFinished(state), true);
  // The deadline (the sample's pacing, 900s) bounds the run.
  assert.equal(state.maxSeconds, 900);
  assert.equal(Math.round((state.endedAt ?? 0) * 1000), 900_000);
});

test("the generated engine is deterministic from a seeded rng (D6): two runs match", () => {
  const { engine } = generate.generatePackage(confirmedSpec()).package;
  const first = runToCompletion(engine);
  const second = runToCompletion(engine);
  // Same seeded rng, same deadline → byte-identical final state.
  assert.deepEqual(first.state, second.state);
});

test("a tap scores and the clock advances while running", () => {
  const { engine } = generate.generatePackage(tapSpec()).package;
  let state = engine.createState();
  assert.equal(state.phase, "ready");
  state = engine.start(state);
  assert.equal(state.phase, "running");
  state = engine.tap(state);
  assert.equal(state.hits, 1);
  assert.equal(state.score, 1); // scoring model "score"
  const before = state.elapsed;
  state = engine.step(state, 0.05, seededRng());
  assert.ok(state.elapsed > before, "step advances the clock");
});

test("the scoring model the spec carries is honoured by the engine", () => {
  const attemptsSpec = tapSpec();
  attemptsSpec.rules.scoring.model = "attempts";
  const { engine } = generate.generatePackage(attemptsSpec).package;
  let state = engine.createState();
  state = engine.start(state);
  state = engine.tap(state);
  state = engine.tap(state);
  assert.equal(engine.score(state), 2); // "attempts" → hits
});

test("validatePackage decides validity, never self-reports it: a broken package fails", () => {
  const { package: pkg } = generate.generatePackage(confirmedSpec());
  assert.equal(generate.validatePackage(pkg).ok, true);

  // A package whose engine is missing a verb is refused.
  const broken = { ...pkg, engine: { ...pkg.engine, tap: undefined } };
  assert.equal(generate.validatePackage(broken).ok, false);

  // A package whose manifest drifts from the runtime is refused.
  const drifted = { ...pkg, manifest: { ...pkg.manifest, runtime: "1" } };
  assert.equal(generate.validatePackage(drifted).ok, false);
});

test("a package that tries to carry a status is refused (the validators decide, not the producer)", () => {
  const { package: pkg } = generate.generatePackage(confirmedSpec());
  assert.equal(pkg.status, undefined);
  assert.equal(pkg.isComplete, undefined);
  const sneaky = { ...pkg, status: "green" };
  assert.equal(generate.validatePackage(sneaky).ok, false);
});

test("generation is idempotent in shape: two generations of one spec agree", () => {
  const a = generate.generatePackage(confirmedSpec());
  const b = generate.generatePackage(confirmedSpec());
  assert.equal(a.ok, b.ok);
  assert.deepEqual(a.package.manifest, b.package.manifest);
  assert.deepEqual(a.package.ui, b.package.ui);
});

/** Step an engine until it finishes (the match is bounded, D7), with a guard against a runaway. */
function stepUntilFinished(engine, state, rng) {
  let current = state;
  let guard = 0;
  while (!engine.isFinished(current) && guard < 2000) {
    current = engine.step(current, 0.05, rng);
    guard += 1;
  }
  return current;
}

test("the design's own target is a real win: reaching it ends the run won (D44)", () => {
  const spec = tapSpec();
  spec.rules.goal = { kind: "collect", target: 3, perLevel: 0, levels: 0 };
  const engine = generate.generatePackage(spec).package.engine;

  let state = engine.start(engine.createState());
  assert.equal(state.target, 3, "the target reaches the engine");
  assert.equal(state.won, false);

  state = engine.tap(state);
  state = engine.tap(state);
  assert.equal(engine.isFinished(state), false, "two of three is not a win");
  state = engine.tap(state);
  assert.equal(engine.isFinished(state), true);
  assert.equal(state.won, true);
  assert.equal(engine.summary(state).won, true);
  assert.equal(engine.summary(state).target, 3);
});

test("without a goal nothing is invented: taps never win, only the clock ends the run", () => {
  const engine = generate.generatePackage(tapSpec()).package.engine;
  let state = engine.start(engine.createState());
  assert.equal(state.target, 0);
  for (let index = 0; index < 20; index += 1) state = engine.tap(state);
  assert.equal(state.won, false, "a design with no stated goal has no target to reach");
  assert.equal(engine.isFinished(state), false);
});

test("surviving is a win only when the design says survive, and the clock actually runs out", () => {
  const survive = tapSpec();
  survive.rules.goal = { kind: "survive", target: 0, perLevel: 0, levels: 0 };
  survive.limits.matchSeconds = 1;
  const engine = generate.generatePackage(survive).package.engine;
  const survived = stepUntilFinished(engine, engine.start(engine.createState()), seededRng());
  assert.equal(survived.phase, "over");
  assert.equal(survived.won, true, "the design's goal was survival");

  const timed = tapSpec();
  timed.limits.matchSeconds = 1; // no goal at all
  const other = generate.generatePackage(timed).package.engine;
  const ended = stepUntilFinished(other, other.start(other.createState()), seededRng());
  assert.equal(ended.phase, "over");
  assert.equal(ended.won, false, "a design without a goal does not hand out wins");
});

test("clear N rows is the falling-blocks target, and a lock can win the run (D44)", () => {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "falling-blocks";
  spec.game.board = { layout: "grid", size: 200 };
  spec.rules.goal = { kind: "clear", target: 1, perLevel: 0, levels: 0 };
  const engine = generate.generatePackage(spec).package.engine;

  // A board with one column empty across four rows, and a vertical I about to land in it.
  const start = engine.start(engine.createState());
  const board = start.board.map((row, y) => row.map((cell, x) => (y >= 16 && x > 0 ? "X" : "")));
  const aboutToLock = { ...start, board, active: { type: "I", rot: 1, x: 0, y: 16 } };

  const won = engine.softDrop(aboutToLock, seededRng());
  assert.ok(won.lines >= 1, "the rows were cleared");
  assert.equal(won.phase, "over");
  assert.equal(won.won, true);
  assert.equal(engine.summary(won).won, true);

  // The same lock with an unreachable target keeps playing: the goal never fires by itself.
  const patient = schema.sampleDesign();
  patient.rules.mechanicKind = "falling-blocks";
  patient.game.board = { layout: "grid", size: 200 };
  patient.rules.goal = { kind: "clear", target: 999, perLevel: 0, levels: 0 };
  const other = generate.generatePackage(patient).package.engine;
  const started = other.start(other.createState());
  const otherBoard = started.board.map((row, y) => row.map((cell, x) => (y >= 16 && x > 0 ? "X" : "")));
  const stillPlaying = other.softDrop({ ...started, board: otherBoard, active: { type: "I", rot: 1, x: 0, y: 16 } }, seededRng());
  assert.equal(stillPlaying.won, false);
  assert.equal(stillPlaying.phase, "running", "999 rows is not a win yet");
});

test("the scale baseline travels in config.look and the UI (D55)", () => {
  const sudoku = schema.sampleDesign();
  sudoku.rules.mechanicKind = "grid-deduction";
  const config = generate.engineConfig(sudoku);
  assert.equal(config.look.cell.px, 36);
  assert.deepEqual(config.board.groups, { cols: 3, rows: 3 }, "the 3×3 grouping is a runtime constant");
  assert.equal(config.look.group.borderPx, 2);
  assert.equal(config.look.group.shade, true);
  assert.deepEqual(generate.buildUi(sudoku).look, config.look, "ui.json documents the same numbers");

  // A sparse override from the brief changes the constants — "a bit smaller" is a number now.
  sudoku.brief.base = { cell: { px: 30 }, surface: { maxWidthPx: 320 } };
  const smaller = generate.engineConfig(sudoku);
  assert.equal(smaller.look.cell.px, 30);
  assert.equal(smaller.look.surface.maxWidthPx, 320);
  assert.equal(smaller.look.surface.maxHeightPx, 480);

  // A mechanic without a catalogue entry still gets a generic baseline (grid → 40px cells, 1×1).
  const generic = tapSpec();
  const plain = generate.engineConfig(generic);
  assert.equal(plain.look.cell.px, 40);
  assert.deepEqual(plain.board.groups, { cols: 1, rows: 1 });
});
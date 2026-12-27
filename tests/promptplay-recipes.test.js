const test = require("node:test");
const assert = require("node:assert/strict");
const contract = require("../promptplay/contract.js");
const recipes = require("../promptplay/recipes.js");
const schema = require("../promptplay/schema.js");

/**
 * The codegen quality unit (D59/D60): per-mechanic build notes, the cell-game verbs in the canonical
 * replay, and the plan / review prompt shapes that make the builder a small loop.
 */

test("a cell game's canonical replay exercises place, erase and withDifficulty when defined", () => {
  const calls = [];
  const engine = {
    createState: () => ({ phase: "ready", elapsed: 0, maxSeconds: 60, selected: null }),
    start: (state) => ({ ...state, phase: "running" }),
    tap: (state, x, y) => { calls.push(["tap", x, y]); return { ...state, selected: { x, y } }; },
    place: (state, value) => { calls.push(["place", value]); return { ...state, placed: value }; },
    erase: (state) => { calls.push(["erase"]); return { ...state, placed: 0 }; },
    withDifficulty: (state, level) => { calls.push(["withDifficulty", level]); return { ...state, difficulty: level }; },
    step: (state, dt) => ({ ...state, elapsed: state.elapsed + Math.min(dt, 0.05) }),
  };
  const played = contract.replayCompiled(engine);
  assert.ok(calls.some(([name]) => name === "place"), "place ran in the replay");
  assert.ok(calls.some(([name]) => name === "erase"));
  assert.ok(calls.some(([name]) => name === "withDifficulty"));
  assert.equal(played.state.difficulty, "medium", "the replay switched difficulty");
  assert.equal(played.frames, 103);

  // An engine without the cell verbs replays exactly as before.
  const plainCalls = [];
  const plain = {
    createState: () => ({ phase: "ready", elapsed: 0, maxSeconds: 60 }),
    start: (state) => ({ ...state, phase: "running" }),
    tap: (state, x, y) => { plainCalls.push(["tap", x, y]); return state; },
    step: (state, dt) => ({ ...state, elapsed: state.elapsed + Math.min(dt, 0.05) }),
  };
  contract.replayCompiled(plain);
  assert.equal(plainCalls.length, 3, "tap-only engines keep the three-tap replay");
});

test("the canonical replay gives a cell game a puzzle first and names the failing verb (D61)", () => {
  const order = [];
  const engine = {
    createState: () => { order.push("createState"); return { phase: "ready", elapsed: 0, maxSeconds: 60 }; },
    start: (state) => { order.push("start"); return { ...state, phase: "running" }; },
    tap: (state) => { order.push("tap"); return state; },
    withDifficulty: (state, level) => { order.push(`withDifficulty:${level}`); return { ...state, difficulty: level }; },
    place: (state) => { order.push("place"); return state; },
    erase: (state) => { order.push("erase"); return state; },
    step: (state, dt) => ({ ...state, elapsed: state.elapsed + Math.min(dt, 0.05) }),
  };
  contract.replayCompiled(engine);
  assert.ok(
    order.indexOf("withDifficulty:medium") > -1 && order.indexOf("withDifficulty:medium") < order.indexOf("place"),
    `withDifficulty runs before place: ${order.join(" → ")}`,
  );

  const broken = {
    ...engine,
    place: () => { throw new TypeError("Cannot read properties of null (reading 'slice')"); },
  };
  assert.throws(
    () => contract.replayCompiled(broken),
    /place\(state, 1\) threw: Cannot read properties of null \(reading 'slice'\)/,
  );
  const badReturn = { ...engine, tap: () => undefined };
  assert.throws(() => contract.replayCompiled(badReturn), /tap\(state, 0, 0\) returned undefined/);
});

test("the ui kit builds grouped grids with thick box edges, difficulty bar, popover and status (D62)", () => {
  const ui = require("../promptplay/uikit.js");
  const mountSmoke = require("../promptplay/mountsmoke.js");
  const host = mountSmoke.makeDocument();
  const grid = ui.grid({ doc: host.document, rows: 9, cols: 9, groupCols: 3, groupRows: 3, cellPx: 36, gapPx: 2, groupBorderPx: 2, shade: true });
  assert.equal(grid.cells.length, 81);
  assert.match(grid.cells[3].getAttribute("style"), /border-left:2px solid/);
  assert.match(grid.cells[1].getAttribute("style"), /border-left:1px solid/);
  assert.equal(grid.cells[0].getAttribute("data-cell"), "0,0");
  const diff = ui.difficultyBar({ doc: host.document, levels: ["easy", "medium", "hard"], onChange: () => {} });
  assert.equal(diff.buttons.length, 3);
  assert.equal(diff.buttons[0].getAttribute("data-level"), "easy");
  const pad = ui.popover({ doc: host.document });
  assert.equal(pad.isOpen(), false);
  assert.equal(pad.root.getAttribute("data-open"), "false");
  pad.show(grid.cells[0]);
  assert.equal(pad.isOpen(), true);
  pad.hide();
  assert.equal(pad.isOpen(), false);
  const status = ui.status({ doc: host.document });
  status.set("Solved!");
  assert.equal(status.root.textContent, "Solved!");
  const rng = ui.rng(7);
  const value = rng();
  assert.ok(value >= 0 && value <= 1);
  assert.equal(ui.shuffle([1, 2, 3, 4], 7).length, 4);
});

test("the contract tells the writer the host DOM, the ui kit and the grouped-border rule (D62/D64)", () => {
  assert.match(contract.CONTRACT_TEXT, /the frame owns the chrome, D64/);
  assert.match(contract.CONTRACT_TEXT, /ui\.shell\(/);
  assert.match(contract.CONTRACT_TEXT, /ui\.grid\(/);
  assert.match(contract.CONTRACT_TEXT, /never give every cell the group border width/i);
  assert.match(contract.CONTRACT_TEXT, /fails `ui_shell_missing`/);
  assert.match(contract.CONTRACT_TEXT, /fails `restart_not_resetting`/);
  assert.match(contract.CONTRACT_TEXT, /fails `loop_not_rearmed`/);
  assert.match(contract.CONTRACT_TEXT, /REFERENCE CELL GAME/);
  // D64: the reference cell game no longer hand-builds its chrome — ui.shell owns the top bar,
  // so ui.difficultyBar is gone from it; the board and the pad still come from the kit.
  assert.ok(contract.REFERENCE_CELL_ENGINE.includes("ui.shell("));
  assert.ok(contract.REFERENCE_CELL_ENGINE.includes("ui.grid("));
  assert.ok(contract.REFERENCE_CELL_ENGINE.includes("ui.popover("));
  assert.ok(!contract.REFERENCE_CELL_ENGINE.includes("ui.difficultyBar("));
  const notes = recipes.forCodegen(schema.sampleDesign());
  assert.match(notes, /ui\.grid/);
  assert.match(notes, /never give every cell the group border width/);
  const review = contract.buildReviewPrompt({ spec: schema.sampleDesign(), conventions: ["boxes are bordered"], source: "x" });
  assert.match(review.system, /EVERY finding/);
  assert.match(review.system, /#difficulty-selector/);
  assert.match(review.user, /"conventions":\["boxes are bordered"\]/);
});

test("the build inspector flags the old per-frame rebuild and reports the Sudoku verbs (D59)", () => {
  const inspect = require("../scripts/inspect-builds.js");
  const old = `
function mount(doc, win) {
  function render() { surface.textContent = ""; const cell = doc.createElement("button"); surface.append(cell); }
  function loop() { render(); raf = win.requestAnimationFrame(loop); }
}`;
  const analysis = inspect.analyze(old);
  assert.equal(analysis.usesFrameLoop, true);
  assert.equal(analysis.clearsContent, true);
  assert.equal(analysis.suggestsPerFrameRebuild, true);
  assert.equal(analysis.hasPlace, false);
  assert.equal(analysis.usesLook, false);

  const modern = `
function place(state, digit) { return state; }
function erase(state) { return state; }
function withDifficulty(state, level) { return state; }
function mount(doc, win) {
  const cell = doc.createElement("button");
  const style = "width:" + config.look.cell.px + "px";
  function loop() { cell.textContent = "1"; raf = win.requestAnimationFrame(loop); }
}`;
  const good = inspect.analyze(modern);
  assert.equal(good.suggestsPerFrameRebuild, false);
  assert.equal(good.hasPlace, true);
  assert.equal(good.hasErase, true);
  assert.equal(good.hasWithDifficulty, true);
  assert.equal(good.usesLook, true);

  // The wrapper's export list decides whether the replay can call the cell verbs (D59).
  const wrapped = contract.wrapEngineSource({ manifest: { id: "game" }, config: { maxSeconds: 60 }, body: modern });
  const shipped = inspect.analyze(wrapped);
  assert.equal(shipped.exportsCellVerbs, true);
  assert.equal(shipped.suggestsPerFrameRebuild, false, "a one-time surface clear in mount() is not a rebuild");

  const sql = inspect.sqlFor({ latest: "grid-deduction" }, 3);
  assert.match(sql, /json_extract\(spec, '\$\.rules\.mechanicKind'\) = 'grid-deduction'/);
  assert.match(sql, /LIMIT 3/);
  assert.equal(inspect.sqlFor({}, 3), null);
  assert.deepEqual(inspect.parseArgs(["--design", "d-1", "--local", "--limit", "2"]), { local: true, limit: 2, out: "/tmp/fyelan-builds.json", design: "d-1" });

  // Failed compiles (0014) are readable too.
  assert.match(inspect.sqlForFailures({ design: "d-1" }, 2), /FROM compile_failures WHERE design_id = 'd-1'/);
  assert.match(inspect.sqlForFailures({}, 3), /FROM compile_failures ORDER BY created_at DESC LIMIT 3/);
  assert.equal(inspect.parseArgs(["--latest-failure"]).latestFailure, true);
  const failure = inspect.failureEntryOf({
    id: "f-1",
    created_at: 1,
    design_id: "d-1",
    code: "replay_failed",
    spec: JSON.stringify({ meta: { name: "数独" } }),
    errors: JSON.stringify(["boom"]),
    trace: JSON.stringify({ attempts: [] }),
  });
  assert.equal(failure.code, "replay_failed");
  assert.equal(failure.name, "数独");
  assert.deepEqual(failure.errors, ["boom"]);
});

test("build notes name the real obligations for a Sudoku and stay empty for an unknown mechanic", () => {
  const sudoku = schema.sampleDesign();
  sudoku.rules.mechanicKind = "grid-deduction";
  const notes = recipes.forCodegen(sudoku);
  assert.match(notes, /9×9 grid/);
  assert.match(notes, /place\(state, digit\)/);
  assert.match(notes, /requestAnimationFrame/);
  // The D59 notes taught the opposite of the user's requests (pad below the grid, fixed mask).
  assert.doesNotMatch(notes, /Below the grid/);
  assert.doesNotMatch(notes, /fixed canonical solution/);
  assert.match(notes, /randomly scattered/);
  assert.match(notes, /never an empty grid/);
  const unknown = schema.sampleDesign();
  unknown.rules.mechanicKind = "totally-new-mechanic";
  assert.equal(recipes.forCodegen(unknown), "");
});

test("wrapEngineSource exports the cell verbs the body declares so the replay exercises them (D59)", () => {
  const body = `${contract.REFERENCE_ENGINE}
function place(state, value) { return { ...state, placed: value }; }
function erase(state) { return { ...state, placed: 0 }; }
function withDifficulty(state, level) { return { ...state, difficulty: level }; }`;
  const source = contract.wrapEngineSource({ manifest: { id: "game" }, config: { maxSeconds: 60 }, body });
  assert.match(source, /export \{ createState, start, tap, step, isFinished, score, summary, mount, place, erase, withDifficulty \};/);
  const plain = contract.wrapEngineSource({ manifest: { id: "game" }, config: { maxSeconds: 60 }, body: contract.REFERENCE_ENGINE });
  assert.match(plain, /export \{ createState, start, tap, step, isFinished, score, summary, mount \};/);
  assert.ok(!/place/.test(plain.split("export {")[1] || ""), "a tap-only engine exports no cell verbs");
});

test("the plan and review prompts parse a model's JSON tolerantly and never invent a pass", () => {
  const planPrompt = contract.buildPlanPrompt({
    spec: schema.sampleDesign(),
    acceptance: [{ id: "board", text: "a 9×9 board" }],
  });
  assert.match(planPrompt.system, /implementation plan/);
  assert.match(planPrompt.system, /acceptancePlan/);
  const plan = contract.parsePlan('```json\n{"layout":"one static grid","state":"board, selected","interactions":"tap + place","rendering":"update cells","acceptancePlan":[{"id":"board","how":"81 cells"}],"risks":["box borders"]}\n```');
  assert.equal(plan.layout, "one static grid");
  assert.equal(plan.acceptancePlan[0].id, "board");
  assert.deepEqual(plan.risks, ["box borders"]);
  assert.equal(contract.parsePlan("not json"), null);
  // gpt-oss-120b double-escapes the nested acceptancePlan objects; parsePlan repairs that value.
  const escaped = '{"layout":"one grid","state":"board","interactions":"tap","rendering":"text","acceptancePlan":[{\\"id\\":\\"board\\",\\"how\\":\\"81 cells\\"}],"risks":["borders"]}';
  const repaired = contract.parsePlan(escaped);
  assert.ok(repaired, "the double-escaped acceptancePlan is repaired");
  assert.equal(repaired.acceptancePlan[0].id, "board");
  assert.equal(repaired.acceptancePlan[0].how, "81 cells");
  // The flat "<id>: <how>" form the prompt now asks for parses the same way.
  const flat = contract.parsePlan('{"layout":"one grid","acceptancePlan":["board: 81 cells","bounds: ends at 900s"],"risks":["borders"]}');
  assert.equal(flat.acceptancePlan[0].id, "board");
  assert.equal(flat.acceptancePlan[0].how, "81 cells");
  assert.equal(flat.acceptancePlan[1].id, "bounds");

  const reviewPrompt = contract.buildReviewPrompt({ spec: schema.sampleDesign(), source: "function mount() {}", config: { maxSeconds: 60 }, manifest: { id: "game" } });
  assert.match(reviewPrompt.system, /"pass"/);
  assert.match(reviewPrompt.system, /`block` finding/);
  assert.match(reviewPrompt.user, /"config":\{"maxSeconds":60\}/, "the review sees config so config.* is not reported undefined");
  const failing = contract.parseReview('{"pass":false,"findings":[{"severity":"block","acceptanceId":"board","issue":"place/erase are missing","fix":"define place, erase and withDifficulty"}]}');
  assert.equal(failing.pass, false);
  assert.equal(failing.findings[0].severity, "block");
  assert.equal(failing.findings[0].acceptanceId, "board");
  const pass = contract.parseReview('{"pass":true,"findings":[]}');
  assert.equal(pass.pass, true);
  assert.deepEqual(pass.findings, []);
  assert.equal(contract.parseReview("junk"), null);
});

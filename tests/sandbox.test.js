const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawn } = require("node:child_process");
const schema = require("../promptplay/schema.js");
const generate = require("../promptplay/generate.js");
const contract = require("../promptplay/contract.js");
const buildModule = require("../promptplay/build.js");
const { runEngine } = require("../sandbox/execute.js");

/**
 * The sandbox (D49): a generated engine runs in a restricted child process (Node permission model,
 * memory cap, timeout, output cap), and the sandbox HTTP service exposes it behind a token.
 *
 * The central property: the sandbox hash equals the build's golden replay hash — the artifact that
 * was tested is the code that runs. The negative cases are the reason the sandbox exists: an fs read
 * is denied, an infinite loop is killed, and a malformed source is an error, never a hung request.
 */

function sliding() {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "sliding-blocks";
  return spec;
}

test("the sandbox runs the emitted engine and the hash matches the build", async () => {
  const spec = sliding();
  const built = await buildModule.build(spec);
  assert.equal(built.ok, true, JSON.stringify(built.report));
  const result = await runEngine({ source: built.engineSource, seed: 7 });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.hash, built.report.replay.hash, "the sandbox ran the artifact that was tested");
  assert.equal(result.result.mechanic, "sliding-blocks");
  assert.ok(result.result.frames > 0);
  assert.equal(result.result.summary.gameId, built.manifest.id);
});

test("a source that reads the filesystem is denied", async () => {
  const evil = 'import fs from "node:fs";\nfs.readFileSync("/etc/passwd", "utf8");\nexport const manifest = {};\n';
  const result = await runEngine({ source: evil });
  assert.equal(result.ok, false);
  assert.equal(result.error, "engine_failed");
  assert.match(result.detail, /restricted|ERR_ACCESS_DENIED/i);
});

test("an endless loop is killed at the timeout", async () => {
  const started = Date.now();
  const result = await runEngine({ source: "while (true) {}\nexport const manifest = {};", timeoutMs: 600 });
  assert.equal(result.ok, false);
  assert.equal(result.error, "timeout_or_overflow");
  assert.ok(Date.now() - started < 4000, "the timeout is enforced by the parent");
});

/** Boot the real sandbox service on an ephemeral port and parse the port from its one log line. */
function startSandbox(token) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, "..", "sandbox", "server.js")], {
      cwd: path.join(__dirname, ".."),
      env: { ...process.env, PORT: "0", HOST: "127.0.0.1", SANDBOX_TOKEN: token },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("sandbox did not start"));
    }, 5000);
    child.stdout.on("data", (chunk) => {
      out += chunk.toString();
      const match = /sandbox listening on 127\.0\.0\.1:(\d+)/.exec(out);
      if (match) {
        clearTimeout(timer);
        resolve({ child, url: `http://127.0.0.1:${match[1]}` });
      }
    });
    child.stderr.on("data", () => {});
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      if (code !== 0) {
        clearTimeout(timer);
        reject(new Error(`sandbox exited ${code}`));
      }
    });
  });
}

test("the sandbox runs a Sudoku build and its hash matches the build", async () => {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "grid-deduction";
  const built = await buildModule.build(spec);
  assert.equal(built.ok, true, JSON.stringify(built.report));
  const result = await runEngine({ source: built.engineSource });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.mechanic, "sudoku");
  assert.equal(result.result.hash, built.report.replay.hash);
});

test("the sandbox validates a compiled engine with the canonical hash", async () => {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "tap"; // REFERENCE_ENGINE is a tap game; grid checks are tested elsewhere
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const source = contract.wrapEngineSource({ manifest, config, body: contract.REFERENCE_ENGINE });

  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, true, result.result.errors.join("; "));
  assert.equal(result.result.mechanic, "compiled");
  assert.equal(result.result.frames, 103);
  assert.equal(typeof result.result.hash, "string");
  assert.equal(result.result.cellVerbs, false, "a tap-only engine reports no cell verbs");

  // The published-run path (the /run endpoint) uses the same canonical script.
  const run = await runEngine({ source, script: "compiled-v1" });
  assert.equal(run.ok, true, run.detail);
  assert.equal(run.result.hash, result.result.hash, "the build and the run agree");
  assert.equal(run.result.mechanic, "compiled");
});

test("the sandbox replay exercises the exported cell verbs (D59)", async () => {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "tap"; // the tap reference stays valid; only the replay cell verbs matter here
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const body = `${contract.REFERENCE_ENGINE}
function place(state, value) { return { ...state, hits: state.hits + value }; }
function erase(state) { return { ...state, hits: 0 }; }
function withDifficulty(state, level) { return { ...state, difficulty: level }; }`;
  const source = contract.wrapEngineSource({ manifest, config, body });
  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, true, result.result.errors.join("; "));
  assert.equal(result.result.cellVerbs, true, "the wrapper exported them and the replay called them");
  const run = await runEngine({ source, script: "compiled-v1" });
  assert.equal(run.ok, true, run.detail);
  assert.equal(run.result.hash, result.result.hash, "the build and the run agree");
});

test("the reference cell engine passes the sandbox, the mount smoke and the convention checks (D62)", async () => {
  const spec = schema.sampleDesign();
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const source = contract.wrapEngineSource({ manifest, config, body: contract.REFERENCE_CELL_ENGINE });
  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, true, (result.result.errors || []).join("; "));
  assert.equal(result.result.cellVerbs, true);
  assert.ok(result.result.mount && result.result.mount.stopped === true);
  assert.deepEqual(result.result.codes, []);
});

test("a cell engine that queries a host id it never builds is rejected (D62)", async () => {
  const spec = schema.sampleDesign();
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const body = contract.REFERENCE_CELL_ENGINE.replace(
    "function mount(doc, win, labels, ui) {",
    'function mount(doc, win, labels, ui) {\n  doc.getElementById("difficulty-selector");',
  );
  const source = contract.wrapEngineSource({ manifest, config, body });
  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, false);
  assert.ok(result.result.codes.includes("unknown_host_element"), JSON.stringify(result.result.codes));
  assert.match(
    (result.result.failures || []).map((entry) => entry.message).join("; "),
    /#difficulty-selector.*does not provide/,
  );
});

test("a flat grid whose cells all share the group border width is rejected (D62)", async () => {
  const spec = schema.sampleDesign();
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const body = [
    'function createState() { return { phase: "ready", elapsed: 0, maxSeconds: 60, gameId: manifest.id }; }',
    'function start(state) { return { ...state, phase: "running" }; }',
    'function tap(state, x, y) { return state; }',
    'function step(state, dt) { return { ...state, elapsed: Math.min(state.maxSeconds, state.elapsed + Math.min(dt, 0.05)) }; }',
    'function isFinished(state) { return state.phase === "over"; }',
    'function score(state) { return 0; }',
    'function summary(state) { return { gameId: state.gameId, score: 0, won: false, durationMs: 0 }; }',
    'function mount(doc, win, labels, ui) {',
    '  const surface = doc.getElementById("game-surface");',
    '  const diff = ui.difficultyBar({ doc, levels: config.difficulty, onChange() {} });',
    '  const pad = ui.popover({ doc });',
    '  const grid = doc.createElement("div");',
    '  for (let y = 0; y < 9; y += 1) for (let x = 0; x < 9; x += 1) { const cell = doc.createElement("button"); cell.setAttribute("data-cell", x + "," + y); cell.setAttribute("style", "border:2px solid #000;width:36px;height:36px;"); grid.appendChild(cell); }',
    '  const status = ui.status({ doc });',
    '  grid.appendChild(pad.root);',
    '  surface.append(diff.root, grid, status.root);',
    '  let raf = win.requestAnimationFrame(function loop() { raf = win.requestAnimationFrame(loop); });',
    '  return { getState: () => createState(), restart() {}, stop() { win.cancelAnimationFrame(raf); } };',
    '}',
  ].join("\n");
  const source = contract.wrapEngineSource({ manifest, config, body });
  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, false);
  assert.ok(result.result.codes.includes("convention_group_border_missing"), JSON.stringify(result.result.codes));
  const failure = (result.result.failures || []).find((entry) => entry.code === "convention_group_border_missing");
  assert.match(failure.message, /3×3 boxes are not separated by a thicker border/);
});

test("a pure verb that uses the mount-only ui global is a structured contract failure (D63)", async () => {
  const spec = schema.sampleDesign();
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const body = contract.REFERENCE_CELL_ENGINE.replace(
    "const puzzle = makePuzzle(level, 1);",
    "const puzzle = makePuzzle(level, ui.rng(1)() * 1e9);",
  );
  assert.notEqual(body, contract.REFERENCE_CELL_ENGINE, "the fixture was patched");
  const source = contract.wrapEngineSource({ manifest, config, body });
  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, false);
  assert.ok(result.result.codes.includes("contract_invalid"), JSON.stringify(result.result.codes));
  assert.ok(!result.result.codes.includes("sandbox_internal_error"), JSON.stringify(result.result.codes));
  assert.ok(
    result.result.errors.some((line) => /validatePackage threw: ui is not defined/.test(line) && /engine line \d+/.test(line)),
    result.result.errors.join("; "),
  );
});

test("a cell engine whose digit click is never wired is rejected by the click script (D63)", async () => {
  const spec = schema.sampleDesign();
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const body = contract.REFERENCE_CELL_ENGINE.replace(
    "onDigit(digit) { state = place(state, Number(digit)); pad.hide(); render(); },",
    "onDigit(digit) { pad.hide(); },",
  );
  assert.notEqual(body, contract.REFERENCE_CELL_ENGINE, "the fixture was patched");
  const source = contract.wrapEngineSource({ manifest, config, body });
  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, false);
  assert.ok(result.result.codes.includes("ui_cell_interaction_failed"), JSON.stringify(result.result.codes));
  const failure = (result.result.failures || []).find((entry) => entry.code === "ui_cell_interaction_failed");
  assert.match(failure.message, /did not write it into the selected cell/);
});

test("a sliding-blocks engine that mounts an empty surface is rejected (D63)", async () => {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "sliding-blocks";
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const body = [
    'function createState() { return { phase: "ready", elapsed: 0, maxSeconds: 60, gameId: manifest.id }; }',
    'function start(state) { return { ...state, phase: "running" }; }',
    "function tap(state, x, y) { return state; }",
    "function move(state, id, dx, dy) { return state; }",
    "function step(state, dt) { return { ...state, elapsed: Math.min(state.maxSeconds, state.elapsed + Math.min(dt, 0.05)) }; }",
    'function isFinished(state) { return state.phase === "over"; }',
    "function score(state) { return 0; }",
    "function summary(state) { return { gameId: state.gameId, score: 0, won: false, durationMs: 0 }; }",
    "function mount(doc, win) {",
    '  const surface = doc.getElementById("game-surface");',
    '  const status = doc.createElement("div");',
    '  status.textContent = "Sliding Blocks";',
    "  surface.append(status);",
    "  let raf = win.requestAnimationFrame(function loop() { raf = win.requestAnimationFrame(loop); });",
    "  return { getState: () => createState(), restart() {}, stop() { win.cancelAnimationFrame(raf); } };",
    "}",
  ].join("\n");
  const source = contract.wrapEngineSource({ manifest, config, body });
  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, false);
  assert.ok(result.result.codes.includes("ui_grid_missing"), JSON.stringify(result.result.codes));
  assert.match(
    (result.result.failures || []).map((entry) => entry.message).join("; "),
    /sliding-blocks board of at least 20 cells/,
  );
});

test("the sandbox names the failing cell verb and its generated line (D61)", async () => {
  const spec = schema.sampleDesign();
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const body = [
    'function createState() { return { phase: "ready", elapsed: 0, maxSeconds: 60, gameId: manifest.id, board: null, selected: null }; }',
    'function start(state) { return { ...state, phase: "running" }; }',
    'function tap(state, x, y) { return { ...state, selected: y * 9 + x }; }',
    'function place(state, digit) { const board = state.board.slice(); return { ...state, board, digit }; }',
    'function step(state, dt) { return { ...state, elapsed: Math.min(state.maxSeconds, state.elapsed + Math.min(dt, 0.05)) }; }',
    'function isFinished(state) { return state.phase === "over"; }',
    'function score(state) { return 0; }',
    'function summary(state) { return { gameId: state.gameId, score: 0, won: false, durationMs: 0 }; }',
    'function mount(doc, win) { return { getState: () => createState(), restart: () => {}, stop: () => {} }; }',
  ].join("\n");
  const source = contract.wrapEngineSource({ manifest, config, body });
  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, false);
  assert.ok(result.result.codes.includes("replay_failed"), JSON.stringify(result.result.codes));
  const failure = result.result.failures.find((entry) => entry.code === "replay_failed");
  assert.equal(failure.verb, "place");
  assert.ok(failure.line > 0, "the generated line number is reported");
  assert.match(failure.snippet, /state\.board\.slice\(\)/);
  assert.ok(
    result.result.errors.some((line) => /place\(state, 1\) threw: Cannot read properties of null/.test(line) && /engine line \d+/.test(line)),
    result.result.errors.join("; "),
  );
});

test("the sandbox rejects a pure verb that calls Math.random (two replays must agree, D61)", async () => {
  const spec = schema.sampleDesign();
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const body = [
    'function createState() { return { phase: "ready", elapsed: 0, maxSeconds: 60, gameId: manifest.id }; }',
    'function start(state) { return { ...state, phase: "running" }; }',
    'function tap(state, x, y) { return state; }',
    'function place(state, value) { return state; }',
    'function erase(state) { return state; }',
    'function withDifficulty(state, level) { return { ...state, level, noise: Math.random() }; }',
    'function step(state, dt) { return { ...state, elapsed: Math.min(state.maxSeconds, state.elapsed + Math.min(dt, 0.05)) }; }',
    'function isFinished(state) { return state.phase === "over"; }',
    'function score(state) { return 0; }',
    'function summary(state) { return { gameId: state.gameId, score: 0, won: false, durationMs: 0 }; }',
    'function mount(doc, win) { return { getState: () => createState(), restart: () => {}, stop: () => {} }; }',
  ].join("\n");
  const source = contract.wrapEngineSource({ manifest, config, body });
  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, false);
  assert.ok(result.result.codes.includes("engine_not_deterministic"), JSON.stringify(result.result.codes));
  assert.ok(result.result.errors.some((line) => /not deterministic/i.test(line)), result.result.errors.join("; "));
});

test("a mount-smoke failure reports the generated source line (D61)", async () => {
  const spec = schema.sampleDesign();
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const body = [
    'function createState() { return { phase: "ready", elapsed: 0, maxSeconds: 60, gameId: manifest.id }; }',
    'function start(state) { return { ...state, phase: "running" }; }',
    'function tap(state, x, y) { return state; }',
    'function step(state, dt) { return { ...state, elapsed: Math.min(state.maxSeconds, state.elapsed + Math.min(dt, 0.05)) }; }',
    'function isFinished(state) { return state.phase === "over"; }',
    'function score(state) { return 0; }',
    'function summary(state) { return { gameId: state.gameId, score: 0, won: false, durationMs: 0 }; }',
    'function mount(doc, win) { const cell = null; cell.digit = 1; return { getState: () => createState(), restart: () => {}, stop: () => {} }; }',
  ].join("\n");
  const source = contract.wrapEngineSource({ manifest, config, body });
  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, false);
  assert.ok(result.result.codes.includes("mount_smoke_failed"), JSON.stringify(result.result.codes));
  const failure = result.result.failures.find((entry) => entry.code === "mount_smoke_failed");
  assert.ok(failure.line > 0);
  assert.match(failure.snippet, /cell\.digit = 1/);
});

test("the sandbox refuses a compiled engine whose mount is not a function", async () => {
  const spec = schema.sampleDesign();
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const body = contract.REFERENCE_ENGINE.slice(0, contract.REFERENCE_ENGINE.indexOf("function mount"));
  const source = contract.wrapEngineSource({ manifest, config, body: `${body}\nconst mount = 42;` });

  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, false);
  assert.ok(result.result.errors.some((line) => /engine\.mount/.test(line)), result.result.errors.join("; "));
});

test("the sandbox rejects a compiled engine that rebuilds its DOM every frame (D59)", async () => {
  const spec = schema.sampleDesign();
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const body = [
    'function createState() { return { phase: "ready", elapsed: 0, maxSeconds: 60, gameId: manifest.id }; }',
    'function start(state) { return { ...state, phase: "running" }; }',
    "function tap(state, x, y) { return state; }",
    "function step(state, dt) { return { ...state, elapsed: Math.min(state.maxSeconds, state.elapsed + Math.min(dt, 0.05)) }; }",
    'function isFinished(state) { return state.phase === "over"; }',
    "function score(state) { return 0; }",
    "function summary(state) { return { gameId: state.gameId, score: 0, won: false, durationMs: 0 }; }",
    "function mount(doc, win) {",
    '  const surface = doc.getElementById("game-surface");',
    "  let raf = null;",
    "  function render() { surface.replaceChildren(); const cell = doc.createElement(\"div\"); cell.textContent = \"x\"; surface.append(cell); }",
    "  function loop() { render(); raf = win.requestAnimationFrame(loop); }",
    "  render();",
    "  raf = win.requestAnimationFrame(loop);",
    "  return { getState: () => createState(), restart: () => {}, stop: () => { win.cancelAnimationFrame(raf); } };",
    "}",
  ].join("\n");
  const source = contract.wrapEngineSource({ manifest, config, body });

  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, false, "the mount smoke rejects a per-frame rebuild");
  assert.ok(
    result.result.errors.some((line) => /replaced between frames|re-creating/.test(line)),
    result.result.errors.join("; "),
  );
});

test("the real sandbox reports the D66 restart and loop codes", async () => {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "tap"; // REFERENCE_ENGINE is the tap shape; only its restart() is broken
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const validate = async (body) => {
    const source = contract.wrapEngineSource({ manifest, config, body });
    const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
    assert.equal(result.ok, true, result.detail);
    return result.result;
  };

  // restart() repaints but leaves the finished match in place: the restarted game is still `over`.
  const stale = contract.REFERENCE_ENGINE.replace(
    "  function restart() {\n    state = start(createState());\n    last = null;\n    paint();",
    "  function restart() {\n    paint();",
  );
  assert.notEqual(stale, contract.REFERENCE_ENGINE, "the fixture must change the reference engine");
  const staleResult = await validate(stale);
  assert.equal(staleResult.ok, false);
  assert.ok(staleResult.codes.includes("restart_not_resetting"), JSON.stringify(staleResult.codes));

  // restart() resets and repaints but never requests the next frame: the loop stays dead.
  const idle = contract.REFERENCE_ENGINE.replace(
    "    if (stopped) return;\n    if (raf) win.cancelAnimationFrame(raf);\n    raf = win.requestAnimationFrame(loop);\n  }\n  paint();",
    "  }\n  paint();",
  );
  assert.notEqual(idle, contract.REFERENCE_ENGINE, "the fixture must change the reference engine");
  const idleResult = await validate(idle);
  assert.equal(idleResult.ok, false);
  assert.ok(idleResult.codes.includes("loop_not_rearmed"), JSON.stringify(idleResult.codes));

  // The intact reference engine still passes both halves (the smoke's own regression guard).
  const intact = await validate(contract.REFERENCE_ENGINE);
  assert.equal(intact.ok, true, (intact.errors || []).join("; "));
  assert.ok(intact.mount && intact.mount.stopped === true);
  assert.equal(intact.mount.ranOut, true, "the smoke ran the reference match out before restarting");
});

test("the real sandbox reports ui_shell_missing for a difficulty bar built inside the stage (D66)", async () => {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "grid-deduction";
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const body = [
    'function createState() { return { phase: "ready", elapsed: 0, maxSeconds: 60, gameId: manifest.id }; }',
    'function start(state) { return { ...state, phase: "running" }; }',
    'function tap(state, x, y) { return state; }',
    'function place(state, digit) { return state; }',
    'function erase(state) { return state; }',
    'function withDifficulty(state, level) { return state; }',
    'function step(state, dt) { return { ...state, elapsed: Math.min(state.maxSeconds, state.elapsed + Math.min(dt, 0.05)) }; }',
    'function isFinished(state) { return state.phase === "over"; }',
    'function score(state) { return 0; }',
    'function summary(state) { return { gameId: state.gameId, score: 0, won: false, durationMs: 0 }; }',
    'function mount(doc, win, labels, ui) {',
    '  const surface = doc.getElementById("game-surface");',
    '  const diff = ui.difficultyBar({ doc, levels: config.difficulty, value: config.difficulty[0], onChange() {} });',
    '  const board = ui.grid({ doc, rows: 9, cols: 9, groupCols: 3, groupRows: 3, cellPx: 24, gapPx: 1, groupBorderPx: 2, shade: true, onCell() {} });',
    '  const pad = ui.popover({ doc });',
    '  board.root.appendChild(pad.root);',
    '  surface.append(diff.root, board.root);',
    '  let raf = win.requestAnimationFrame(function loop() { raf = win.requestAnimationFrame(loop); });',
    '  return { getState: () => createState(), restart() {}, stop() { win.cancelAnimationFrame(raf); } };',
    '}',
  ].join("\n");
  const source = contract.wrapEngineSource({ manifest, config, body });
  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, false);
  assert.ok(result.result.codes.includes("ui_shell_missing"), JSON.stringify(result.result.codes));
  const failure = (result.result.failures || []).find((entry) => entry.code === "ui_shell_missing");
  assert.match(failure.message, /not inside the frame's top bar \(#pp-difficulty\)/);
});

test("the sandbox refuses a non-deterministic compiled engine", async () => {
  const spec = schema.sampleDesign();
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const body = contract.REFERENCE_ENGINE.replace(
    "function start(state) {\n  return { ...state, phase: \"running\" };\n}",
    "function start(state) {\n  return { ...state, phase: \"running\", noise: Math.random() };\n}",
  );
  const source = contract.wrapEngineSource({ manifest, config, body });

  const result = await runEngine({ source, mode: "validate", manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, false);
  assert.ok(result.result.errors.some((line) => /deterministic/i.test(line)), result.result.errors.join("; "));
});

test("the sandbox reports a malformed compiled engine as a structured import failure", async () => {
  const result = await runEngine({
    source: "export const manifest = {}; function createState( {",
    mode: "validate",
    manifest: {},
    script: "compiled-v1",
  });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, false);
  assert.ok(result.result.codes.includes("engine_import_failed"), JSON.stringify(result.result.codes));
  assert.match(result.result.errors[0], /engine failed to load/);
  // The run endpoint (no validate mode) keeps its engine_failed transport error.
  const run = await runEngine({ source: "export const manifest = {}; function createState( {" });
  assert.equal(run.ok, false);
  assert.equal(run.error, "engine_failed");
});


test("the sandbox service requires its token and returns the build's replay", async () => {
  const { child, url } = await startSandbox("test-token");
  try {
    const health = await fetch(`${url}/healthz`);
    assert.equal(health.status, 200);
    // The service also accepts the prefixed path, so a proxy that does not strip still works.
    assert.equal((await fetch(`${url}/sandbox/healthz`)).status, 200);

    const noToken = await fetch(`${url}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source: "export const manifest = {};" }),
    });
    assert.equal(noToken.status, 401);

    const built = await buildModule.build(sliding());
    const ok = await fetch(`${url}/run`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test-token" },
      body: JSON.stringify({ source: built.engineSource, seed: 7 }),
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.equal(body.result.hash, built.report.replay.hash);

    const compiledSpec = schema.sampleDesign();
    compiledSpec.rules.mechanicKind = "tap";
    const compiledManifest = generate.buildManifest(compiledSpec);
    const compiledConfig = generate.engineConfig(compiledSpec);
    const compiledSource = contract.wrapEngineSource({
      manifest: compiledManifest,
      config: compiledConfig,
      body: contract.REFERENCE_ENGINE,
    });
    const validated = await fetch(`${url}/validate`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test-token" },
      body: JSON.stringify({ source: compiledSource, manifest: compiledManifest, script: "compiled-v1" }),
    });
    assert.equal(validated.status, 200);
    const validatedBody = await validated.json();
    assert.equal(validatedBody.ok, true);
    assert.equal(validatedBody.result.ok, true, validatedBody.result.errors.join("; "));
    assert.equal(validatedBody.result.mechanic, "compiled");
    assert.equal(typeof validatedBody.result.hash, "string");

    const badJson = await fetch(`${url}/run`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test-token" },
      body: "not json",
    });
    assert.equal(badJson.status, 400);

    const evil = await fetch(`${url}/run`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test-token" },
      body: JSON.stringify({ source: 'import fs from "node:fs";\nfs.readFileSync("/etc/passwd");\nexport const manifest = {};' }),
    });
    assert.equal(evil.status, 422);
  } finally {
    child.kill("SIGKILL");
  }
});

test("a sandbox with no token configured refuses every run but still answers health", async () => {
  const { child, url } = await startSandbox("");
  try {
    assert.equal((await fetch(`${url}/healthz`)).status, 200);
    const refused = await fetch(`${url}/run`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer anything" },
      body: JSON.stringify({ source: "export const manifest = {};" }),
    });
    assert.equal(refused.status, 503);
    assert.equal((await refused.json()).error, "sandbox_disabled");
  } finally {
    child.kill("SIGKILL");
  }
});


test("an empty or oversized source is refused before a child is spawned", async () => {
  assert.equal((await runEngine({ source: "" })).error, "no_source");
  const huge = `// ${"x".repeat(520 * 1024)}\nexport const manifest = {};`;
  assert.equal((await runEngine({ source: huge })).error, "source_too_large");
});

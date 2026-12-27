const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const schema = require("../promptplay/schema.js");
const generate = require("../promptplay/generate.js");
const buildModule = require("../promptplay/build.js");

/**
 * The build layer (D47): the engine as a portable ESM file, a content-addressed build id, and a test
 * report (contract + golden replay). The central guard is that the *emitted* module runs the same
 * engine as the in-process one — if the source ever drifts, a replay hash differs and this goes red.
 */

function specFor(mechanic) {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = mechanic;
  return spec;
}

async function importSource(result, name) {
  const file = path.join(os.tmpdir(), `fyelan-build-${name}-${process.pid}-${Date.now()}.mjs`);
  fs.writeFileSync(file, result.engineSource);
  return import(`${pathToFileURL(file).href}?v=${Date.now()}`);
}

test("a build is content-addressed, tested and reproducible", async () => {
  const spec = specFor("sliding-blocks");
  const first = await buildModule.build(spec);
  assert.equal(first.ok, true, JSON.stringify(first.report));
  assert.equal(first.status, "tested");
  assert.match(first.buildId, /^[a-f0-9]{64}$/);
  assert.equal(first.report.ok, true);
  assert.deepEqual(first.report.contract, []);
  assert.equal(first.report.replay.mechanic, "sliding-blocks");
  assert.match(first.report.replay.hash, /^[a-f0-9]{64}$/);

  const again = await buildModule.build(spec);
  assert.equal(again.buildId, first.buildId, "the same design + code + generator is the same build");
});

test("the emitted engine imports, validates and replays identically", async () => {
  for (const mechanic of ["sliding-blocks", "falling-blocks", "grid-deduction", "tap"]) {
    const result = await buildModule.build(specFor(mechanic));
    assert.equal(result.ok, true, result.reason);
    const mod = await importSource(result, mechanic);
    assert.equal(mod.manifest.mechanic, result.manifest.mechanic);
    const check = generate.validatePackage({ manifest: mod.manifest, engine: mod });
    assert.equal(check.ok, true, check.errors.join("; "));
    const played = await buildModule.replayHash(mod);
    assert.equal(played.hash, result.report.replay.hash, "the artifact is the engine that ran");
  }
});

test("a Sudoku design builds the sudoku engine, not the generic baseline", async () => {
  const result = await buildModule.build(specFor("grid-deduction"));
  assert.equal(result.report.engineKind, "sudoku");
  assert.equal(result.report.replay.mechanic, "sudoku");
  assert.match(result.engineSource, /generated sudoku engine/);
  assert.match(result.engineSource, /function place\(/);
});

test("the emitted engine carries the runtime contract", async () => {
  const result = await buildModule.build(specFor("falling-blocks"));
  const mod = await importSource(result, "falling-exports");
  for (const name of ["createState", "start", "tap", "move", "softDrop", "step", "isFinished", "score", "summary", "mount"]) {
    assert.equal(typeof mod[name], "function", name);
  }
  assert.match(result.engineSource, /export const manifest/);
  assert.match(result.engineSource, /do not edit by hand/);
});

test("a design that is not confirmed is refused, not built", async () => {
  const refused = await buildModule.build(schema.emptyDesign());
  assert.equal(refused.ok, false);
  assert.equal(refused.status, "refused");
  assert.match(refused.reason, /not complete/);
});

test("goal and pacing change the replay hash and the build id", async () => {
  const a = specFor("tap");
  a.rules.goal = { kind: "collect", target: 5, perLevel: 5, levels: 1 };
  a.limits.matchSeconds = 60;
  const b = JSON.parse(JSON.stringify(a));
  b.limits.matchSeconds = 300;
  const first = await buildModule.build(a);
  const second = await buildModule.build(b);
  assert.notEqual(first.report.replay.hash, second.report.replay.hash);
  assert.notEqual(first.buildId, second.buildId);
});

test("the build inspector reads each helper's own body, not the next function's nodes (D66)", async () => {
  const inspect = require("../scripts/inspect-builds.js");
  // Every built-in engine builds its board once in mount(), right after its loop/render helper:
  // the old fixed character window crossed the closing brace and reported a rebuild.
  for (const mechanic of ["tap", "sliding-blocks", "falling-blocks", "grid-deduction"]) {
    const built = await buildModule.build(specFor(mechanic));
    const analysis = inspect.analyze(built.engineSource);
    assert.equal(analysis.suggestsPerFrameRebuild, false, `${mechanic}: ${JSON.stringify(analysis)}`);
  }
  // The shape the smoke rejects is still flagged: clearing and re-creating inside the frame's render.
  const rebuild = `
function mount(doc, win) {
  function render() { surface.textContent = ""; surface.append(doc.createElement("div")); }
  function loop() { render(); win.requestAnimationFrame(loop); }
}`;
  assert.equal(inspect.analyze(rebuild).suggestsPerFrameRebuild, true);
  // A node created in mount() right after a static loop is not a rebuild — this is the shape the
  // Sudoku baseline has, and a window that crossed loop's closing brace used to call it one.
  const afterLoop = `
function mount(doc, win) {
  function loop() { render(); win.requestAnimationFrame(loop); }
  const grid = doc.createElement("div");
}`;
  assert.equal(inspect.analyze(afterLoop).suggestsPerFrameRebuild, false);
  // Emptying the status line before writing it is not a rebuild either: the clear refills nothing.
  const statusLine = `
function mount(doc, win) {
  const status = doc.getElementById("pp-status");
  function render() { status.textContent = ""; status.textContent = "Score: 1"; }
  function loop() { render(); win.requestAnimationFrame(loop); }
}`;
  const statusAnalysis = inspect.analyze(statusLine);
  assert.equal(statusAnalysis.clearsContent, true);
  assert.equal(statusAnalysis.clearsInFrame, false, "a status line clear has nothing to refill");
  assert.equal(statusAnalysis.suggestsPerFrameRebuild, false);
});

test("files() is the four reviewable artifacts", async () => {
  const result = await buildModule.build(specFor("sliding-blocks"));
  const files = buildModule.files(result);
  assert.deepEqual(files.map((file) => file.name), ["engine.js", "manifest.json", "ui.json", "test-report.json"]);
  for (const name of ["manifest.json", "ui.json", "test-report.json"]) {
    assert.doesNotThrow(() => JSON.parse(files.find((file) => file.name === name).content), name);
  }
});

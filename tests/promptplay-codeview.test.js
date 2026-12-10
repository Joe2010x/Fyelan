const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");
const generate = require("../promptplay/generate.js");
const codeview = require("../promptplay/codeview.js");

/**
 * The generated-code review (D46). The engine is not a file: it is the functions generate.js builds
 * and the page mounts. The listing shows exactly those functions plus the design/manifest/ui JSON, so
 * a user can point at a line; it is deliberately a listing, not a standalone bundle.
 */

function packageFor(mechanic) {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = mechanic;
  const result = generate.generatePackage(spec);
  assert.equal(result.ok, true, result.errors.join("; "));
  return { spec, package: result.package };
}

test("the listing carries the design, the manifest, the UI and the engine", () => {
  const { spec, package: pkg } = packageFor("sliding-blocks");
  const listing = codeview.files({ spec, manifest: pkg.manifest, ui: pkg.ui, engine: pkg.engine });
  assert.equal(listing.ok, true);
  assert.deepEqual(listing.files.map((file) => file.name), [
    "design.json", "manifest.json", "ui.json", "engine.js",
  ]);
  for (const name of ["design.json", "manifest.json", "ui.json"]) {
    const file = listing.files.find((entry) => entry.name === name);
    assert.doesNotThrow(() => JSON.parse(file.content), `${name} must be valid JSON`);
  }

  const engine = listing.files.find((file) => file.name === "engine.js");
  assert.match(engine.content, /generated .*engine/);
  assert.match(engine.content, /function tap\(/, "the actual mounted tap function is shown");
  assert.match(engine.content, /function mount\(/);
  assert.match(engine.content, /do not edit by hand/, "the build module says what it is");
  assert.match(engine.content, /export const manifest/, "it is the emitted, portable module");
  assert.ok(engine.content.split("\n").length > 50, "there is enough code to review");
  assert.ok(
    engine.content.indexOf("// ── createState") < engine.content.indexOf("// ── mount"),
    "verbs are listed in review order",
  );
});

test("a falling-blocks design lists its own verbs", () => {
  const { spec, package: pkg } = packageFor("falling-blocks");
  const listing = codeview.files({ spec, manifest: pkg.manifest, ui: pkg.ui, engine: pkg.engine });
  const engine = listing.files.find((file) => file.name === "engine.js");
  assert.match(engine.content, /function softDrop\(/);
  assert.doesNotMatch(engine.content, /function slideTo\(/, "verbs the engine does not have are skipped");
});

test("nothing generated → no listing", () => {
  assert.equal(codeview.files({}).ok, false);
  assert.equal(codeview.files({ manifest: {} }).ok, false);
});

test("the review report names the game and every note, with its snippet", () => {
  const { spec, package: pkg } = packageFor("sliding-blocks");
  const report = codeview.buildReport({
    spec,
    manifest: pkg.manifest,
    notes: [
      { file: "engine.js", line: 12, text: "Allow the piece to keep moving.", snippet: "function tap(state, x, y) {" },
      { file: "manifest.json", line: 3, text: "Name is too long." },
    ],
  });
  assert.match(report, /^# .+ — generated code review/);
  assert.match(report, /- mechanic: sliding-blocks/);
  assert.match(report, /- notes: 2/);
  assert.match(report, /## engine\.js:12/);
  assert.match(report, /Allow the piece to keep moving\./);
  assert.match(report, /function tap\(state, x, y\) \{/);
  assert.match(report, /## manifest\.json:3/);
});

test("an empty report is honest, not blank", () => {
  const report = codeview.buildReport({ spec: schema.sampleDesign(), manifest: { name: "X" }, notes: [] });
  assert.match(report, /_No notes yet\._/);
});

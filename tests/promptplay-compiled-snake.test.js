const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const generate = require("../promptplay/generate.js");
const contract = require("../promptplay/contract.js");
const buildModule = require("../promptplay/build.js");
const { runEngine } = require("../sandbox/execute.js");

/**
 * A recorded second-spec compilation (D53): the model's Snake engine, produced from the same
 * /api/design/compile path after `config` gained board/input/difficulty/pacing. The fixture is data,
 * not a hand-written engine: the test proves the contract, the canonical replay and the VM sandbox
 * accept a non-Sudoku mechanic, so "compiled engines" is not a Sudoku-only claim.
 */
const FIXTURE = path.join(__dirname, "fixtures", "snake-compiled.mjs");
const EXPECTED_HASH = "fc272173c5c39ba050705e0ba5c9f4803606e16c165c876fc36c9f0eec350f80";

test("a recorded Snake compilation passes the contract, canonical replay and sandbox", async () => {
  const source = fs.readFileSync(FIXTURE, "utf8");
  const mod = await import(`${pathToFileURL(FIXTURE).href}?v=1`);

  assert.equal(mod.manifest.mechanic, "snake");
  assert.equal(mod.manifest.name, "Snake");
  assert.equal(mod.config.board.size, 20, "the model uses the design constants from config");
  assert.equal(mod.config.input, "keyboard");
  assert.equal(mod.config.maxSeconds, 180);

  const check = generate.validatePackage({ manifest: mod.manifest, engine: mod });
  assert.equal(check.ok, true, check.errors.join("; "));

  const played = contract.replayCompiled(mod);
  assert.equal(await buildModule.sha256(JSON.stringify(played.state)), EXPECTED_HASH);

  const result = await runEngine({ source, mode: "validate", manifest: mod.manifest, script: "compiled-v1" });
  assert.equal(result.ok, true, result.detail);
  assert.equal(result.result.ok, true, result.result.errors.join("; "));
  assert.equal(result.result.mechanic, "compiled");
  assert.equal(result.result.hash, EXPECTED_HASH, "the sandbox replay matches the recorded build");
});

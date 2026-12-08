const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");
const fields = require("../promptplay/fields.js");

test("a fresh design has its defaults green and everything else empty, never red", () => {
  const rm = fields.roadmap(schema.emptyDesign());
  // type, randomness and feasibility are decided by default; the rest are not touched.
  assert.equal(rm.counts.green, 3);
  assert.equal(rm.counts.empty, 13);
  assert.equal(rm.counts.yellow, 0);
  assert.equal(rm.counts.red, 0);
  assert.equal(rm.fields.type.status, fields.GREEN);
  assert.equal(rm.fields.randomness.status, fields.GREEN);
  assert.equal(rm.fields.feasibility.status, fields.GREEN);
  assert.equal(rm.isComplete, false);
});

test("the reference design is fully green and can be generated", () => {
  const rm = fields.roadmap(schema.sampleDesign());
  assert.equal(rm.counts.green, 16, JSON.stringify(rm.fields));
  assert.equal(rm.counts.red, 0);
  assert.equal(rm.counts.yellow, 0);
  assert.equal(rm.counts.empty, 0);
  assert.equal(rm.isComplete, true);
  assert.equal(fields.canGenerate(schema.sampleDesign()), true);
});

test("an out-of-MVP game type is red, not silently accepted", () => {
  const spec = schema.emptyDesign();
  spec.game.type = "multiplayer";
  assert.equal(fields.statusOf(spec, "type").status, fields.RED);
  assert.equal(fields.statusOf(spec, "feasibility").status, fields.RED);
});

test("an unsupported board layout is red, a missing size is yellow", () => {
  const spec = schema.emptyDesign();
  spec.game.board = { layout: "3d", size: 9 };
  assert.equal(fields.statusOf(spec, "board").status, fields.RED);
  spec.game.board = { layout: "grid", size: 0 };
  assert.equal(fields.statusOf(spec, "board").status, fields.YELLOW);
  spec.game.board = { layout: "grid", size: 9 };
  assert.equal(fields.statusOf(spec, "board").status, fields.GREEN);
});

test("an advanced input is yellow, an unknown input is red", () => {
  const spec = schema.emptyDesign();
  spec.game.input = "tilt";
  assert.equal(fields.statusOf(spec, "input").status, fields.YELLOW);
  spec.game.input = "voice";
  assert.equal(fields.statusOf(spec, "input").status, fields.RED);
  spec.game.input = "click";
  assert.equal(fields.statusOf(spec, "input").status, fields.GREEN);
});

test("win/lose, scoring and difficulty resolve the way the user described", () => {
  const spec = schema.emptyDesign();
  // win/lose: one of two is yellow, both is green, none is empty
  spec.rules.win = "win";
  assert.equal(fields.statusOf(spec, "winlose").status, fields.YELLOW);
  spec.rules.lose = "lose";
  assert.equal(fields.statusOf(spec, "winlose").status, fields.GREEN);
  // scoring: invalid model red, "none" green, model without a rule yellow
  spec.rules.scoring = { model: "bogus", rules: "" };
  assert.equal(fields.statusOf(spec, "scoring").status, fields.RED);
  spec.rules.scoring = { model: "none", rules: "" };
  assert.equal(fields.statusOf(spec, "scoring").status, fields.GREEN);
  spec.rules.scoring = { model: "score", rules: "" };
  assert.equal(fields.statusOf(spec, "scoring").status, fields.YELLOW);
  spec.rules.scoring = { model: "score", rules: "fewer attempts score higher" };
  assert.equal(fields.statusOf(spec, "scoring").status, fields.GREEN);
  // difficulty: empty array empty, a bad level red, a valid set green
  spec.game.config.difficulty = [];
  assert.equal(fields.statusOf(spec, "difficulty").status, fields.EMPTY);
  spec.game.config.difficulty = ["easy", "bogus"];
  assert.equal(fields.statusOf(spec, "difficulty").status, fields.RED);
  spec.game.config.difficulty = ["easy", "medium", "hard"];
  assert.equal(fields.statusOf(spec, "difficulty").status, fields.GREEN);
});

test("pacing, theme and a too-long match behave as designed", () => {
  const spec = schema.emptyDesign();
  spec.limits.matchSeconds = 0;
  assert.equal(fields.statusOf(spec, "pacing").status, fields.EMPTY);
  spec.limits.matchSeconds = 900;
  assert.equal(fields.statusOf(spec, "pacing").status, fields.GREEN);
  spec.limits.matchSeconds = 90000;
  assert.equal(fields.statusOf(spec, "pacing").status, fields.RED);
  assert.equal(fields.statusOf(spec, "theme").status, fields.EMPTY);
  spec.presentation.theme = "auto";
  assert.equal(fields.statusOf(spec, "theme").status, fields.GREEN);
});

test("the blockers list carries the reasons a user can see and fix", () => {
  const spec = schema.emptyDesign();
  spec.game.type = "multiplayer";
  const rm = fields.roadmap(spec);
  const type = rm.blockers.find((blocker) => blocker.key === "type");
  assert.ok(type);
  assert.match(type.reason, /multiplayer|solo/);
});

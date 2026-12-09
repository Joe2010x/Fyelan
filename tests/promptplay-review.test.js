const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");
const review = require("../promptplay/review.js");

/**
 * The design review (D41): the checks no single-field validator can make. Everything here is
 * arithmetic on the numbers the user stated — never a guess from prose, never a blocker on the gate.
 */

function specWith(goal, extra = {}) {
  const spec = schema.emptyDesign();
  spec.rules.goal = goal;
  for (const [path, value] of Object.entries(extra)) {
    const parts = path.split(".");
    let node = spec;
    for (let i = 0; i < parts.length - 1; i += 1) node = node[parts[i]];
    node[parts[parts.length - 1]] = value;
  }
  return spec;
}

const ids = (findings) => findings.map((finding) => finding.id);

test("a design with no numbers gets no lecture", () => {
  assert.deepEqual(review.assess(schema.emptyDesign()).findings, []);
  assert.deepEqual(review.assess(schema.sampleDesign()).findings, []);
});

test("an old draft without the goal block is silent, not an error", () => {
  const spec = schema.emptyDesign();
  delete spec.rules.goal;
  assert.deepEqual(review.assess(spec).findings, []);
  // And nothing at all is still safe to assess.
  assert.deepEqual(review.assess({}).findings, []);
  assert.deepEqual(review.assess(null).findings, []);
});

test("the user's own example: 5 levels × up to 3 gems, winning at 10", () => {
  const spec = specWith({ kind: "collect", target: 10, perLevel: 3, levels: 5 });
  const { findings, hasBlockers } = review.assess(spec);
  const slack = findings.find((finding) => finding.id === "goalSlack");
  assert.ok(slack, "a player can miss some and still win");
  assert.equal(slack.severity, "warn");
  assert.equal(slack.available, 15);
  assert.equal(slack.spare, 5);
  assert.equal(hasBlockers, false);
});

test("a target larger than everything available is a blocking finding", () => {
  const spec = specWith({ kind: "collect", target: 20, perLevel: 3, levels: 5 });
  const { findings, hasBlockers } = review.assess(spec);
  const impossible = findings.find((finding) => finding.id === "goalUnreachable");
  assert.ok(impossible);
  assert.equal(impossible.severity, "block");
  assert.equal(impossible.available, 15);
  assert.equal(hasBlockers, true);
  // No slack warning on top of an impossible goal.
  assert.equal(ids(findings).includes("goalSlack"), false);
});

test("a single level uses its own count, and an exact target is silent", () => {
  assert.deepEqual(review.assess(specWith({ kind: "collect", target: 5, perLevel: 5, levels: 1 })).findings, []);
  const short = review.assess(specWith({ kind: "collect", target: 6, perLevel: 5 })).findings;
  assert.deepEqual(ids(short), ["goalUnreachable"]);
});

test("numbers without a kind are still checked arithmetically", () => {
  // The user gave the counts before the word "collect": the arithmetic does not need the label.
  const findings = review.assess(specWith({ kind: "", target: 10, perLevel: 3, levels: 5 })).findings;
  assert.deepEqual(ids(findings), ["goalSlack"]);
});

test("a win kind with no number is worth flagging", () => {
  assert.deepEqual(ids(review.assess(specWith({ kind: "collect" })).findings), ["goalNoNumber"]);
  // Surviving and scoring are not numeric goals, so they are not flagged for a missing number.
  assert.equal(ids(review.assess(specWith({ kind: "survive" })).findings).includes("goalNoNumber"), false);
});

test("winning by score in a game that does not score", () => {
  const spec = specWith({ kind: "score", target: 100 }, { "rules.scoring": { model: "none", rules: "" } });
  assert.deepEqual(ids(review.assess(spec).findings), ["scoreWithoutScoring"]);
  const scored = specWith({ kind: "score", target: 100 }, { "rules.scoring": { model: "score", rules: "points" } });
  assert.deepEqual(review.assess(scored).findings, []);
});

test("winning by surviving with no clock, or with nothing that can end the run", () => {
  const noClock = specWith({ kind: "survive" }, { "rules.lose": "你的氧气用完" });
  assert.deepEqual(ids(review.assess(noClock).findings), ["surviveWithoutClock"]);
  const timed = specWith({ kind: "survive" }, { "rules.lose": "氧气用完", "limits.matchSeconds": 300 });
  assert.deepEqual(review.assess(timed).findings, []);

  // Surviving is unwinnable if nothing can end the run — that is a bug, not a difficulty setting.
  const endless = specWith({ kind: "survive" }, { "limits.matchSeconds": 300 });
  assert.deepEqual(ids(review.assess(endless).findings), ["surviveWithoutLose"]);
});

test("winning by collecting or clearing on a design with no board", () => {
  const nowhere = specWith({ kind: "collect", target: 3 }, { "game.board": { layout: "none", size: 0 } });
  assert.deepEqual(ids(review.assess(nowhere).findings), ["collectWithoutBoard"]);
  const board = specWith({ kind: "collect", target: 3 }, { "game.board": { layout: "grid", size: 9 } });
  assert.deepEqual(review.assess(board).findings, []);

  // "clear the board" in a game that has no board is the same contradiction under another verb.
  const clear = specWith({ kind: "clear", target: 5 }, { "game.board": { layout: "none", size: 0 } });
  assert.deepEqual(ids(review.assess(clear).findings), ["clearWithoutBoard"]);
  const clearOnBoard = specWith({ kind: "clear", target: 5 }, { "game.board": { layout: "grid", size: 9 } });
  assert.deepEqual(review.assess(clearOnBoard).findings, []);
});

test("available() is levels × perLevel, or perLevel for one level", () => {
  assert.equal(review.available({ perLevel: 3, levels: 5 }), 15);
  assert.equal(review.available({ perLevel: 3, levels: 1 }), 3);
  assert.equal(review.available({ perLevel: 3, levels: 0 }), 3);
  assert.equal(review.available({}), 0);
  assert.equal(review.available(null), 0);
});

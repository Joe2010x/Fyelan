const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");
const fields = require("../promptplay/fields.js");
const planner = require("../promptplay/planner.js");
const loop = require("../promptplay/loop.js");

/**
 * The question planner (D39). Its contract is *which* question next: design order, prerequisites, no
 * repeats, and never a computed field. The old rule was checklist order, which asked for the game's
 * name before it knew what the game was.
 */

function specOf(updates) {
  const spec = schema.emptyDesign();
  for (const [path, value] of Object.entries(updates || {})) {
    const parts = path.split(".");
    let node = spec;
    for (let i = 0; i < parts.length - 1; i += 1) node = node[parts[i]];
    node[parts[parts.length - 1]] = value;
  }
  return spec;
}

const next = (updates, options) => planner.nextTarget(fields.roadmap(specOf(updates)), options);

test("the first question is what the game is, not what it is called", () => {
  // The whole point: `name` used to be first because it is first in the checklist.
  assert.equal(next({}), "concept");
  assert.notEqual(next({}), "name");
});

test("the design order follows the design, with a name and cosmetics last", () => {
  const steps = [
    [{}, "concept"],
    [{ "meta.summary": "Collect gems on a grid." }, "mechanic"],
    [{ "meta.summary": "x", "rules.mechanic": "Place a tile." }, "winlose"],
    [{ "meta.summary": "x", "rules.mechanic": "Place a tile.", "rules.win": "w", "rules.lose": "l" }, "board"],
  ];
  for (const [updates, expected] of steps) {
    assert.equal(next(updates), expected, `after ${JSON.stringify(Object.keys(updates))}`);
  }
});

test("a board is never asked before the mechanic it belongs to", () => {
  // A board with no mechanic is a value the user has to redo.
  const requires = planner.REQUIRES;
  for (const key of ["board", "input", "rules", "winlose", "difficulty"]) {
    assert.deepEqual(requires[key], ["mechanic"], `${key} needs a mechanic`);
  }
  assert.deepEqual(requires.scoring, ["winlose"], "scoring needs a way to win or lose");
  // With nothing decided, the mechanic comes first and the board waits.
  assert.equal(next({}), "concept");
  assert.equal(next({ "meta.summary": "x" }), "mechanic");
});

test("a red blocker is asked about first, and is never a computed field", () => {
  // `type` is normally single-player; when it is wrong it is a real blocker.
  const spec = specOf({ "game.type": "multiplayer" });
  const rm = fields.roadmap(spec);
  assert.equal(rm.fields.type.status, fields.RED);
  assert.equal(planner.nextTarget(rm), "type");

  // An undecided type makes feasibility yellow — but feasibility is computed, so it is never a
  // question ("let's work on feasibility" is not a task the user can do).
  const empty = schema.emptyDesign();
  empty.game.type = "";
  const emptyRm = fields.roadmap(empty);
  assert.equal(emptyRm.fields.feasibility.status, fields.YELLOW);
  assert.notEqual(planner.nextTarget(emptyRm), "feasibility");
});

test("an unanswered question is asked again, not swapped for another topic", () => {
  const rm = fields.roadmap(schema.emptyDesign());
  assert.equal(planner.nextTarget(rm), "concept");
  // Nothing was decided, so the last question is still the right one: changing the subject is what
  // makes an agent feel like a checklist with a timer.
  assert.equal(planner.nextTarget(rm, { lastNudge: "concept" }), "concept");
  assert.equal(planner.nextTarget(rm, { lastNudge: "concept", touched: [] }), "concept");
  // A question about a field that is no longer open is not re-asked.
  assert.equal(planner.nextTarget(fields.roadmap(specOf({ "meta.name": "Sudoku" })), { lastNudge: "name" }), "concept");
  // When it is the only thing left, it is asked again rather than returning nothing.
  const almost = specOf({
    "meta.summary": "x",
    "rules.mechanic": "m",
    "rules.win": "w",
    "rules.lose": "l",
    "game.board": { layout: "grid", size: 9 },
    "game.input": "click",
    "game.config.difficulty": ["easy"],
    "rules.howToPlay": "h",
    "rules.scoring": { model: "none", rules: "" },
    "limits.matchSeconds": 60,
    "presentation.intro": { screen: "default", sound: "default" },
    "presentation.outro": { screen: "default", sound: "default" },
    "presentation.theme": "auto",
  });
  assert.equal(planner.nextTarget(fields.roadmap(almost), { lastNudge: "name" }), "name");
});

test("the next question follows the thread the last turn opened", () => {
  // The user just stated the win/lose condition: scoring is what that decision makes answerable.
  const withWin = specOf({
    "meta.summary": "收集宝石",
    "rules.mechanic": "移动方块",
    "rules.win": "赢",
    "rules.lose": "输",
  });
  assert.equal(planner.nextTarget(fields.roadmap(withWin), { touched: ["winlose"] }), "scoring");

  // A mechanic opens its own parameters, in design order (win/lose before the board).
  const justMechanic = specOf({ "meta.summary": "收集宝石", "rules.mechanic": "移动方块" });
  assert.equal(planner.nextTarget(fields.roadmap(justMechanic), { touched: ["mechanic"] }), "winlose");
  // A concept has no dependants, so the main line continues from the mechanic.
  assert.equal(planner.nextTarget(fields.roadmap(justMechanic), { touched: ["concept"] }), "winlose");
});

test("an out-of-order answer is honoured, and the main line resumes after it", () => {
  // The user jumped straight to the input device. Nothing depends on it, so the thread ends there and
  // the design order resumes at the concept.
  const rm = fields.roadmap(specOf({ "game.input": "keyboard" }));
  assert.equal(planner.nextTarget(rm, { touched: ["input"] }), "concept");
});

test("a thread only continues while it is actually answerable", () => {
  // A mention of a win condition that did not stick: `scoring` still needs one, so the planner does
  // not jump to it — the mechanic is what the design is waiting for.
  const rm = fields.roadmap(specOf({ "meta.summary": "收集宝石" }));
  assert.equal(planner.nextTarget(rm, { touched: ["winlose"] }), "mechanic");
});

test("nothing left to ask returns null", () => {
  assert.equal(next({
    "meta.name": "Sudoku",
    "meta.summary": "x",
    "rules.mechanic": "m",
    "rules.win": "w",
    "rules.lose": "l",
    "game.board": { layout: "grid", size: 9 },
    "game.input": "click",
    "game.config.difficulty": ["easy"],
    "rules.howToPlay": "h",
    "rules.scoring": { model: "none", rules: "" },
    "limits.matchSeconds": 60,
    "presentation.intro": { screen: "default", sound: "default" },
    "presentation.outro": { screen: "default", sound: "default" },
    "presentation.theme": "auto",
  }), null);
});

test("the loop nudges through the planner: concept first, then its consequences", () => {
  let session = loop.createSession({ spec: schema.emptyDesign() });
  const greeted = loop.step(session, { type: "greet" });
  session = greeted.session;
  assert.equal(session.lastNudge, "concept", "the greeting's first question is the concept");

  const first = loop.step(session, { type: "utterance", updates: { "meta.summary": "Collect gems on a grid." } });
  session = first.session;
  assert.equal(first.response.type, "nudge");
  assert.equal(first.response.target, "mechanic", "the next question is how it plays");

  const second = loop.step(session, { type: "utterance", updates: { "rules.mechanic": "Move a piece." } });
  assert.equal(second.response.target, "winlose", "win/lose follows the mechanic, not the board");
});

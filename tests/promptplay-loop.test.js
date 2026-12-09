const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");
const fields = require("../promptplay/fields.js");
const loop = require("../promptplay/loop.js");

const { createSession, step, isConcluded } = loop;

/** Fill every not-yet-green field at once — the extraction hook's output, in one utterance. */
const COMPLETE = {
  "meta.name": "Sudoku",
  "meta.summary": "Fill the 9×9 grid so every row, column and box holds 1–9 once.",
  "rules.mechanic": "Place a digit in an empty cell.",
  "game.board": { layout: "grid", size: 9 },
  "game.input": "click",
  "rules.howToPlay": "Fill every empty cell with 1–9, one per row, column and box.",
  "rules.win": "The whole grid is valid.",
  "rules.lose": "A cell breaks a row, column or box.",
  "rules.scoring": { model: "score", rules: "Fewer wrong placements, faster solves, score higher." },
  "game.config.difficulty": ["easy", "medium", "hard"],
  "limits.matchSeconds": 900,
  "presentation.intro": { screen: "default", sound: "default" },
  "presentation.outro": { screen: "default", sound: "default" },
  "presentation.theme": "auto",
};

test("a session starts in greet, and a greet event moves it to wait", () => {
  const session = createSession({ spec: schema.emptyDesign() });
  assert.equal(session.phase, "greet");
  const { session: next, response } = step(session, { type: "greet" });
  assert.equal(next.phase, "wait");
  assert.equal(response.type, "greet");
  assert.equal(session.turnsSinceProgress, 0);
});

test("the session carries the page language and the localised greeting (presentation only)", () => {
  const session = createSession({ spec: schema.emptyDesign(), language: "zh-CN", greeting: "欢迎" });
  assert.equal(session.language, "zh-CN");
  const { session: next, response } = step(session, { type: "greet" });
  assert.equal(response.text, "欢迎");
  assert.equal(next.phase, "wait");
  // Without a greeting the persona's line stands in, so node callers are unchanged.
  const plain = step(createSession({ spec: schema.emptyDesign() }), { type: "greet" });
  assert.equal(plain.response.text, "Welcome — I'm your helper. Let's design a game together. What would you like to make?");
});

test("a happy path runs greet → complete → confirm → review → confirmed", () => {
  let session = createSession({ spec: schema.emptyDesign() });
  ({ session } = step(session, { type: "greet" }));

  // The whole design is filled in one utterance: it becomes complete, so the agent offers to confirm.
  ({ session } = step(session, { type: "utterance", updates: COMPLETE }));
  assert.equal(session.phase, "confirm");
  assert.equal(fields.roadmap(session.spec).isComplete, true);

  ({ session } = step(session, { type: "confirm" }));
  assert.equal(session.phase, "review");

  ({ session } = step(session, { type: "review" }));
  assert.equal(session.phase, "exit");
  assert.equal(session.confirmed, true);
  assert.ok(isConcluded(session));
});

test("no progress for the turn budget offers to conclude, never loops forever", () => {
  let session = createSession({ spec: schema.emptyDesign(), turnBudget: 3 });
  ({ session } = step(session, { type: "greet" }));

  // Three utterances that change nothing: each is a no-progress turn.
  ({ session } = step(session, { type: "utterance", updates: {} }));
  assert.equal(session.turnsSinceProgress, 1);
  assert.equal(session.phase, "wait");
  ({ session } = step(session, { type: "utterance", updates: {} }));
  assert.equal(session.turnsSinceProgress, 2);
  ({ session } = step(session, { type: "utterance", updates: {} }));
  assert.equal(session.turnsSinceProgress, 3);
  assert.equal(session.phase, "stall");
});

test("a progress turn resets the stall counter", () => {
  let session = createSession({ spec: schema.emptyDesign(), turnBudget: 3 });
  ({ session } = step(session, { type: "greet" }));
  ({ session } = step(session, { type: "utterance", updates: {} }));
  assert.equal(session.turnsSinceProgress, 1);
  ({ session } = step(session, { type: "utterance", updates: { "meta.name": "Sudoku" } }));
  assert.equal(session.turnsSinceProgress, 0);
});

test("a timeout re-nudges until the budget is spent, then offers to conclude", () => {
  let session = createSession({ spec: schema.emptyDesign(), turnBudget: 3 });
  ({ session } = step(session, { type: "greet" }));

  ({ session } = step(session, { type: "timeout" }));
  assert.equal(session.phase, "stall");
  ({ session } = step(session, { type: "timeout" }));
  ({ session } = step(session, { type: "timeout" }));
  assert.equal(session.turnsSinceProgress, 3);
  assert.equal(session.phase, "stall");
});

test("the confirm gate cannot be bypassed: a not-complete design stays in collect", () => {
  let session = createSession({ spec: schema.emptyDesign() });
  ({ session } = step(session, { type: "greet" }));
  // Fill everything except the name.
  const partial = { ...COMPLETE };
  delete partial["meta.name"];
  ({ session } = step(session, { type: "utterance", updates: partial }));
  assert.equal(session.phase, "wait", "not complete, so no confirm offered");

  ({ session } = step(session, { type: "confirm" }));
  assert.equal(session.phase, "collect", "confirm is refused while a field is not green");
  assert.equal(fields.roadmap(session.spec).isComplete, false);
});

test("a red field blocks generation until it is genuinely fixed", () => {
  const spec = schema.emptyDesign();
  spec.game.type = "multiplayer"; // a red
  assert.equal(fields.canGenerate(spec), false);
  const rm = fields.roadmap(spec);
  assert.equal(rm.fields.type.status, fields.RED);
  assert.equal(rm.fields.feasibility.status, fields.RED);
});

test("conclude and quit both save a draft and exit", () => {
  let session = createSession({ spec: schema.emptyDesign() });
  ({ session } = step(session, { type: "greet" }));
  ({ session } = step(session, { type: "utterance", updates: { "meta.name": "Half" } }));
  ({ session } = step(session, { type: "conclude" }));
  assert.equal(session.phase, "exit");
  assert.equal(session.draft, true);
  assert.equal(session.confirmed, false);

  let quit = createSession({ spec: schema.emptyDesign() });
  ({ session: quit } = step(quit, { type: "greet" }));
  ({ session: quit } = step(quit, { type: "quit" }));
  assert.equal(quit.phase, "exit");
  assert.equal(quit.draft, true);
});

test("step is pure: it never mutates the session it was given", () => {
  const session = createSession({ spec: schema.emptyDesign() });
  const before = JSON.stringify(session);
  step(session, { type: "greet" });
  step(session, { type: "utterance", updates: COMPLETE });
  assert.equal(JSON.stringify(session), before);
});

test("a blocked content update is dropped and reframed, never entering the spec", () => {
  let session = createSession({ spec: schema.emptyDesign(), turnBudget: 3 });
  ({ session } = step(session, { type: "greet" }));

  // "kill" is a prohibited category; the value must never enter the spec (D24).
  const { session: next, response } = step(session, {
    type: "utterance",
    updates: { "rules.mechanic": "kill the enemy" },
  });
  assert.equal(response.type, "reframe");
  assert.equal(response.category, "violence");
  // The blocked value did not enter the spec, so the field is still empty and the turn is no-progress.
  assert.equal(next.spec.rules.mechanic, "");
  assert.equal(next.turnsSinceProgress, 1);
  assert.equal(fields.roadmap(next.spec).counts.red, 0, "a blocked value is not a red field");
});

test("a mixed utterance keeps the safe value and reframes the blocked one", () => {
  let session = createSession({ spec: schema.emptyDesign() });
  ({ session } = step(session, { type: "greet" }));
  const { session: next, response } = step(session, {
    type: "utterance",
    updates: { "meta.name": "Sudoku", "rules.mechanic": "bet on violence" },
  });
  assert.equal(response.type, "reframe");
  // The safe value applied; the blocked one did not.
  assert.equal(next.spec.meta.name, "Sudoku");
  assert.equal(next.spec.rules.mechanic, "");
  // The safe progress reset the stall counter even though a value was blocked.
  assert.equal(next.turnsSinceProgress, 0);
});


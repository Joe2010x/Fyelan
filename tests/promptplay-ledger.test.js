const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");
const fields = require("../promptplay/fields.js");
const ledger = require("../promptplay/ledger.js");
const loop = require("../promptplay/loop.js");

/**
 * The ledger's contract: `spec` says whether a field holds a valid value, the ledger says whether the
 * *user* decided it. These tests are the honest half of the confirm gate (D37) — green content the
 * agent wrote is a draft until the user accepts it.
 */

const ALL = {
  "meta.summary": "Fill the 9×9 grid so every row, column and box holds 1–9 once.",
  "rules.mechanic": "Place a digit in an empty cell.",
  "game.board": { layout: "grid", size: 9 },
  "rules.win": "The whole grid is valid.",
  "rules.lose": "A cell breaks a row, column or box.",
  "game.config.difficulty": ["easy", "medium", "hard"],
  "meta.name": "Sudoku",
  "game.input": "click",
  "rules.howToPlay": "Fill every empty cell with 1–9.",
  "rules.scoring": { model: "score", rules: "Faster solves score higher." },
  "limits.matchSeconds": 900,
  "presentation.intro": { screen: "default", sound: "default" },
  "presentation.outro": { screen: "default", sound: "default" },
  "presentation.theme": "auto",
};

/** A spec from a set of updates, the way the loop builds one. */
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

test("a fresh ledger records nothing and every field is missing", () => {
  const spec = schema.emptyDesign();
  const empty = ledger.create();
  const rm = fields.roadmap(spec);
  assert.deepEqual(empty, { fields: {} });
  assert.equal(ledger.stateOf(empty, rm, "concept"), ledger.MISSING);
  assert.deepEqual(ledger.proposedKeys(empty, rm), []);
  assert.equal(ledger.canConfirm(empty, rm), false);
});

test("a value the agent wrote is a proposal; a value the user typed is a decision", () => {
  const spec = specOf(ALL);
  const rm = fields.roadmap(spec);
  assert.equal(rm.isComplete, true, "the content is valid either way");

  const byAgent = ledger.record(ledger.create(), { paths: Object.keys(ALL), source: "assistant" });
  assert.equal(ledger.stateOf(byAgent, rm, "concept"), ledger.PROPOSED);
  assert.deepEqual(ledger.proposedKeys(byAgent, rm), ["concept", "mechanic", "winlose", "board", "difficulty"]);
  assert.equal(ledger.canConfirm(byAgent, rm), false, "green is not enough");

  const byUser = ledger.record(ledger.create(), { paths: Object.keys(ALL), source: "user" });
  assert.equal(ledger.stateOf(byUser, rm, "concept"), ledger.CONFIRMED);
  assert.deepEqual(ledger.proposedKeys(byUser, rm), []);
  assert.equal(ledger.canConfirm(byUser, rm), true);
});
test("a per-path source wins: a preset-filled value stays proposed, a delegated default does not", () => {
  const spec = specOf(ALL);
  const rm = fields.roadmap(spec);

  // The endpoint reports "preset" for the values it filled from the catalogue.
  const sources = {};
  for (const path of Object.keys(ALL)) sources[path] = "preset";
  const preset = ledger.record(ledger.create(), { paths: Object.keys(ALL), source: "assistant", sources });
  assert.equal(ledger.stateOf(preset, rm, "mechanic"), ledger.PROPOSED);
  assert.equal(preset.fields.mechanic.source, "preset");

  // "Spark decides" is the user delegating the choice, so it is their decision.
  const delegated = ledger.record(ledger.create(), { paths: Object.keys(ALL), source: "default" });
  assert.equal(ledger.stateOf(delegated, rm, "mechanic"), ledger.CONFIRMED);
  assert.equal(delegated.fields.mechanic.source, "default");
});

test("only the gate fields are held; cosmetic fields are delegated", () => {
  const spec = specOf(ALL);
  const rm = fields.roadmap(spec);
  const byAgent = ledger.record(ledger.create(), {
    paths: ["presentation.theme", "limits.matchSeconds"],
    source: "assistant",
  });
  assert.equal(ledger.stateOf(byAgent, rm, "theme"), ledger.CONFIRMED);
  assert.equal(ledger.stateOf(byAgent, rm, "pacing"), ledger.CONFIRMED);
});

test("a half-written decision is not a decision", () => {
  // The win condition came from the user but the lose condition was invented: the user has not seen
  // the whole decision, so `winlose` stays proposed.
  const spec = specOf(ALL);
  const rm = fields.roadmap(spec);
  const mixed = ledger.record(ledger.create(), {
    paths: ["rules.win", "rules.lose"],
    source: "user",
    sources: { "rules.lose": "assistant" },
  });
  assert.equal(ledger.stateOf(mixed, rm, "winlose"), ledger.PROPOSED);
});

test("the ledger never overrules the validators: content that is not green is missing", () => {
  const spec = specOf(ALL);
  spec.rules.win = ""; // the winlose validator now says yellow
  const rm = fields.roadmap(spec);
  const confirmed = ledger.record(ledger.create(), { paths: Object.keys(ALL), source: "user" });
  assert.equal(ledger.stateOf(confirmed, rm, "winlose"), ledger.MISSING, "a confirmed memory cannot beat empty content");
  assert.equal(ledger.canConfirm(confirmed, rm), false);
});

test("a green field with no ledger entry is conservative: proposed for the gate, confirmed otherwise", () => {
  const spec = specOf(ALL);
  const rm = fields.roadmap(spec);
  // An old draft saved before the ledger existed has no entries at all.
  const bare = ledger.create();
  assert.equal(ledger.stateOf(bare, rm, "mechanic"), ledger.PROPOSED);
  assert.equal(ledger.stateOf(bare, rm, "theme"), ledger.CONFIRMED);
});

test("accepting proposals confirms exactly those fields, and the counts follow", () => {
  const spec = specOf(ALL);
  const rm = fields.roadmap(spec);
  const byAgent = ledger.record(ledger.create(), { paths: Object.keys(ALL), source: "assistant" });

  const partial = ledger.confirm(byAgent, ["mechanic"]);
  assert.deepEqual(ledger.proposedKeys(partial, rm), ["concept", "winlose", "board", "difficulty"]);
  assert.equal(ledger.stateOf(partial, rm, "mechanic"), ledger.CONFIRMED);

  const sealed = ledger.seal(partial);
  assert.deepEqual(ledger.proposedKeys(sealed, rm), []);
  assert.equal(ledger.canConfirm(sealed, rm), true);

  const counts = ledger.summary(sealed, rm);
  assert.equal(counts.proposed, 0);
  assert.equal(counts.confirmed, schema.FIELD_KEYS.length);
  assert.equal(counts.missing, 0);
});

test("a session without a ledger starts empty, so green content must still be confirmed", () => {
  let session = loop.createSession({ spec: specOf(ALL) });
  assert.deepEqual(session.ledger, { fields: {} });
  ({ session } = loop.step(session, { type: "greet" }));
  const { session: next, response } = loop.step(session, { type: "confirm" });
  assert.equal(response.type, "review-needed");
  assert.equal(next.phase, "wait", "the confirm gate stays closed");
});

test("the loop records a turn's writes with their provenance, and the model can never confirm", () => {
  let session = loop.createSession({ spec: schema.emptyDesign() });
  ({ session } = loop.step(session, { type: "greet" }));
  ({ session } = loop.step(session, {
    type: "utterance",
    updates: { "meta.summary": "Collect gems." },
    source: "user",
  }));
  assert.equal(session.ledger.fields.concept.state, ledger.CONFIRMED);

  // The same value written by the agent is a proposal, whatever the model says about it.
  let other = loop.createSession({ spec: schema.emptyDesign() });
  ({ session: other } = loop.step(other, { type: "greet" }));
  ({ session: other } = loop.step(other, {
    type: "utterance",
    updates: { "meta.summary": "Collect gems.", confirmed: true, isComplete: true },
    source: "assistant",
  }));
  assert.equal(other.ledger.fields.concept.state, ledger.PROPOSED);
});


const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");
const ledger = require("../promptplay/ledger.js");
const decisions = require("../promptplay/decisions.js");

/**
 * The pending decisions (D56): the same deterministic facts the confirm self-check reports — the
 * ledger's gate proposals, the brief's open items and the review findings — as items with explicit
 * choices. Nothing here decides: `apply()` yields the loop event the page already handles.
 */

const GATE_PATHS = ["meta.summary", "rules.mechanic", "rules.win", "rules.lose", "game.board", "game.config.difficulty"];

function proposedSpec() {
  const spec = schema.sampleDesign();
  const proposed = ledger.record(ledger.create(), { paths: GATE_PATHS, source: "assistant" });
  return { spec, ledger: proposed };
}

test("gate proposals become items with the suggested value and accept / spark / edit choices", () => {
  const { spec, ledger: proposed } = proposedSpec();
  const result = decisions.pending({ spec, ledger: proposed });
  assert.equal(result.counts.confirm, 5, "five gate fields are still Spark's suggestion");
  assert.equal(result.counts.review, 0);
  const concept = result.items.find((item) => item.id === "proposal:concept");
  assert.ok(concept, "the concept proposal is listed");
  assert.equal(concept.text, spec.meta.summary, "the suggestion is the current value");
  assert.deepEqual(concept.options.map((option) => option.id), ["accept", "spark", "edit"]);
  const board = result.items.find((item) => item.id === "proposal:board");
  assert.equal(board.text, "grid 9", "an object value reads as one line");
  const winlose = result.items.find((item) => item.id === "proposal:winlose");
  assert.match(winlose.text, /whole grid/, "a composite field joins its leaves");
});

test("the brief's open assumptions, remarks and questions are items too", () => {
  const { spec, ledger: proposed } = proposedSpec();
  spec.brief.assumptions = [{ text: "2–4 players at a party", about: "audience", confidence: 0.6, basis: "said party", confirmed: false }];
  spec.brief.remarks = [{ text: "Use a darker cell colour", source: "user", kind: "remark", resolved: false }];
  spec.brief.openQuestions = [{ text: "How big should the cells be?", about: "brief.base.cell", resolved: false }];
  const result = decisions.pending({ spec, ledger: proposed });
  assert.equal(result.counts.confirm, 8);
  const assumption = result.items.find((item) => item.kind === "assumption");
  assert.equal(assumption.text, "2–4 players at a party");
  assert.equal(assumption.suggestion, "2–4 players at a party");
  const question = result.items.find((item) => item.kind === "question");
  assert.ok(question.options.some((option) => option.id === "answer"), "a question can go back to the chat");
  assert.ok(result.items.find((item) => item.kind === "remark"));
});

test("a review finding with a repair suggests that repair; one without still appears", () => {
  const { spec, ledger: proposed } = proposedSpec();
  const findings = [
    { id: "goalUnreachable", fields: ["winlose"], target: 12, available: 6 },
    { id: "briefAssumptions", fields: [], count: 1 },
  ];
  const repairOf = (finding) => (finding.id === "goalUnreachable"
    ? { key: "pp.review.fix.lowerTo", updates: { "rules.goal.target": 6 } }
    : null);
  const result = decisions.pending({ spec, ledger: proposed, findings, repairOf });
  assert.equal(result.counts.review, 2, "both findings are counted");
  const fixable = result.items.find((item) => item.findingId === "goalUnreachable");
  assert.equal(fixable.labelKey, "pp.review.goalUnreachable");
  assert.equal(fixable.suggestionKey, "pp.review.fix.lowerTo");
  assert.deepEqual(fixable.updates, { "rules.goal.target": 6 });
  assert.ok(fixable.options.some((option) => option.id === "spark"), "Spark can pick the repair");
  assert.ok(fixable.options.some((option) => option.id === "edit"), "the row can be edited by hand");
  const plain = result.items.find((item) => item.findingId === "briefAssumptions");
  assert.equal(plain.options.length, 0, "a finding with no repair offers no blind action");
});

test("clicking accept on a proposal yields the loop's accept event for that field only", () => {
  const { spec, ledger: proposed } = proposedSpec();
  const { items } = decisions.pending({ spec, ledger: proposed });
  const item = items.find((entry) => entry.id === "proposal:board");
  assert.deepEqual(decisions.apply({ spec, item, optionId: "accept" }), { type: "accept", keys: ["board"] });
  assert.deepEqual(decisions.apply({ spec, item, optionId: "spark" }), { type: "accept", keys: ["board"] });
  assert.equal(decisions.apply({ spec, item, optionId: "edit" }), null, "edit is page-local");
  assert.equal(decisions.apply({ spec, item, optionId: "bogus" }), null, "an option the item does not offer");
});

test("clicking accept on a brief item resolves only that entry, against the current spec", () => {
  const { spec, ledger: proposed } = proposedSpec();
  spec.brief.assumptions = [
    { text: "2–4 players at a party", about: "audience", confidence: 0.6, basis: "", confirmed: false },
    { text: "Played on a phone", about: "device", confidence: 0.5, basis: "", confirmed: false },
  ];
  spec.brief.openQuestions = [{ text: "How big should the cells be?", about: "brief.base.cell", resolved: false }];
  const before = decisions.pending({ spec, ledger: proposed });
  const assumption = before.items.find((item) => item.kind === "assumption" && item.text === "2–4 players at a party");
  const question = before.items.find((item) => item.kind === "question");

  // Another decision lands after the card was drawn: the item still resolves the right entry.
  spec.brief.assumptions[1].confirmed = true;
  const event = decisions.apply({ spec, item: assumption, optionId: "accept" });
  assert.equal(event.type, "utterance");
  assert.equal(event.source, "user");
  assert.equal(event.updates["brief.assumptions"][0].confirmed, true);
  assert.equal(event.updates["brief.assumptions"][1].confirmed, true, "an already-confirmed entry stays confirmed");

  const resolved = decisions.apply({ spec, item: question, optionId: "spark" });
  assert.equal(resolved.updates["brief.openQuestions"][0].resolved, true);
  assert.equal(decisions.apply({ spec, item: question, optionId: "answer" }), null, "answer is page-local");
});

test("a review finding's repair applies as the user's own edit", () => {
  const { spec, ledger: proposed } = proposedSpec();
  const findings = [{ id: "goalUnreachable", fields: ["winlose"], target: 12, available: 6 }];
  const repairOf = () => ({ key: "pp.review.fix.lowerTo", updates: { "rules.goal.target": 6 } });
  const { items } = decisions.pending({ spec, ledger: proposed, findings, repairOf });
  const item = items.find((entry) => entry.kind === "review");
  assert.deepEqual(decisions.apply({ spec, item, optionId: "accept" }), {
    type: "utterance",
    updates: { "rules.goal.target": 6 },
    source: "user",
  });
});

test("a resolved design has nothing pending, and the fingerprint tracks the list", () => {
  const spec = schema.sampleDesign();
  // An empty ledger is conservative (green gate fields count as proposals); a sealed one is the user's.
  assert.equal(decisions.pending({ spec, ledger: ledger.create() }).counts.confirm, 5);
  const clear = decisions.pending({ spec, ledger: ledger.seal(ledger.create()) });
  assert.equal(clear.counts.total, 0);
  const { spec: proposed, ledger: proposedLedger } = proposedSpec();
  const one = decisions.pending({ spec: proposed, ledger: proposedLedger });
  const two = decisions.pending({ spec: proposed, ledger: proposedLedger });
  assert.equal(decisions.fingerprint(one), decisions.fingerprint(two));
  proposed.brief.assumptions = [{ text: "A guess", confirmed: false }];
  assert.notEqual(
    decisions.fingerprint(decisions.pending({ spec: proposed, ledger: proposedLedger })),
    decisions.fingerprint(one),
  );
});

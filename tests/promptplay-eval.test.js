const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");
const fields = require("../promptplay/fields.js");
const ledger = require("../promptplay/ledger.js");
const knowledge = require("../promptplay/knowledge.js");
const loop = require("../promptplay/loop.js");

/**
 * The offline agent evaluation (D40).
 *
 * "Is the agent good?" is hard to answer from a transcript and easy to answer with assertions. Each
 * scenario below plays a scripted conversation through the *real* loop, ledger and planner — no
 * network, no model — and checks the five properties the product actually cares about:
 *
 *   1. it asks a valuable question, not a form field (and never the checklist's first row by default);
 *   2. it never asks for something already decided;
 *   3. it never lets the agent's own guess become the user's decision;
 *   4. it remembers what the user confirmed;
 *   5. the design it produces matches what the user asked for.
 *
 * The "live" turns are recorded shapes: a real evroc turn for a catalogue game returns the model's
 * values plus the deterministic preset fill with `sources: "preset"` (see D33/D37). Replaying that
 * shape is what makes the live path evaluable without a key.
 */

/** A recorded live turn for "做一个俄罗斯方块": the preset fill the endpoint merges, with its sources. */
function recordedPresetTurn(kind = "falling-blocks", language = "zh-CN") {
  const preset = knowledge.preset(knowledge.byKind(kind), language);
  const sources = {};
  for (const path of Object.keys(preset.updates)) sources[path] = "preset";
  return { updates: preset.updates, sources };
}

/** Play a scripted conversation through the real loop, capturing the roadmap after every turn. */
function play(turns, { spec = schema.emptyDesign(), language = "zh-CN" } = {}) {
  let session = loop.createSession({ spec, ledger: ledger.create(), language });
  const responses = [];
  const snapshots = [];
  const greeted = loop.step(session, { type: "greet" });
  session = greeted.session;
  responses.push(greeted.response);
  snapshots.push(fields.roadmap(session.spec));
  for (const turn of turns) {
    const result = loop.step(session, {
      type: "utterance",
      updates: turn.updates || {},
      sources: turn.sources,
      source: turn.source,
    });
    session = result.session;
    responses.push(result.response);
    snapshots.push(fields.roadmap(session.spec));
  }
  return { session, responses, snapshots };
}


test("eval 1 — the agent opens with the game's idea, and its questions are not form rows", () => {
  const { responses, snapshots } = play([
    { updates: { "meta.summary": "在星空中收集能量晶体" }, source: "user" },
  ]);

  // The greeting's own first move is the concept, not "what is it called?" (D39).
  assert.equal(responses[0].type, "greet");
  const firstNudge = responses[1];
  assert.equal(firstNudge.type, "nudge");
  assert.equal(firstNudge.target, "mechanic", "after the concept, how it plays");

  // Never ask for something already decided, and never for a computed field.
  for (let i = 0; i < responses.length; i += 1) {
    const response = responses[i];
    if (response.type !== "nudge" && response.type !== "re-nudge") continue;
    assert.notEqual(response.target, "feasibility", "feasibility is an explanation, not a question");
    const status = snapshots[i].fields[response.target].status;
    assert.notEqual(status, "green", `asked for ${response.target}, which is already green`);
  }
});

test("eval 2 — a preset-filled design is a review, never a confirmation", () => {
  const { session, responses } = play([recordedPresetTurn()]);
  const last = responses[responses.length - 1];

  assert.equal(fields.roadmap(session.spec).isComplete, true, "the content is valid…");
  assert.equal(last.type, "review-needed", "…but the decisions are still the agent's");
  assert.equal(session.phase, "wait", "the confirm gate stays closed");
  assert.equal(ledger.canConfirm(session.ledger, fields.roadmap(session.spec)), false);
  assert.deepEqual(last.fields, ["concept", "mechanic", "winlose", "board", "difficulty"]);
});

test("eval 3 — the user's decision is the only thing that opens the gate, and it is remembered", () => {
  const { session } = play([recordedPresetTurn()]);
  const rm = fields.roadmap(session.spec);

  // The agent cannot self-confirm: a confirming utterance changes nothing.
  const selfConfirm = loop.step(session, {
    type: "utterance",
    updates: { "meta.name": "俄罗斯方块", confirmed: true, isComplete: true },
  });
  assert.equal(selfConfirm.response.type, "review-needed", "still a review");
  assert.equal(ledger.stateOf(selfConfirm.session.ledger, rm, "mechanic"), ledger.PROPOSED);

  // The user accepting does open it, and the ledger keeps that across a later turn.
  const accepted = loop.step(selfConfirm.session, { type: "accept" });
  assert.equal(accepted.response.type, "confirm-offer");
  const later = loop.step(accepted.session, {
    type: "utterance",
    updates: { "presentation.theme": "neon" },
    source: "user",
  });
  assert.deepEqual(ledger.proposedKeys(later.session.ledger, fields.roadmap(later.session.spec)), []);
  assert.equal(ledger.stateOf(later.session.ledger, fields.roadmap(later.session.spec), "mechanic"), ledger.CONFIRMED);
});

test("eval 4 — the design that comes out is the game the user asked for", () => {
  const { session } = play([recordedPresetTurn("falling-blocks")]);
  const spec = session.spec;
  assert.equal(spec.rules.mechanicKind, "falling-blocks", "the right engine for the package");
  assert.equal(spec.meta.name, "俄罗斯方块", "the catalogue name, in the user's language");
  assert.equal(spec.meta.category, "solo", "still inside the MVP scope");
  assert.equal(spec.feasibility.runnableInBrowser1, true);
  assert.deepEqual(
    fields.roadmap(spec).blockers.filter((blocker) => blocker.status === fields.RED),
    [],
    "no red blockers",
  );
});

test("eval 5 — a fuzzy idea alone decides nothing on the user's behalf", () => {
  // Two hesitant turns with nothing to record: the agent should not answer by filling the checklist.
  const { session, responses } = play([
    { updates: {}, source: "assistant" },
    { updates: {}, source: "assistant" },
  ]);
  assert.equal(fields.roadmap(session.spec).counts.green, 3, "only the structural defaults are decided");
  assert.deepEqual(ledger.proposedKeys(session.ledger, fields.roadmap(session.spec)), []);
  // The questions keep coming, and no fake decision appears.
  assert.equal(responses[responses.length - 1].type, "nudge");
  assert.ok(
    session.turnsSinceProgress < session.turnBudget,
    "the stall offer only comes after the budget is spent",
  );
});



test("eval 6 — a user who jumps around is followed, not marched through the checklist", () => {
  // A real message is messy: a win condition first, a title later, no order to any of it.
  const { responses, session } = play([
    { updates: { "rules.win": "收集 10 个宝石", "rules.lose": "时间用完" }, source: "user" },
    { updates: { "meta.name": "Gem Run" }, source: "user" },
  ]);
  // After the win/lose the agent follows that thread (scoring) instead of restarting at the concept.
  assert.equal(responses[1].target, "scoring");
  // A title does not reset the conversation: the next question is back on the design line.
  assert.notEqual(responses[2].target, "name");
  assert.equal(session.spec.meta.name, "Gem Run", "and the out-of-order answer was kept");
});

test("eval 7 — a thin utterance produces an explicit assumption, not a silent gap (D55)", () => {
  const before = fields.roadmap(schema.emptyDesign());
  const { session } = play([
    {
      updates: { "brief.assumptions": [{ text: "2–4 players at a gathering", about: "audience", confidence: 0.6, confirmed: false }] },
      source: "assistant",
    },
  ]);
  // The assumption is recorded in the brief — not as a field value, and it cannot flip a field green.
  assert.equal(session.spec.brief.assumptions.length, 1);
  assert.equal(session.spec.brief.assumptions[0].confirmed, false, "still the agent's guess");
  const after = fields.roadmap(session.spec);
  assert.equal(after.counts.green, before.counts.green, "no checklist field moved");
  assert.equal(ledger.proposedKeys(session.ledger, after).length, 0, "and no gate field was decided");
  // Recording the assumption is progress, so the turn budget is not spent on it.
  assert.equal(session.turnsSinceProgress, 0);
});

test("eval 8 — a catalogue game carries its conventions and acceptance into the brief (D55)", () => {
  const { session } = play([recordedPresetTurn("grid-deduction", "zh-CN")]);
  const spec = session.spec;
  assert.equal(fields.roadmap(spec).isComplete, true);
  assert.ok(spec.brief.conventions.some((line) => /3×3 宫/.test(line)), "the 3×3 grouping travelled");
  const acceptance = require("../promptplay/brief.js").acceptanceFor(spec);
  assert.ok(acceptance.some((entry) => entry.id === "board" && /grid × 9/.test(entry.text)));
  assert.ok(acceptance.some((entry) => entry.id === "bounds"));
  // The readable brief carries the conventions and the acceptance criteria for the build step.
  const composed = require("../promptplay/brief.js").compose(spec);
  assert.match(composed, /3×3 宫/);
  assert.match(composed, /Acceptance criteria/);

  const klotski = play([recordedPresetTurn("sliding-blocks", "en")]).session.spec;
  assert.ok(klotski.brief.conventions.some((line) => /4×5 board with 10 pieces/.test(line)));
});

test("eval 9 — 'a bit smaller' is a numeric decision, counted as progress, not a vague instruction (D55)", () => {
  const preset = play([recordedPresetTurn("grid-deduction", "zh-CN")]);
  let session = preset.session;
  session = loop.step(session, {
    type: "utterance",
    updates: { "brief.base": { cell: { px: 31 }, surface: { maxWidthPx: 324 } } },
    sources: { "brief.base": "user" },
    source: "user",
  }).session;
  assert.equal(session.spec.brief.base.cell.px, 31);
  assert.equal(session.turnsSinceProgress, 0, "a refinement is progress, not drift");
  const base = require("../promptplay/brief.js").baseFor(session.spec);
  assert.equal(base.cell.px, 31, "the derived base reflects the override");
  assert.equal(base.group.cols, 3, "and keeps what was not overridden");
  assert.match(require("../promptplay/brief.js").compose(session.spec), /cell 31 with gap 2/);
});

test("eval 10 — the build step's questions re-enter the brief as remarks and open questions (D55)", () => {
  const { session, responses } = play([
    {
      updates: {
        "brief.remarks": [{ text: "how big should the cells be?", source: "implementation" }],
        "brief.openQuestions": [{ text: "how big should the cells be?", about: "build" }],
      },
      source: "assistant",
    },
  ]);
  assert.equal(session.spec.brief.remarks[0].source, "implementation");
  assert.equal(session.spec.brief.openQuestions.length, 1);
  const brief = require("../promptplay/brief.js");
  assert.equal(brief.unresolved(session.spec).count, 2);
  const ids = brief.findings(session.spec).map((finding) => finding.id);
  assert.deepEqual(ids, ["briefRemarks", "briefQuestions"]);
  // Recording the question is progress; the next turn still guides the user.
  assert.equal(session.turnsSinceProgress, 0);
  assert.equal(responses[responses.length - 1].type, "nudge");
});

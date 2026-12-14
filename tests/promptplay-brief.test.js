const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");
const knowledge = require("../promptplay/knowledge.js");
const brief = require("../promptplay/brief.js");

/**
 * The design brief (D55): the background a game is built from — audience, experience, non-goals,
 * the scale baseline, the game's conventions, acceptance criteria, assumptions, remarks and the
 * user's own words. The deterministic parts (base, conventions, acceptance) are derived here; the
 * inferred parts are labelled and never confirmed by the model.
 */

test("an empty brief is at rest: nothing unresolved, no findings", () => {
  const spec = schema.emptyDesign();
  const open = brief.unresolved(spec);
  assert.equal(open.count, 0);
  assert.deepEqual(brief.findings(spec), []);
});

test("the base baseline is derived from the mechanic, with the design's sparse overrides on top", () => {
  const sudoku = schema.sampleDesign();
  sudoku.rules.mechanicKind = "grid-deduction";
  const derived = brief.baseFor(sudoku);
  assert.equal(derived.cell.px, 36);
  assert.deepEqual(derived.group, { cols: 3, rows: 3, borderPx: 2, shade: true });

  // "A bit smaller" is a sparse override: the derived values stay, the overridden leaf changes.
  sudoku.brief.base = { cell: { px: 30 }, surface: { maxWidthPx: 320 } };
  const smaller = brief.baseFor(sudoku);
  assert.equal(smaller.cell.px, 30);
  assert.equal(smaller.cell.gapPx, 2, "an unset leaf keeps its derived value");
  assert.equal(smaller.surface.maxWidthPx, 320);
  assert.equal(smaller.surface.maxHeightPx, 480);
  assert.equal(smaller.group.cols, 3);

  // Klotski: 4×5 board with a marked exit (its conventions are what makes it readable).
  const klotski = schema.emptyDesign();
  klotski.rules.mechanicKind = "sliding-blocks";
  klotski.game.board = { layout: "grid", size: 20 };
  const kbase = brief.baseFor(klotski);
  assert.equal(kbase.labels.exit, "exit");
  assert.ok(kbase.cell.px > kbase.group.borderPx);
});

test("out-of-range or malformed base overrides are clamped or dropped, never trusted", () => {
  const base = brief.normalizeBase({
    cell: { px: 9999, gapPx: -5, bogus: 1 },
    surface: { maxWidthPx: "wide" },
    group: { cols: 3, shade: "yes" },
    hitTargetMinPx: 10,
  });
  assert.equal(base.cell.px, 128, "cell.px is clamped to its maximum");
  assert.equal(base.cell.gapPx, 0);
  assert.equal("bogus" in base.cell, false);
  assert.equal("surface" in base, false, "a non-numeric leaf is dropped");
  assert.deepEqual(base.group, { cols: 3 });
  assert.equal(base.hitTargetMinPx, 16);
});

test("the conventions come from the catalogue, and a recorded list wins", () => {
  const sudoku = schema.sampleDesign();
  sudoku.rules.mechanicKind = "grid-deduction";
  const derived = brief.conventionsFor(sudoku, "en");
  assert.ok(derived.some((line) => /3×3 boxes/.test(line)), "the 3×3 grouping is stated");
  const zh = brief.conventionsFor(sudoku, "zh-CN");
  assert.ok(zh.some((line) => /3×3 宫/.test(line)));

  const klotski = schema.emptyDesign();
  klotski.rules.mechanicKind = "sliding-blocks";
  const kconv = brief.conventionsFor(klotski, "en");
  assert.ok(kconv.some((line) => /4×5/.test(line) && /2×2/.test(line)), "the board and the general are stated");
  assert.ok(kconv.some((line) => /exit/i.test(line)));

  sudoku.brief.conventions = ["custom convention"];
  assert.deepEqual(brief.conventionsFor(sudoku, "en"), ["custom convention"]);
});

test("acceptance criteria are derived from the decided fields (and extra ones append after)", () => {
  const spec = schema.sampleDesign();
  spec.rules.goal = { kind: "score", target: 100, perLevel: 0, levels: 0 };
  const list = brief.acceptanceFor(spec);
  const ids = list.map((entry) => entry.id);
  for (const id of ["goal-target", "win-rule", "lose-rule", "rules", "controls", "board", "difficulty", "bounds", "scoring"]) {
    assert.ok(ids.includes(id), `a complete design has ${id}`);
  }
  assert.equal(list.find((entry) => entry.id === "goal-target").text, "Reaching 100 point(s) wins the run.");
  assert.ok(list.every((entry) => entry.source === "derived"));

  spec.brief.acceptance = [{ id: "vibe", text: "Feels calm, not stressful", source: "user" }];
  const withExtra = brief.acceptanceFor(spec);
  assert.equal(withExtra[withExtra.length - 1].id, "vibe");
  assert.equal(withExtra[withExtra.length - 1].source, "user");
});

test("assumptions: bounded, deduped, confidence clamped, never self-confirmed", () => {
  const list = brief.normalizeAssumptions([
    { text: "  Party game for 4  ", about: "audience", confidence: 5, basis: "user said party" },
    { text: "party game for 4", about: "audience", confidence: 0.7 },
    { text: "" },
    "string item",
    { text: "x".repeat(999), confidence: -1 },
  ]);
  assert.equal(list.length, 3);
  assert.equal(list[0].text, "Party game for 4");
  assert.equal(list[0].confidence, 1, "confidence is clamped to 0..1");
  assert.equal(list[0].confirmed, false);
  assert.equal(list[2].text.length, brief.LIMITS.assumptionText);
  assert.equal(list[2].confidence, 0);

  const merged = brief.mergeAssumptions(
    [{ text: "Party game for 4", confirmed: true, confidence: 1 }],
    [{ text: "Party game for 4", confirmed: false }, { text: "Short rounds", about: "pacing", confidence: 0.6 }],
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].confirmed, true, "an existing (confirmed) entry is not overwritten by a repeat");
  assert.equal(merged[1].text, "Short rounds");
});

test("remarks: free notes and suggested patches, sourced and resolved", () => {
  const list = brief.normalizeRemarks([
    { text: "Try a calmer palette", source: "user" },
    { text: "cells look cramped", source: "implementation", kind: "patch", patch: { "brief.base.cell.px": 32 } },
    { text: "bad patch", kind: "patch", patch: { "evil.path": 1 } },
    { text: "Try a calmer palette", source: "assistant" },
  ]);
  assert.equal(list.length, 2, "a patch with no legal leaf is dropped, a duplicate is merged");
  assert.equal(list[0].source, "user");
  assert.equal(list[1].kind, "patch");
  assert.deepEqual(list[1].patch, { "brief.base.cell.px": 32 });
  assert.equal(list[1].resolved, false);
  // Out-of-range patch values are clamped, not stored.
  assert.deepEqual(brief.normalizePatch({ "brief.base.cell.px": 5000 }), { "brief.base.cell.px": 128 });
  assert.equal(brief.normalizePatch({ "brief.base.nope": 3 }), null);
});

test("unresolved lists assumptions, remarks and open questions until the user accepts them", () => {
  const spec = schema.sampleDesign();
  spec.brief.assumptions = [{ text: "2–4 players", about: "audience", confidence: 0.6 }];
  spec.brief.remarks = [{ text: "make the boxes obvious", source: "user" }];
  spec.brief.openQuestions = [{ text: "how long is a round?" }];
  const open = brief.unresolved(spec);
  assert.equal(open.count, 3);
  const ids = brief.findings(spec).map((finding) => finding.id);
  assert.deepEqual(ids, ["briefAssumptions", "briefRemarks", "briefQuestions"]);
  assert.ok(brief.findings(spec).every((finding) => finding.severity === "warn"), "advice, never a blocker");

  const accepted = brief.acceptAll(spec.brief);
  assert.equal(accepted.assumptions[0].confirmed, true);
  assert.equal(accepted.remarks[0].resolved, true);
  assert.equal(accepted.openQuestions[0].resolved, true);
  spec.brief = accepted;
  assert.equal(brief.unresolved(spec).count, 0);
});

test("quotes keep the last few user lines verbatim, bounded and deduped", () => {
  let quotes = [];
  for (let i = 0; i < 12; i += 1) quotes = brief.appendQuote(quotes, `message ${i}`);
  assert.equal(quotes.length, brief.LIMITS.quotes);
  assert.equal(quotes[quotes.length - 1].text, "message 11");
  assert.equal(brief.appendQuote(quotes, "message 11").length, brief.LIMITS.quotes, "a repeat is not added twice");
});

test("compose is the readable contract the generation step reads", () => {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "grid-deduction";
  spec.brief.audience = "Commuters, solo, 5 minutes";
  spec.brief.experience = "Calm focus";
  spec.brief.nonGoals = ["No timer pressure"];
  spec.brief.assumptions = [{ text: "Played on a phone", about: "audience", confidence: 0.7 }];
  spec.brief.quotes = [{ text: "做个数独，在地铁上玩" }];
  spec.brief.remarks = [{ text: "格子要小一点", source: "user" }];
  const text = brief.compose(spec);
  assert.match(text, /DESIGN BRIEF/);
  assert.match(text, /Audience: Commuters/);
  assert.match(text, /Non-goals: No timer pressure/);
  assert.match(text, /3×3 boxes are separated by a thicker border/);
  assert.match(text, /groups 3×3 separated by a 2px border and alternating shading/);
  assert.match(text, /\[board\] Board: grid × 9/);
  assert.match(text, /\[bounds\] One match ends after at most 900 seconds/);
  assert.match(text, /Assumptions .*\n- Played on a phone \(about audience\) \[unconfirmed\]/);
  assert.match(text, /Remarks \/ suggested patches:\n- \(user, open\) 格子要小一点/);
  assert.match(text, /What the user said \(verbatim\):\n- "做个数独，在地铁上玩"/);
});

test("every catalogue game carries conventions and a base baseline", () => {
  for (const game of knowledge.GAMES) {
    const en = knowledge.conventionsFor(game, "en");
    assert.ok(en.length > 0, `${game.kind}: has conventions`);
    assert.ok(knowledge.conventionsFor(game, "zh-CN").length > 0, `${game.kind}: Chinese conventions`);
    assert.ok(game.base && game.base.surface && game.base.cell, `${game.kind}: has a base baseline`);
  }
  const preset = knowledge.preset(knowledge.byKind("grid-deduction"), "zh-CN");
  assert.ok(Array.isArray(preset.updates["brief.conventions"]));
  assert.ok(preset.updates["brief.conventions"].some((line) => /3×3 宫/.test(line)));
});

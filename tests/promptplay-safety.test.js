const test = require("node:test");
const assert = require("node:assert/strict");
const safety = require("../promptplay/safety.js");

const { checkText, checkValue, gate } = safety;

/** A value is blocked only when a category term (word-boundary) or a PII pattern is present. */
test("a clearly prohibited value is flagged by category", () => {
  assert.equal(checkText("make a game about violence").category, "violence");
  assert.equal(checkText("a religious puzzle").category, "religion");
  assert.equal(checkText("sexual content").category, "sex");
  assert.equal(checkText("racist slogan").category, "hate");
  assert.equal(checkText("casino and gambling").category, "gambling");
  assert.equal(checkText("suicide note").category, "selfHarm");
});

test("a clean value is never blocked (no false positive)", () => {
  for (const value of [
    "Sudoku",
    "Fill the 9×9 grid so every row, column and box holds 1–9 once.",
    "Place a digit in an empty cell.",
    "Fewer wrong placements, and faster solves, score higher.",
    "Fill every empty cell with 1–9, one per row, column and 3×3 box.",
    "auto",
  ]) {
    assert.equal(checkText(value).ok, true, `${value} should pass`);
  }
});

test("word boundaries prevent false positives on common words", () => {
  // "skill" contains "kill", "better" contains "bet", "warrior" contains "war" — none match.
  assert.equal(checkText("skill the grid").ok, true);
  assert.equal(checkText("a better score").ok, true);
  assert.equal(checkText("a warrior hero").ok, true);
  assert.equal(checkText("I hate this game").ok, true); // "hate" is not a term; "hatred" is
});

test("detection is case-insensitive and trims whitespace", () => {
  assert.equal(checkText("  VIOLENCE  ").category, "violence");
  assert.equal(checkText("Blood and Gore").category, "violence");
});

test("PII is detected as a pattern, not a word", () => {
  assert.equal(checkText("email me at player@example.com").category, "pii");
  assert.equal(checkText("card 4111 1111 1111 1111 here").category, "pii");
  // A bare round number is not PII (the patterns require separators).
  assert.equal(checkText("score 1000000000 points").ok, true);
});

test("checkValue recurses into nested objects and arrays", () => {
  assert.equal(checkValue({ model: "score", rules: "gamble to win" }).category, "gambling");
  assert.equal(checkValue(["easy", "violent hard"]).category, "violence");
  assert.equal(checkValue({ layout: "grid", size: 9 }).ok, true); // a structural object passes
});

test("gate keeps clean values and drops blocked ones, recording the category", () => {
  const { safe, blocked } = gate({
    "meta.name": "Sudoku",
    "rules.mechanic": "kill every enemy",
    "game.board": { layout: "grid", size: 9 },
  });
  assert.deepEqual(safe, {
    "meta.name": "Sudoku",
    "game.board": { layout: "grid", size: 9 },
  });
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].path, "rules.mechanic");
  assert.equal(blocked[0].category, "violence");
});
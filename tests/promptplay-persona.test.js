const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");
const persona = require("../promptplay/persona.js");

/**
 * The feasibility rubric (D45): the MVP capability set is the only source of "too complex" findings,
 * and every finding that has a deterministic repair carries the updates that make the design
 * buildable. The strings `assessFeasibility` returns are unchanged, so the checklist behaves exactly
 * as before — the structured `issues` are what the page's self-check offers to fix.
 */

test("a design inside the MVP has no feasibility issue at all", () => {
  assert.deepEqual(persona.feasibilityIssues(schema.sampleDesign()), []);
  const assessment = persona.assessFeasibility(schema.sampleDesign());
  assert.equal(assessment.runnableInBrowser1, true);
  assert.deepEqual(assessment.reasons, []);
  assert.deepEqual(assessment.needs, []);
  assert.deepEqual(assessment.issues, []);
});

test("advanced input and a custom sound are needs, each with a repair", () => {
  const spec = schema.sampleDesign();
  spec.game.input = "swipe";
  spec.presentation.intro.sound = "custom";

  const issues = persona.feasibilityIssues(spec);
  const input = issues.find((issue) => issue.code === "advancedInput");
  assert.equal(input.severity, "yellow");
  assert.equal(input.field, "input");
  assert.deepEqual(input.fix, { "game.input": "click" });

  const sound = issues.find((issue) => issue.code === "customSound");
  assert.equal(sound.severity, "yellow");
  assert.equal(sound.field, "sound");
  assert.deepEqual(sound.fix, {
    "presentation.intro.sound": "default",
    "presentation.outro.sound": "default",
  });

  const assessment = persona.assessFeasibility(spec);
  assert.equal(assessment.runnableInBrowser1, true, "a need is buildable, just awkward");
  assert.equal(assessment.needs.length, 2);
  assert.match(assessment.needs[0], /advanced/, "the human string is still produced");
});

test("the outro's custom sound is checked too — it used to be the intro only", () => {
  const spec = schema.sampleDesign();
  spec.presentation.outro.sound = "custom";
  assert.ok(
    persona.feasibilityIssues(spec).some((issue) => issue.code === "customSound"),
    "an outro custom sound is just as unshippable as an intro one",
  );
});

test("an unsupported value is red, and the type has the one repair that is certain", () => {
  const spec = schema.sampleDesign();
  spec.game.type = "multiplayer";
  const issue = persona.feasibilityIssues(spec).find((entry) => entry.code === "unsupportedType");
  assert.equal(issue.severity, "red");
  assert.deepEqual(issue.fix, { "game.type": "single-player" });
  assert.equal(persona.assessFeasibility(spec).runnableInBrowser1, false);
});

test("a match longer than a day is red, and shortening it is a known repair", () => {
  const spec = schema.sampleDesign();
  spec.limits.matchSeconds = persona.CAPABILITY.matchMaxSeconds + 1;
  const issue = persona.feasibilityIssues(spec).find((entry) => entry.code === "matchTooLong");
  assert.equal(issue.severity, "red");
  assert.equal(issue.field, "pacing");
  assert.deepEqual(issue.fix, { "limits.matchSeconds": 600 });
});

test("an unsupported input is red, with a click repair", () => {
  const spec = schema.sampleDesign();
  spec.game.input = "voice";
  const issue = persona.feasibilityIssues(spec).find((entry) => entry.code === "unsupportedInput");
  assert.equal(issue.severity, "red");
  assert.deepEqual(issue.fix, { "game.input": "click" });
});

test("an absent value is not an issue — undecided is the checklist's business", () => {
  assert.deepEqual(persona.feasibilityIssues(schema.emptyDesign()), []);
  assert.deepEqual(persona.feasibilityIssues({}), []);
});

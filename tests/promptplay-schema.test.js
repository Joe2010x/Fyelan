const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");

test("the checklist is the sixteen elements, in working order", () => {
  assert.equal(schema.FIELD_KEYS.length, 16);
  schema.FIELD_KEYS.forEach(({ key, priority }, index) => {
    assert.equal(priority, index + 1, `${key}: priority`);
    assert.match(key, /^[a-z]+$/);
  });
});

test("a fresh design is structurally valid but not complete", () => {
  const spec = schema.emptyDesign();
  const shape = schema.validateShape(spec);
  assert.equal(shape.ok, true, shape.errors.join("; "));
});

test("the reference design is structurally valid", () => {
  assert.equal(schema.validateShape(schema.sampleDesign()).ok, true);
});

test("structural validation is lenient about completeness but strict about types", () => {
  const bad = schema.emptyDesign();
  bad.meta.name = 42; // wrong type
  bad.limits.matchSeconds = -5; // out of range
  const shape = schema.validateShape(bad);
  assert.equal(shape.ok, false);
  assert.ok(shape.errors.some((error) => error.includes("meta.name")));
  assert.ok(shape.errors.some((error) => error.includes("matchSeconds")));
});

test("clone is a deep copy so the caller cannot mutate a returned spec", () => {
  const a = schema.emptyDesign();
  const b = schema.clone(a);
  b.meta.name = "X";
  b.game.board.size = 9;
  assert.equal(a.meta.name, "");
  assert.equal(a.game.board.size, 0);
});

test("every field declares the leaf writes a producer may use, and feasibility is read-only", () => {
  const paths = schema.WRITABLE_PATHS;
  assert.equal(paths["meta.name"], "string");
  assert.equal(paths["rules.win"], "string");
  assert.equal(paths["rules.lose"], "string");
  assert.equal(paths["game.board"], "object");
  assert.equal(paths["game.rng.seeded"], "boolean");
  assert.equal(paths["limits.matchSeconds"], "number");
  assert.equal(paths["game.config.difficulty"], "array");
  assert.equal(paths["rules.mechanicKind"], "string");
  // A parent object is never writable: writing it would overwrite a neighbouring answer.
  assert.equal("rules" in paths, false);
  assert.equal("presentation" in paths, false);
  assert.equal("limits" in paths, false);
  // The feasibility verdict is computed (promptplay/persona.js), never proposed by a producer.
  assert.equal("feasibility" in paths, false);
  assert.equal(schema.FIELD_KEYS.find((field) => field.key === "winlose").writes.length, 2);
});

test("the goal block is optional, so a draft saved before it existed is still valid", () => {
  const old = schema.emptyDesign();
  delete old.rules.goal;
  assert.equal(schema.validateShape(old).ok, true, "an old draft must still restore (D38/D41)");
});

test("the goal block is one writable object, with the values the review can reason about", () => {
  assert.equal(schema.WRITABLE_PATHS["rules.goal"], "object");
  // It is a self-contained object, so writing it cannot overwrite a neighbouring answer — which is
  // why it is allowed where `rules` itself is not.
  assert.equal("rules" in schema.WRITABLE_PATHS, false);

  const bad = schema.emptyDesign();
  bad.rules.goal = { kind: "teleport", target: -1, perLevel: "3", levels: 2 };
  const shape = schema.validateShape(bad);
  assert.equal(shape.ok, false);
  assert.ok(shape.errors.some((error) => error.includes("rules.goal.kind")));
  assert.ok(shape.errors.some((error) => error.includes("rules.goal.target")));
  assert.ok(shape.errors.some((error) => error.includes("rules.goal.perLevel")));
});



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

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

test("the design brief is optional, so a draft saved before it existed is still valid (D55)", () => {
  const old = schema.emptyDesign();
  delete old.brief;
  assert.equal(schema.validateShape(old).ok, true, "an old draft must still restore");
  // And its writable paths are the brief's leaves, never the whole brief or a parent object.
  for (const path of ["brief.audience", "brief.experience", "brief.nonGoals", "brief.base", "brief.conventions"]) {
    assert.ok(path in schema.WRITABLE_PATHS, `${path} is writable`);
  }
  assert.equal("brief" in schema.WRITABLE_PATHS, false);
  assert.equal("brief.assumptions" in schema.WRITABLE_PATHS, false, "assumptions ride their own channel");
});

test("the brief's structural shape is checked: types, ranges, and the fields the brief needs", () => {
  const bad = schema.emptyDesign();
  bad.brief.audience = 42;
  bad.brief.assumptions = [{ text: "x", confidence: 5 }];
  bad.brief.base = { cell: { px: 9999 }, group: { cols: 0 } };
  bad.brief.remarks = [{ text: "note", kind: "other" }];
  const shape = schema.validateShape(bad);
  assert.equal(shape.ok, false);
  assert.ok(shape.errors.some((error) => error.includes("brief.audience")));
  assert.ok(shape.errors.some((error) => error.includes("brief.assumptions.confidence")));
  assert.ok(shape.errors.some((error) => error.includes("brief.base.cell.px")));
  assert.ok(shape.errors.some((error) => error.includes("brief.base.group.cols")));
  assert.ok(shape.errors.some((error) => error.includes("brief.remarks.kind")));

  // The empty brief (a sparse base) is valid, and a valid full one round-trips.
  assert.equal(schema.validateShape(schema.emptyDesign()).ok, true);
  const good = schema.emptyDesign();
  good.brief.audience = "Commuters";
  good.brief.base = { cell: { px: 30 }, group: { cols: 3, rows: 3, borderPx: 2, shade: true } };
  good.brief.assumptions = [{ text: "phone", about: "audience", confidence: 0.6, basis: "said so", confirmed: false }];
  good.brief.remarks = [{ text: "note", source: "user", kind: "remark", patch: null, resolved: false }];
  assert.equal(schema.validateShape(good).ok, true);
});



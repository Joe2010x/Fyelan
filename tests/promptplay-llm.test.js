const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");
const fields = require("../promptplay/fields.js");
const loop = require("../promptplay/loop.js");
const llm = require("../promptplay/llm.js");

const { stubProvider, httpProvider, resolve, withFallback, FIELD_LABELS } = llm;

// The extraction hook's output that makes a design complete (mirrors the loop test).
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

test("the stub is always available and named stub", () => {
  assert.equal(stubProvider.name, "stub");
  assert.equal(stubProvider.available({ key: null }), true);
  assert.equal(stubProvider.available({ key: "secret" }), true);
});

test("stub extraction is deterministic and fills the field the loop is nudging", () => {
  // A content field: the user's message fills it.
  const updates = stubProvider.extract(schema.emptyDesign(), "Sudoku", { lastNudge: "name" });
  assert.deepEqual(updates, { "meta.name": "Sudoku" });
  // Deterministic: the same input gives the same output.
  assert.deepEqual(stubProvider.extract(schema.emptyDesign(), "Sudoku", { lastNudge: "name" }), updates);
  // A defaultable field: the stub applies its default, ignoring the message.
  assert.deepEqual(stubProvider.extract(schema.emptyDesign(), "anything", { lastNudge: "type" }), {
    "game.type": "single-player",
  });
  // Nothing to nudge: an empty update — a no-progress turn the loop decides, not the provider.
  assert.deepEqual(stubProvider.extract(schema.emptyDesign(), "hi", { lastNudge: null }), {});
});

test("stub defaultFor returns a field's default for a Spark-decides tap", () => {
  assert.deepEqual(stubProvider.defaultFor("type"), { "game.type": "single-player" });
  assert.deepEqual(stubProvider.defaultFor("name"), {}); // a content field has no default
  assert.deepEqual(stubProvider.defaultFor(null), {});
});

test("stub wording renders each response type and is silent for an unknown one", () => {
  assert.equal(stubProvider.word({ type: "greet", text: "Hi" }).text, "Hi");
  assert.equal(stubProvider.word({ type: "greet", text: "Hi" }).kind, "spark");
  assert.equal(stubProvider.word({ type: "nudge", target: "name" }).text, `Let's work on ${FIELD_LABELS.name}.`);
  assert.equal(stubProvider.word({ type: "confirmed" }).text, "Done — the design is ready to generate.");
  assert.equal(stubProvider.word({ type: "not-ready", blockers: [1, 2] }).text, "Not quite — 2 thing(s) still need work.");
  assert.equal(stubProvider.word({ type: "unknown" }), null);
});

test("the http provider is available only when a key is present", () => {
  const http = httpProvider({ endpoint: "/api/design/llm" });
  assert.equal(http.name, "http");
  assert.equal(http.available({ key: null }), false);
  assert.equal(http.available({ key: "" }), false);
  assert.equal(http.available({ key: "secret" }), true);
});

test("resolve falls back to the stub without a key, to the live provider with one", () => {
  const http = httpProvider({ endpoint: "/api/design/llm" });
  assert.equal(resolve({ providers: [http], key: null }).name, "stub");
  assert.equal(resolve({ providers: [http], key: "secret" }).name, "http");
  // No providers at all: the stub.
  assert.equal(resolve({ providers: [], key: "secret" }).name, "stub");
  // A throwing provider is skipped, the chain continues.
  const broken = { name: "broken", available: () => { throw new Error("down"); } };
  assert.equal(resolve({ providers: [broken], key: "secret" }).name, "stub");
});

test("withFallback degrades to the stub when a provider throws at call time", async () => {
  const broken = {
    name: "broken",
    available: () => true,
    extract: () => { throw new Error("down"); },
    defaultFor: () => { throw new Error("down"); },
    word: () => { throw new Error("down"); },
  };
  const guarded = withFallback(broken);
  // The stub fills the nudged field in place of the broken provider — the UI never sees an error.
  assert.deepEqual(await guarded.extract(schema.emptyDesign(), "Sudoku", { lastNudge: "name" }), { "meta.name": "Sudoku" });
  // defaultFor stays synchronous (a Spark-decides tap needs no model call).
  assert.deepEqual(guarded.defaultFor("type"), { "game.type": "single-player" });
  assert.equal((await guarded.word({ type: "confirmed" })).text, "Done — the design is ready to generate.");
  // A working provider is untouched.
  const ok = withFallback(stubProvider);
  assert.deepEqual(await ok.extract(schema.emptyDesign(), "Sudoku", { lastNudge: "name" }), { "meta.name": "Sudoku" });
});

test("the provider only proposes updates; it never carries a status or a complete decision", () => {
  const updates = stubProvider.extract(schema.emptyDesign(), "Sudoku", { lastNudge: "name" });
  for (const key of Object.keys(updates)) {
    assert.match(key, /^(meta|rules|game|limits|presentation)\./, "updates only touch field paths");
  }
  assert.equal("status" in updates, false);
  assert.equal("isComplete" in updates, false);
});

test("a bad value the provider proposes cannot flip a field green — the validators decide", () => {
  let session = loop.createSession({ spec: schema.emptyDesign() });
  ({ session } = loop.step(session, { type: "greet" }));
  // Feed a value as the provider would; the field stays not-green.
  ({ session } = loop.step(session, { type: "utterance", updates: { "game.type": "multiplayer" } }));
  const rm = fields.roadmap(session.spec);
  assert.equal(rm.fields.type.status, fields.RED);
  assert.equal(rm.isComplete, false);
  // The confirm gate is refused while a field is not green.
  ({ session } = loop.step(session, { type: "confirm" }));
  assert.equal(session.phase, "collect", "confirm is refused while a field is not green");
});

test("the provider can fill a design green and the gate then opens, exactly as the validators say", () => {
  let session = loop.createSession({ spec: schema.emptyDesign() });
  ({ session } = loop.step(session, { type: "greet" }));
  ({ session } = loop.step(session, { type: "utterance", updates: COMPLETE }));
  assert.equal(fields.roadmap(session.spec).isComplete, true);
  ({ session } = loop.step(session, { type: "confirm" }));
  assert.equal(session.phase, "review", "the gate opens only when every field is green");
  ({ session } = loop.step(session, { type: "review" }));
  assert.equal(session.confirmed, true);
});

test("a guarded live provider resolves to itself with a key, but a failed call falls back to the stub", async () => {
  // The chain picks the live provider when a key is present.
  const http = httpProvider({ endpoint: "/api/design/llm" });
  const resolved = resolve({ providers: [http], key: "secret" });
  assert.equal(resolved.name, "http");
  // The live provider's hooks fetch the Worker; a call that fails (here, no server in the test)
  // throws, and withFallback degrades to the stub so the design page stays up.
  const guarded = withFallback(resolved);
  assert.deepEqual(await guarded.extract(schema.emptyDesign(), "Sudoku", { lastNudge: "name" }), { "meta.name": "Sudoku" });
});

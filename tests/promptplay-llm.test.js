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

test("the provider can fill a design green, but the gate needs the user's decision too", () => {
  let session = loop.createSession({ spec: schema.emptyDesign() });
  ({ session } = loop.step(session, { type: "greet" }));
  // The provider's own values are proposals, however valid they are (D37).
  const filled = loop.step(session, { type: "utterance", updates: COMPLETE });
  session = filled.session;
  assert.equal(fields.roadmap(session.spec).isComplete, true);
  assert.equal(filled.response.type, "review-needed", "green content the agent wrote is a draft");

  const refused = loop.step(session, { type: "confirm" });
  assert.equal(refused.session.phase, "wait", "the gate stays closed until the user accepts");

  ({ session } = loop.step(session, { type: "accept" }));
  assert.equal(session.phase, "confirm", "accepting the proposals is what opens it");
  ({ session } = loop.step(session, { type: "confirm" }));
  assert.equal(session.phase, "review");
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

test("the stub's turn recognises a classic game and fills a whole preset in the user's language", () => {
  const result = stubProvider.turn(schema.emptyDesign(), "你知道华容道吗？我想做一个这样的游戏", {
    lastNudge: "name",
    language: "en",
  });
  assert.equal(result.language, "zh-CN");
  assert.equal(result.updates["meta.name"], "华容道");
  assert.equal(result.updates["rules.mechanicKind"], "sliding-blocks");
  assert.match(result.reply, /华容道/);
  // The preset alone is a complete, generatable design — one turn, not sixteen questions.
  const spec = loop.applyUpdates(schema.emptyDesign(), result.updates);
  assert.equal(fields.roadmap(spec).isComplete, true);
});

test("the stub's turn answers the current step, and says plainly when it learned nothing", () => {
  const session = { lastNudge: "name", language: "en" };
  const named = stubProvider.turn(schema.emptyDesign(), "Cloud Hopper", session);
  assert.deepEqual(named.updates, { "meta.name": "Cloud Hopper" });
  assert.match(named.reply, /Name/);
  // A defaultable step is not silently overwritten by an unrelated message.
  const nothing = stubProvider.turn(schema.emptyDesign(), "hmm", { lastNudge: "board", language: "en" });
  assert.deepEqual(nothing.updates, {});
  assert.match(nothing.reply, /didn't catch/i);
  // "You choose" is the one case a default applies.
  const decided = stubProvider.turn(schema.emptyDesign(), "你定吧", { lastNudge: "board", language: "zh-CN" });
  assert.deepEqual(decided.updates, { "game.board": { layout: "grid", size: 9 } });
  assert.match(decided.reply, /默认/);
});

test("stub wording follows the session language, and keeps the phrase key for a re-render", () => {
  const zh = stubProvider.word({ type: "nudge", target: "name" }, { language: "zh-CN" });
  assert.equal(zh.text, "我们来定一下名称吧。");
  assert.deepEqual(zh.phrase, { key: "nudge", params: { fieldKey: "name" } });
  assert.match(stubProvider.word({ type: "conclude-offer" }, { language: "zh-CN" }).text, /草稿/);
  assert.match(stubProvider.word({ type: "reframe" }, { language: "en" }).text, /family-friendly/);
});

test("onError observes a failed live call, and the stub still answers the turn", async () => {
  const seen = [];
  const broken = {
    name: "broken",
    available: () => true,
    extract: () => { throw new Error("down"); },
    defaultFor: () => ({}),
    word: () => { throw new Error("down"); },
    turn: () => { throw new Error("down"); },
  };
  const guarded = withFallback(broken, { onError: (error, hook) => seen.push(hook) });
  const result = await guarded.turn(schema.emptyDesign(), "我想做数独", { lastNudge: "name", language: "en" });
  assert.deepEqual(seen, ["turn"]);
  assert.equal(result.updates["meta.name"], "数独");
});

test("asking whether it knows a game answers and asks first — nothing is filled yet", () => {
  const session = { lastNudge: "name", language: "zh-CN" };
  const asked = stubProvider.turn(schema.emptyDesign(), "你知道华容道吗？", session);
  assert.deepEqual(asked.updates, {}, "a question never becomes a field value");
  assert.equal(asked.pendingGame, "sliding-blocks");
  assert.match(asked.reply, /华容道/);
  assert.match(asked.reply, /要做一个/);

  // A follow-up question about it is answered from the pending game, still without filling fields.
  const how = stubProvider.turn(schema.emptyDesign(), "它怎么玩？", { ...session, pendingGame: "sliding-blocks" });
  assert.deepEqual(how.updates, {});
  assert.match(how.reply, /玩法/);

  // A yes fills the preset and clears the pending game.
  const yes = stubProvider.turn(schema.emptyDesign(), "要", { ...session, pendingGame: "sliding-blocks" });
  assert.equal(yes.updates["meta.name"], "华容道");
  assert.equal(yes.updates["rules.mechanicKind"], "sliding-blocks");
  assert.equal(yes.pendingGame, null);
  const spec = loop.applyUpdates(schema.emptyDesign(), yes.updates);
  assert.equal(fields.roadmap(spec).isComplete, true);
});

test("an explicit request fills the preset immediately (the user already decided)", () => {
  const result = stubProvider.turn(schema.emptyDesign(), "我想做一个俄罗斯方块", { lastNudge: "name", language: "zh-CN" });
  assert.equal(result.updates["rules.mechanicKind"], "falling-blocks");
  assert.equal(result.pendingGame, null);
});

test("a general game question lists the known games instead of filling the checklist", () => {
  const asked = stubProvider.turn(schema.emptyDesign(), "知道什么游戏", { lastNudge: "name", language: "zh-CN" });
  assert.deepEqual(asked.updates, {}, "a question is never a field value");
  assert.equal(asked.replyOnly, true);
  assert.match(asked.reply, /华容道/);
  assert.match(asked.reply, /俄罗斯方块/);
  assert.match(asked.reply, /你想做哪一个/);

  const en = stubProvider.turn(schema.emptyDesign(), "what games do you know?", { lastNudge: "name", language: "en" });
  assert.deepEqual(en.updates, {});
  assert.match(en.reply, /Sliding Blocks/);

  // "You choose" at a defaultable step still applies the default (it is not a game question).
  const decided = stubProvider.turn(schema.emptyDesign(), "随便什么都可以吗", { lastNudge: "board", language: "zh-CN" });
  assert.deepEqual(decided.updates, { "game.board": { layout: "grid", size: 9 } });
});

test("a pending game accepts a loose yes (开始吧) and fills the preset", () => {
  const result = stubProvider.turn(schema.emptyDesign(), "基本正确那开始吧", {
    lastNudge: "name",
    language: "zh-CN",
    pendingGame: "sliding-blocks",
  });
  assert.equal(result.updates["meta.name"], "华容道");
  assert.equal(result.updates["rules.mechanicKind"], "sliding-blocks");
  assert.equal(result.pendingGame, null);
});

test("“就做这个华容道” is an explicit request and fills the preset directly", () => {
  const result = stubProvider.turn(schema.emptyDesign(), "就做这个华容道", { lastNudge: "name", language: "zh-CN" });
  assert.equal(result.updates["meta.name"], "华容道");
  assert.equal(result.pendingGame, null);
});

test("a commitment to spark's suggestion is an explicit request, not a question", () => {
  // A live turn showed the cost of the old rule: the user agreed ("那就按你说的做俄罗斯方块吧") and
  // the gate read it as a question, so nothing was written and the design never advanced.
  const result = stubProvider.turn(schema.emptyDesign(), "那就按你说的做俄罗斯方块吧", {
    lastNudge: "name",
    language: "zh-CN",
  });
  assert.equal(result.updates["meta.name"], "俄罗斯方块");
  assert.equal(result.updates["rules.mechanicKind"], "falling-blocks");
  assert.equal(result.pendingGame, null);

  // A real question still writes nothing.
  const asked = stubProvider.turn(schema.emptyDesign(), "俄罗斯方块怎么玩？", { lastNudge: "name", language: "zh-CN" });
  assert.deepEqual(asked.updates, {});
});

test("a bug report is answered, never stored as a field value", () => {
  const result = stubProvider.turn(schema.emptyDesign(), "移动有bug", { lastNudge: "name", language: "zh-CN" });
  assert.deepEqual(result.updates, {});
  assert.equal(result.replyOnly, true);
  assert.match(result.reply, /操作、规则还是目标/);
});


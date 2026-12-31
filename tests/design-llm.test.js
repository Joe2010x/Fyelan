const test = require("node:test");
const assert = require("node:assert/strict");
const { handleDesignLlm, complete } = require("../src/design-llm.js");
const schema = require("../promptplay/schema.js");

/**
 * Contract tests for `/api/design/llm` (Phase 2b). These run in node: the ESM handler is required
 * (node reparses it), the auth is stubbed via a Better Auth session cookie, and the evroc call is a
 * mocked global `fetch`. A live model is never hit (no key in CI, no network); `@live` would.
 */

/** A fake evroc response the endpoint will read: choices[0].message.content. */
function evrocReply(content) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content } }] }),
  };
}

/**
 * A fake evroc that answers the two calls of a turn differently (D35). They are told apart by their
 * contract rather than their wording: only the extraction call asks for JSON. `onCall` receives each
 * request body, in order, so a test can assert on both prompts and both budgets.
 */
function evrocTurn({ extract = '{"updates":{}}', speech = "Here is a thought.", onCall } = {}) {
  const answer = (value, body) => (typeof value === "function" ? value(body) : value);
  return async (url, init) => {
    const body = JSON.parse(init.body);
    if (onCall) onCall(body);
    const system = body.messages[0].content;
    return evrocReply(system.includes("Output ONLY JSON") ? answer(extract, body) : answer(speech, body));
  };
}

/** A Worker env; auth is injected via `getSession` (production uses the real Better Auth). */
function envWith({ key = "test-key", authed = true } = {}) {
  const env = {
    EVROC_LLM_API_KEY: key,
    EVROC_LLM_URL: "https://models.think.evroc.com",
    EVROC_LLM_MODEL: "test-model",
    getSession: async () => (authed ? { user: { id: "u-1" } } : null),
  };
  return env;
}

function post(body) {
  return new Request("https://fyelan.test/api/design/llm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

async function bodyJson(response) {
  const text = await response.text();
  return JSON.parse(text);
}

// A session the fake Better Auth returns, keyed by the cookie the test sends.
const originalFetch = global.fetch;

test("a design LLM call without a key answers 503 so the client degrades to the stub", async () => {
  const response = await handleDesignLlm(post({ kind: "word", response: { type: "greet" } }), envWith({ key: "" }));
  assert.equal(response.status, 503);
  const body = await bodyJson(response);
  assert.equal(body.error, "llm_unavailable");
});

test("a design LLM call without a session answers 401 (login-gated, D14)", async () => {
  const response = await handleDesignLlm(post({ kind: "word", response: { type: "greet" } }), envWith({ authed: false }));
  assert.equal(response.status, 401);
});

test("extract sends an OpenAI-shaped request to evroc and returns only legal updates", async () => {
  let called = null;
  global.fetch = async (url, init) => {
    called = { url, body: JSON.parse(init.body), headers: init.headers };
    return evrocReply('{"updates": {"meta.name": "Sudoku"}}');
  };
  try {
    const response = await handleDesignLlm(
      post({ kind: "extract", message: "call it Sudoku", lastNudge: "name", language: "en", spec: {} }),
      envWith({}),
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await bodyJson(response), { updates: { "meta.name": "Sudoku" } });
    // The request is the OpenAI-compatible contract with the bearer key.
    assert.match(called.url, /\/v1\/chat\/completions$/);
    assert.equal(called.headers.authorization, "Bearer test-key");
    assert.equal(called.body.model, "test-model");
    assert.equal(called.body.temperature, 0.2);
    assert.equal(called.body.messages.length, 2);
  } finally {
    global.fetch = originalFetch;
  }
});

test("a proposed update can never carry a status or an invented path — the validators decide", async () => {
  global.fetch = async () =>
    evrocReply(JSON.stringify({ updates: { "meta.name": "X", status: "green", isComplete: true, "evil.x": 1 } }));
  try {
    const response = await handleDesignLlm(
      post({ kind: "extract", message: "x", lastNudge: "name", language: "en", spec: {} }),
      envWith({}),
    );
    assert.deepEqual(await bodyJson(response), { updates: { "meta.name": "X" } });
  } finally {
    global.fetch = originalFetch;
  }
});

test("a model that returns no usable content answers 503 (degrade to the stub), not 500", async () => {
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [] }) });
  try {
    const response = await handleDesignLlm(
      post({ kind: "word", response: { type: "greet" }, language: "en" }),
      envWith({}),
    );
    assert.equal(response.status, 503);
  } finally {
    global.fetch = originalFetch;
  }
});

test("word returns a spoken line in the current language", async () => {
  let called = null;
  global.fetch = async (url, init) => {
    called = JSON.parse(init.body);
    return evrocReply("Let's start with the name.");
  };
  try {
    const response = await handleDesignLlm(
      post({ kind: "word", response: { type: "nudge", target: "name" }, language: "en" }),
      envWith({}),
    );
    assert.equal(response.status, 200);
    const body = await bodyJson(response);
    assert.equal(body.text, "Let's start with the name.");
    assert.equal(body.kind, "spark");
    assert.equal(called.temperature, 0.7);
  } finally {
    global.fetch = originalFetch;
  }
});

test("a reframe is worded by the model as a gentle redirect, without naming the topic", async () => {
  let called = null;
  global.fetch = async (url, init) => {
    called = JSON.parse(init.body);
    return evrocReply("That's outside a simple game — let's name it instead.");
  };
  try {
    const response = await handleDesignLlm(
      post({ kind: "word", response: { type: "reframe", target: "name", category: "violence" }, language: "en" }),
      envWith({}),
    );
    assert.equal(response.status, 200);
    const body = await bodyJson(response);
    assert.equal(body.text, "That's outside a simple game — let's name it instead.");
    assert.equal(body.kind, "spark");
    // The model is told to gently decline and turn to the field — and to keep it family-facing.
    assert.match(called.messages[1].content, /reframe/i);
  } finally {
    global.fetch = originalFetch;
  }
});

function get() {
  return new Request("https://fyelan.test/api/design/llm", { method: "GET" });
}

test("the availability probe answers a boolean for a signed-in session and never the key", async () => {
  const ok = await handleDesignLlm(get(), envWith({}));
  assert.equal(ok.status, 200);
  const okBody = await bodyJson(ok);
  assert.deepEqual(okBody, { available: true, reason: "ok" });
  assert.equal(JSON.stringify(okBody).includes("test-key"), false, "the key never reaches the client");

  const noKey = await bodyJson(await handleDesignLlm(get(), envWith({ key: "" })));
  assert.deepEqual(noKey, { available: false, reason: "no_key" });

  const guest = await handleDesignLlm(get(), envWith({ authed: false }));
  assert.equal(guest.status, 401);
});

test("a turn is two calls: a JSON note-taker, then a plain-text voice", async () => {
  const calls = [];
  global.fetch = evrocTurn({
    extract: '```json\n{"updates":{"meta.name":"华容道","rules.win":"到达出口","rules":"oops","feasibility":{"runnableInBrowser1":false}}}\n```',
    speech: "知道，这是华容道。要按经典摆法做一个吗？",
    onCall: (body) => calls.push(body),
  });
  try {
    const response = await handleDesignLlm(
      post({
        kind: "turn",
        message: "我想做一个华容道",
        language: "en",
        detected: "zh-CN",
        history: [{ role: "user", text: "hi" }],
        spec: { meta: { name: "" } },
        remaining: [{ key: "name" }],
      }),
      envWith({}),
    );
    assert.equal(response.status, 200);
    const body = await bodyJson(response);
    assert.equal(calls.length, 2, "one extraction call and one speech call");
    // A parent object (`rules`), a read-only verdict (`feasibility`) and a status are all dropped.
    assert.equal("rules" in body.updates, false);
    assert.equal("feasibility" in body.updates, false);
    // The model's legal values survive…
    assert.equal(body.updates["meta.name"], "华容道");
    assert.equal(body.updates["rules.win"], "到达出口");
    // …and a known game the user asked for fills the rest from the deterministic preset, so the
    // package gets the right engine.
    assert.equal(body.updates["rules.mechanicKind"], "sliding-blocks");
    assert.deepEqual(body.updates["game.board"], { layout: "grid", size: 20 });
    assert.equal(body.updates["game.input"], "click");
    assert.equal(body.updates["limits.matchSeconds"], 900);
    assert.equal(body.reply, "知道，这是华容道。要按经典摆法做一个吗？");
    // Provenance travels with the values (D37): the model's own write is the agent's, a preset fill
    // is the catalogue's — the ledger needs both to know what the user has actually decided.
    assert.equal(body.sources["meta.name"], "assistant");
    assert.equal(body.sources["rules.win"], "assistant");
    assert.equal(body.sources["rules.mechanicKind"], "preset");
    assert.equal(body.sources["limits.matchSeconds"], "preset");
    // The extraction call is the cheap, low-temperature one; the voice gets the real prose budget.
    assert.equal(calls[0].temperature, 0.2);
    assert.equal(calls[0].max_tokens, 400);
    assert.equal(calls[1].temperature, 0.7);
    assert.equal(calls[1].max_tokens, 700);
    // The voice is told what the note-taker just wrote, so it can confirm it in its own words — and
    // a preset that filled fourteen fields is summarised, never recited.
    assert.match(calls[1].messages[0].content, /design notes just recorded: name, concept, mechanic, board and 9 more/);
    assert.equal(JSON.parse(calls[1].messages[1].content).changed.includes("rules.win"), true);
    // Reasoning is disabled by default: the model otherwise spends the token budget thinking and
    // returns content: null (the bug that made the live path degrade to the stub).
    assert.deepEqual(calls[0].chat_template_kwargs, { enable_thinking: false });
    // The prompt carries the user's language, the leaf writes and the game question instruction.
    assert.match(calls[0].messages[0].content, /Simplified Chinese/);
    assert.match(calls[0].messages[0].content, /rules\.win/);
    assert.match(calls[0].messages[0].content, /华容道/);
    assert.match(calls[0].messages[0].content, /Value rules/);
    assert.match(calls[0].messages[0].content, /game\.type: always "single-player"/);
    // The numbers behind the win condition are a legal write, but only from what the user said (D41).
    assert.match(calls[0].messages[0].content, /rules\.goal/);
    assert.match(calls[0].messages[0].content, /Never invent a number the user did not say/);
    // The user content is the structured context, including the message and the history.
    assert.match(calls[0].messages[1].content, /华容道/);
    assert.match(calls[0].messages[1].content, /history/);
  } finally {
    global.fetch = originalFetch;
  }
});

test("a spoken reply is plain text: paragraphs survive, markdown markers do not", async () => {
  global.fetch = evrocTurn({
    extract: '{"updates":{}}',
    speech: "# 三个方向\n\n1. **生存**：管理氧气。\n2. __冒险__：发现文明。\n",
  });
  try {
    const body = await bodyJson(
      await handleDesignLlm(post({ kind: "turn", message: "太空游戏？", language: "zh-CN" }), envWith({})),
    );
    assert.equal(body.reply, "三个方向\n\n1. 生存：管理氧气。\n2. 冒险：发现文明。");
  } finally {
    global.fetch = originalFetch;
  }
});

test("a turn caps the reply so a wall of text cannot win, without touching the fields", async () => {
  global.fetch = evrocTurn({ extract: '{"updates":{"meta.name":"X"}}', speech: "x".repeat(2000) });
  try {
    const body = await bodyJson(
      await handleDesignLlm(post({ kind: "turn", message: "call it X", language: "en" }), envWith({})),
    );
    assert.equal(body.reply.length, 1200);
    assert.equal(body.updates["meta.name"], "X", "a long reply never costs the structured output");
  } finally {
    global.fetch = originalFetch;
  }
});

test("an unparseable extraction no longer silences the turn: the voice still answers", async () => {
  // The old single JSON turn answered 503 here, so one rambling sentence threw away the whole turn
  // and the page fell back to the stub. The split makes the extraction's failure local (D35).
  global.fetch = evrocTurn({ extract: "I think Klotski is lovely!", speech: "Klotski is a sliding-block puzzle." });
  try {
    const response = await handleDesignLlm(
      post({ kind: "turn", message: "tell me about klotski", language: "en" }),
      envWith({}),
    );
    assert.equal(response.status, 200);
    const body = await bodyJson(response);
    assert.deepEqual(body.updates, {}, "nothing was recorded");
    assert.equal(body.reply, "Klotski is a sliding-block puzzle.", "the answer still reaches the user");
  } finally {
    global.fetch = originalFetch;
  }
});

test("a turn answers 503 only when both calls fail, so the client degrades as one", async () => {
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [] }) });
  try {
    const response = await handleDesignLlm(
      post({ kind: "turn", message: "做一个华容道", language: "zh-CN" }),
      envWith({}),
    );
    assert.equal(response.status, 503);
    assert.equal((await bodyJson(response)).error, "llm_unavailable");
  } finally {
    global.fetch = originalFetch;
  }
});

test("the numbers behind the win condition are normalised, never invented", async () => {
  global.fetch = evrocTurn({
    extract: JSON.stringify({
      updates: {
        "rules.goal": { kind: "collect", target: "10", perLevel: 3.7, levels: 5 },
        "rules.lose": "",
      },
    }),
    speech: "ok",
  });
  try {
    const body = await bodyJson(await handleDesignLlm(
      post({ kind: "turn", message: "5 关每关 3 个，收集 10 个就赢", language: "zh-CN" }),
      envWith({}),
    ));
    // Only whole positive numbers survive: a fractional count is not a number the user could have said.
    assert.deepEqual(body.updates["rules.goal"], { kind: "collect", target: 10, perLevel: 0, levels: 5 });
    assert.equal(body.sources["rules.goal"], "assistant");
  } finally {
    global.fetch = originalFetch;
  }
});

test("a goal with nothing in it is dropped rather than stored as noise", async () => {
  global.fetch = evrocTurn({
    extract: JSON.stringify({ updates: { "rules.goal": { kind: "", target: 0, perLevel: 0, levels: 0 } } }),
    speech: "ok",
  });
  try {
    const body = await bodyJson(await handleDesignLlm(
      post({ kind: "turn", message: "随便", language: "en" }),
      envWith({}),
    ));
    assert.equal("rules.goal" in body.updates, false);
  } finally {
    global.fetch = originalFetch;
  }
});

test("the design review reaches the voice as context, and stays out when there is nothing to say", async () => {
  const calls = [];
  global.fetch = evrocTurn({ extract: '{"updates":{}}', speech: "ok", onCall: (body) => calls.push(body) });
  const speechPrompt = () => calls
    .filter((call) => !call.messages[0].content.includes("Output ONLY JSON"))
    .map((call) => call.messages[0].content)[0];
  try {
    await handleDesignLlm(post({
      kind: "turn",
      message: "怎么样？",
      language: "en",
      review: [{ id: "goalUnreachable", severity: "block", target: 20, available: 15 }],
    }), envWith({}));
    const told = speechPrompt();
    assert.match(told, /Internal design review/);
    assert.match(told, /goalUnreachable/);
    assert.match(told, /target=20/);
    assert.match(told, /available=15/);
    assert.match(told, /blocking/);

    // Nothing found: no review line at all (the agent must not invent a concern).
    calls.length = 0;
    await handleDesignLlm(post({ kind: "turn", message: "怎么样？", language: "en", review: [] }), envWith({}));
    assert.equal(/Internal design review/.test(speechPrompt()), false);
  } finally {
    global.fetch = originalFetch;
  }
});

test("the two prompts split the jobs: the note-taker records, the voice guides", async () => {
  const calls = [];
  global.fetch = evrocTurn({ extract: '{"updates":{}}', speech: "ok", onCall: (body) => calls.push(body) });
  try {
    await handleDesignLlm(
      post({
        kind: "turn",
        message: "你知道什么游戏",
        language: "zh-CN",
        remaining: [{ key: "name", label: "名称", writes: ["meta.name"], status: "empty", reason: "no name yet" }],
      }),
      envWith({}),
    );
    assert.equal(calls.length, 2);
    const [extraction, speech] = calls.map((call) => call.messages[0].content);
    // The catalogue is the same table the deterministic provider uses — in both calls, so the
    // note-taker can map a game to its mechanicKind and the voice can recommend only real ones.
    for (const system of [extraction, speech]) {
      assert.match(system, /ONLY this catalogue of games/);
      assert.match(system, /Sliding Blocks/);
      assert.match(system, /华容道/);
      assert.match(system, /falling-blocks/);
    }
    // Extraction: record only, JSON only, no voice — plus the one-pass rule that fills several
    // fields at once when a message answers several.
    assert.match(extraction, /note-taker/);
    assert.match(extraction, /fill every checklist field/);
    assert.match(extraction, /Output ONLY JSON/);
    assert.doesNotMatch(extraction, /at most ONE follow-up/);
    assert.match(extraction, /name \(名称; writes: meta\.name\): empty — no name yet/);
    // Speech: the designer's voice, plain text, one question, 2–3 concrete directions.
    assert.match(speech, /design partner/);
    assert.match(speech, /at most ONE follow-up/);
    assert.match(speech, /2–3 concrete directions/);
    assert.match(speech, /Never ask for a field that is already green/);
    assert.match(speech, /Output plain text only/);
    assert.match(speech, /Never claim the design is complete/);
    assert.match(speech, /Never claim you changed the generated engine's code/);
    assert.match(speech, /name \(名称; writes: meta\.name\): empty — no name yet/);
  } finally {
    global.fetch = originalFetch;
  }
});

test("a reasoning model that spends its budget is retried once with more room", async () => {
  const calls = [];
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    if (calls.length === 1) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ finish_reason: "length", message: { content: null, reasoning: "..." } }] }),
      };
    }
    if (body.messages[0].content.includes("Output ONLY JSON")) return evrocReply('{"updates":{}}');
    return evrocReply("ok");
  };
  try {
    const response = await handleDesignLlm(
      post({ kind: "turn", message: "做一个华容道", language: "zh-CN" }),
      envWith({}),
    );
    assert.equal(response.status, 200);
    // The extraction retries once with double the room, then the voice runs with its own budget.
    assert.equal(calls.length, 3, "one retry, never a loop");
    assert.equal(calls[0].max_tokens, 400);
    assert.equal(calls[1].max_tokens, 800);
    assert.equal(calls[2].max_tokens, 700);
    assert.deepEqual(calls[0].chat_template_kwargs, { enable_thinking: false });
  } finally {
    global.fetch = originalFetch;
  }
});

test("thinking can be re-enabled for a provider that needs it", async () => {
  const calls = [];
  global.fetch = evrocTurn({ extract: '{"updates":{}}', speech: "ok", onCall: (body) => calls.push(body) });
  try {
    await handleDesignLlm(
      post({ kind: "turn", message: "做一个华容道", language: "zh-CN" }),
      { ...envWith({}), EVROC_LLM_THINKING: "on" },
    );
    assert.equal(calls.length, 2);
    for (const call of calls) assert.equal("chat_template_kwargs" in call, false);
  } finally {
    global.fetch = originalFetch;
  }
});

test("code generation thinks by default, reports its reasoning and falls back to thinking off (D58)", async () => {
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body));
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ finish_reason: "stop", message: { content: "code-1", reasoning_content: "I planned the grid first." } }],
      }),
    };
  };
  try {
    const first = await complete(envWith({}), { system: "s", user: "u" });
    assert.equal(first.text, "code-1");
    assert.equal(first.reasoning, "I planned the grid first.", "the reasoning trace is returned");
    assert.equal("chat_template_kwargs" in calls[0], false, "codegen thinking is on by default");
    assert.equal(calls[0].max_tokens, 16000, "the default codegen budget leaves room for thinking");

    // EVROC_CODEGEN_THINKING=off turns it back off for the code model.
    await complete({ ...envWith({}), EVROC_CODEGEN_THINKING: "off" }, { system: "s", user: "u" });
    assert.deepEqual(calls[1].chat_template_kwargs, { enable_thinking: false });

    // The restatement call passes thinking:false even with codegen thinking on.
    await complete(envWith({}), { system: "s", user: "u", thinking: false });
    assert.deepEqual(calls[2].chat_template_kwargs, { enable_thinking: false });

    // A thinking model that never answers is given one last call with thinking off.
    calls.length = 0;
    global.fetch = async (url, init) => {
      calls.push(JSON.parse(init.body));
      if (calls.length < 3) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ finish_reason: "length", message: { content: null, reasoning: "still thinking…" } }] }),
        };
      }
      return evrocReply("code after a quiet retry");
    };
    const recovered = await complete(envWith({}), { system: "s", user: "u" });
    assert.equal(recovered.text, "code after a quiet retry");
    assert.equal(calls.length, 3);
    assert.equal("chat_template_kwargs" in calls[0], false);
    assert.equal("chat_template_kwargs" in calls[1], false);
    assert.deepEqual(calls[2].chat_template_kwargs, { enable_thinking: false }, "the last try stops thinking");
  } finally {
    global.fetch = originalFetch;
  }
});


test("a truncated codegen answer retries with double the budget and reports usage (D61)", async () => {
  const calls = [];
  global.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    if (calls.length === 1) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ finish_reason: "length", message: { content: "function createState() {", reasoning_content: "thinking…" } }],
          usage: { prompt_tokens: 1000, completion_tokens: 16000, total_tokens: 17000, completion_tokens_details: { reasoning_tokens: 9000 } },
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ finish_reason: "stop", message: { content: "function createState() { return {}; }", reasoning_content: "done" } }],
        usage: { prompt_tokens: 1000, completion_tokens: 9000, total_tokens: 10000, completion_tokens_details: { reasoning_tokens: 4000 } },
      }),
    };
  };
  try {
    const result = await complete(envWith({}), { system: "s", user: "u" });
    assert.equal(calls.length, 2, "a content-bearing cut-off answer is retried once");
    assert.equal(calls[0].max_tokens, 16000);
    assert.equal(calls[1].max_tokens, 32000);
    assert.equal(result.text, "function createState() { return {}; }");
    assert.equal(result.finishReason, "stop");
    assert.equal(result.truncated, false);
    assert.equal(result.maxTokens, 32000);
    assert.deepEqual(result.usage, { promptTokens: 1000, completionTokens: 9000, reasoningTokens: 4000, totalTokens: 10000 });
    assert.equal(result.reasoning, "done");

    // A second truncation is capped and flagged rather than looped.
    calls.length = 0;
    global.fetch = async (url, init) => {
      calls.push(JSON.parse(init.body));
      return {
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ finish_reason: "length", message: { content: "partial" } }] }),
      };
    };
    const stillShort = await complete({ ...envWith({}), EVROC_CODEGEN_MAX_TOKENS_CAP: "20000" }, { system: "s", user: "u" });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].max_tokens, 20000, "the cap bounds the retry");
    assert.equal(stillShort.truncated, true);
    assert.equal(stillShort.finishReason, "length");
  } finally {
    global.fetch = originalFetch;
  }
});

test("non-thinking calls ask for low reasoning effort, because the gateway ignores enable_thinking:false (D61)", async () => {
  const calls = [];
  global.fetch = evrocTurn({ onCall: (body) => calls.push(body) });
  try {
    await handleDesignLlm(post({ kind: "turn", message: "做一个华容道", language: "zh-CN" }), envWith({}));
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.deepEqual(call.chat_template_kwargs, { enable_thinking: false });
      assert.equal(call.reasoning_effort, "low");
    }
  } finally {
    global.fetch = originalFetch;
  }
});

test("the gateway normalises a loose model answer to the spec's exact shapes", async () => {
  global.fetch = evrocTurn({
    extract: JSON.stringify({
      updates: {
        "meta.name": "华容道",
        "game.type": "sliding-blocks",
        "game.board": { rows: 5, cols: 4 },
        "game.input": "swipe or click to slide",
        "rules.mechanic": "sliding-blocks",
        "rules.scoring": { model: "points", rules: "faster is better" },
        "game.config.difficulty": ["easy", "impossible"],
        "presentation.intro": { screen: "default", sound: "loud" },
        "limits.matchSeconds": 900,
      },
    }),
    speech: "ok",
  });
  try {
    const body = await bodyJson(await handleDesignLlm(
      post({ kind: "turn", message: "做一个华容道", language: "zh-CN", detected: "zh-CN" }),
      envWith({}),
    ));

    // Loose values are normalised instead of becoming red/yellow fields.
    assert.equal(body.updates["game.type"], "single-player");
    assert.deepEqual(body.updates["game.board"], { layout: "grid", size: 20 });
    assert.equal(body.updates["game.input"], "click");
    assert.notEqual(body.updates["rules.mechanic"], "sliding-blocks", "an engine id is not prose");
    assert.equal(body.updates["rules.scoring"].model, "score", "an invalid scoring model is replaced");
    assert.deepEqual(body.updates["game.config.difficulty"], ["easy"]);
    assert.deepEqual(body.updates["presentation.intro"], { screen: "default", sound: "default" });
    assert.equal(body.updates["limits.matchSeconds"], 900);
    // The known game fills the fields the model left out (same preset as the stub).
    assert.equal(body.updates["rules.mechanicKind"], "sliding-blocks");
    assert.equal(body.updates["meta.name"], "华容道");
  } finally {
    global.fetch = originalFetch;
  }
});


test("a question about a game can never write a field, even if the model returns updates", async () => {
  global.fetch = evrocTurn({
    extract: JSON.stringify({ updates: { "meta.name": "华容道" } }),
    speech: "知道，要做一个吗？",
  });
  try {
    const asked = await bodyJson(await handleDesignLlm(
      post({ kind: "turn", message: "你知道华容道吗？", language: "zh-CN" }),
      envWith({}),
    ));
    assert.deepEqual(asked.updates, {}, "the model's updates are discarded on a question");
    assert.equal(asked.reply, "知道，要做一个吗？", "the answer is still shown");
    assert.deepEqual(asked.sources, {}, "a question carries no provenance either");

    // Naming a game without asking to build it is a question too (the stub's rule).
    const named = await bodyJson(await handleDesignLlm(
      post({ kind: "turn", message: "华容道", language: "zh-CN" }),
      envWith({}),
    ));
    assert.deepEqual(named.updates, {});

    // A general game question is a question too.
    const general = await bodyJson(await handleDesignLlm(
      post({ kind: "turn", message: "知道什么游戏", language: "zh-CN" }),
      envWith({}),
    ));
    assert.deepEqual(general.updates, {});

    // An explicit request passes the legal updates through (and fills the known game's preset).
    const made = await bodyJson(await handleDesignLlm(
      post({ kind: "turn", message: "做一个华容道", language: "zh-CN" }),
      envWith({}),
    ));
    assert.equal(made.updates["meta.name"], "华容道");
    assert.equal(made.updates["rules.mechanicKind"], "sliding-blocks");
  } finally {
    global.fetch = originalFetch;
  }
});
test("a commitment to the suggestion opens the gate; a question still does not", async () => {
  global.fetch = evrocTurn({
    extract: JSON.stringify({ updates: { "meta.name": "俄罗斯方块" } }),
    speech: "好，就按这个方向做。",
  });
  try {
    const agreed = await bodyJson(await handleDesignLlm(
      post({ kind: "turn", message: "那就按你说的做俄罗斯方块吧", language: "zh-CN", detected: "zh-CN" }),
      envWith({}),
    ));
    // "按你说的" is a decision, not a question: the model's update survives and the known game fills
    // the rest from the preset (the same rule the deterministic provider applies).
    assert.equal(agreed.updates["meta.name"], "俄罗斯方块");
    assert.equal(agreed.updates["rules.mechanicKind"], "falling-blocks");
    assert.equal(agreed.reply, "好，就按这个方向做。");

    const asked = await bodyJson(await handleDesignLlm(
      post({ kind: "turn", message: "俄罗斯方块怎么玩？", language: "zh-CN", detected: "zh-CN" }),
      envWith({}),
    ));
    assert.deepEqual(asked.updates, {}, "a question is still never a field value");
  } finally {
    global.fetch = originalFetch;
  }
});

test("a loose yes to a pending game fills its preset (pendingGame from the page)", async () => {
  const calls = [];
  global.fetch = evrocTurn({ extract: '{"updates":{}}', speech: "好的", onCall: (body) => calls.push(body) });
  try {
    const body = await bodyJson(await handleDesignLlm(
      post({ kind: "turn", message: "就做这个", language: "zh-CN", detected: "zh-CN", pendingGame: "sliding-blocks" }),
      envWith({}),
    ));
    assert.equal(body.updates["rules.mechanicKind"], "sliding-blocks");
    assert.deepEqual(body.updates["game.board"], { layout: "grid", size: 20 });
    assert.equal(body.updates["meta.name"], "华容道");
    // The voice is told the preset just filled the checklist, so it does not re-ask those fields.
    assert.equal(calls.length, 2);
    const speechUser = JSON.parse(calls[1].messages[1].content);
    assert.deepEqual(speechUser.changed.includes("rules.mechanicKind"), true);
    assert.equal(speechUser.pendingGame, "sliding-blocks");
  } finally {
    global.fetch = originalFetch;
  }
});

test("the word prompt asks for an intent instead of echoing internal English", async () => {
  let called = null;
  global.fetch = async (url, init) => {
    called = JSON.parse(init.body);
    return evrocReply("都齐了，要确认吗？");
  };
  try {
    const response = await handleDesignLlm(
      post({ kind: "word", response: { type: "confirm-offer", text: "everything checks out — shall I confirm?" }, language: "zh-CN" }),
      envWith({}),
    );
    assert.equal(response.status, 200);
    const body = await bodyJson(response);
    assert.equal(body.text, "都齐了，要确认吗？");
    assert.doesNotMatch(called.messages[1].content, /everything checks out/i);
    assert.match(called.messages[1].content, /confirm/i);
    assert.match(called.messages[1].content, /short sentence/i);
  } finally {
    global.fetch = originalFetch;
  }
});

test("a bug report is answered without calling the model, and never claims a code fix", async () => {
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    return evrocReply("{}");
  };
  try {
    const body = await bodyJson(await handleDesignLlm(
      post({ kind: "turn", message: "移动是有问题的，你修改一下", language: "zh-CN", detected: "zh-CN" }),
      envWith({}),
    ));
    assert.equal(calls, 0, "the model is not asked to fix engine code");
    assert.deepEqual(body.updates, {});
    assert.equal(body.replyOnly, true);
    assert.match(body.reply, /操作、规则还是目标/);
  } finally {
    global.fetch = originalFetch;
  }
});

test("a turn keeps assumptions and remarks in their own channels, and the prompt carries the brief rules (D55)", async () => {
  const calls = [];
  global.fetch = evrocTurn({
    extract: JSON.stringify({
      updates: { "meta.summary": "聚会小游戏" },
      assumptions: [{ text: "2–4 players at a party", about: "audience", confidence: 0.7, basis: "用户说聚会" }],
      remarks: [{ text: "prefers calm colours" }],
    }),
    speech: "我猜是聚会时几个人一起玩的小游戏，对吗？",
    onCall: (body) => calls.push(body),
  });
  try {
    const response = await handleDesignLlm(
      post({ kind: "turn", message: "做个聚会小游戏", language: "en", detected: "zh-CN", spec: schema.emptyDesign() }),
      envWith({}),
    );
    assert.equal(response.status, 200);
    const body = await bodyJson(response);
    assert.equal(body.updates["meta.summary"], "聚会小游戏");
    assert.equal("brief.assumptions" in body.updates, false, "an assumption never becomes an update");
    assert.equal(body.assumptions.length, 1);
    assert.equal(body.assumptions[0].text, "2–4 players at a party");
    assert.equal(body.assumptions[0].about, "audience");
    assert.equal(body.assumptions[0].confirmed, false, "the model never confirms its own assumption");
    assert.equal(body.remarks[0].source, "assistant");
    assert.equal(body.remarks[0].resolved, false);

    // The extract prompt now carries the game's conventions (what a Sudoku / Klotski really is) and
    // the rules that keep an assumption out of the field values.
    const extractSystem = calls[0].messages[0].content;
    assert.match(extractSystem, /3×3 boxes are separated by a thicker border/);
    assert.match(extractSystem, /4×5 board with 10 pieces/);
    assert.match(extractSystem, /record it in "assumptions"/);
    assert.match(extractSystem, /brief\.base/);
    assert.match(extractSystem, /brief\.audience/);
    // The voice is told what the note-taker assumed, so it says so in its own words.
    assert.match(calls[1].messages[0].content, /recorded 1 assumption/);
    assert.match(calls[1].messages[0].content, /2–4 players at a party/);
  } finally {
    global.fetch = originalFetch;
  }
});

test("a size refinement updates brief.base as a sparse override merged with the current one (D55)", async () => {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "grid-deduction";
  spec.brief.base = { cell: { px: 30 } };
  global.fetch = evrocTurn({
    extract: JSON.stringify({ updates: { "brief.base": { cell: { px: 24 }, surface: { maxWidthPx: 320 } } } }),
    speech: "好，格子再小一点。",
  });
  try {
    const body = await bodyJson(await handleDesignLlm(
      post({ kind: "turn", message: "格子小一点", language: "zh-CN", detected: "zh-CN", spec }),
      envWith({}),
    ));
    assert.deepEqual(body.updates["brief.base"], { surface: { maxWidthPx: 320 }, cell: { px: 24 } });
    assert.equal(body.sources["brief.base"], "assistant");
    // A malformed/out-of-range base is clamped, never stored raw.
    assert.equal("surface" in body.updates["brief.base"], true);
  } finally {
    global.fetch = originalFetch;
  }
});

test("an unsafe assumption is dropped, and build questions reach the voice (D55)", async () => {
  const calls = [];
  global.fetch = evrocTurn({
    extract: JSON.stringify({
      updates: {},
      assumptions: [{ text: "kill the enemy", confidence: 0.9 }, { text: "Played on a phone", about: "audience", confidence: 0.5 }],
    }),
    speech: "有个细节想确认一下。",
    onCall: (body) => calls.push(body),
  });
  try {
    const body = await bodyJson(await handleDesignLlm(
      post({
        kind: "turn",
        message: "继续",
        language: "en",
        pendingQuestions: ["How big should the cells be?"],
        spec: schema.emptyDesign(),
      }),
      envWith({}),
    ));
    assert.equal(body.assumptions.length, 1);
    assert.equal(body.assumptions[0].text, "Played on a phone");
    assert.match(calls[1].messages[0].content, /How big should the cells be\?/);
  } finally {
    global.fetch = originalFetch;
  }
});

// ── Azure OpenAI as a second gateway (measured 2026-12-31) ─────────────────────────────────────
// The evroc vars stay set: an env with the Azure pair *wins*, and removing the pair returns the
// evroc path unchanged — which is why every test above (an evroc env only) still passes.

/** A Worker env that also has an Azure deployment configured. */
function azureEnvWith({ key = "azure-key", deployment = "gpt-4o" } = {}) {
  return {
    ...envWith({ key: "evroc-key" }),
    AZURE_OPENAI_ENDPOINT: "https://fyelan-openai.openai.azure.com",
    AZURE_OPENAI_API_KEY: key,
    AZURE_OPENAI_DEPLOYMENT: deployment,
  };
}

test("with Azure configured the call goes to the deployment URL with api-key, not Bearer", async () => {
  let called = null;
  global.fetch = async (url, init) => {
    called = { url, body: JSON.parse(init.body), headers: init.headers };
    return evrocReply("hi");
  };
  try {
    const result = await complete(azureEnvWith(), { system: "s", user: "u" });
    assert.equal(result.text, "hi");
    assert.equal(result.model, "gpt-4o", "the build trace names what actually answered");
  } finally {
    global.fetch = originalFetch;
  }

  assert.match(called.url, /^https:\/\/fyelan-openai\.openai\.azure\.com\/openai\/deployments\/gpt-4o\/chat\/completions\?api-version=/);
  assert.equal(called.headers["api-key"], "azure-key");
  assert.equal(called.headers.authorization, undefined, "Azure reads api-key, not Bearer");
  assert.equal(called.body.model, "gpt-4o", "the model field is the deployment name on Azure");
});

test("the Azure body carries no vLLM fields — Azure answers 400 to them (measured)", async () => {
  let called = null;
  global.fetch = async (url, init) => {
    called = { url, body: JSON.parse(init.body), headers: init.headers };
    return evrocReply("hi");
  };
  try {
    await complete(azureEnvWith(), { system: "s", user: "u" });
  } finally {
    global.fetch = originalFetch;
  }

  // "Unrecognized request arguments supplied: chat_template_kwargs, reasoning_effort" — a 400.
  assert.equal(called.body.chat_template_kwargs, undefined);
  assert.equal(called.body.reasoning_effort, undefined);
  assert.deepEqual(Object.keys(called.body).sort(), ["max_tokens", "messages", "model", "temperature"]);
});

test("removing the Azure pair falls back to the evroc request shape", async () => {
  let called = null;
  global.fetch = async (url, init) => {
    called = { url, body: JSON.parse(init.body), headers: init.headers };
    return evrocReply("ok");
  };
  try {
    await complete(envWith({}), { system: "s", user: "u" });
  } finally {
    global.fetch = originalFetch;
  }

  assert.match(called.url, /^https:\/\/models\.think\.evroc\.com\/v1\/chat\/completions$/);
  assert.equal(called.headers.authorization, "Bearer test-key");
  // codegen defaults to thinking on, so the vLLM switch rides along only when it was asked for —
  // the chat path (handleDesignLlm) is the one above that asserts it (D61 test).
  assert.equal(called.headers["api-key"], undefined);
});

test("the availability probe counts an Azure key, and never the key itself", async () => {
  const response = await handleDesignLlm(get(), azureEnvWith());
  assert.equal(response.status, 200);
  const body = await bodyJson(response);
  assert.deepEqual(body, { available: true, reason: "ok" });
  assert.equal(JSON.stringify(body).includes("azure-key"), false);
});

test("no key at all — neither provider — is still 503, not a crash", async () => {
  const response = await handleDesignLlm(
    post({ kind: "word", response: { type: "greet" } }),
    { ...envWith({ key: "" }), getSession: async () => ({ user: { id: "u-1" } }) },
  );
  assert.equal(response.status, 503);
});


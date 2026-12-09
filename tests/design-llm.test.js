const test = require("node:test");
const assert = require("node:assert/strict");
const { handleDesignLlm } = require("../src/design-llm.js");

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

test("a turn returns updates and a reply, parsing a fenced answer and rejecting illegal paths", async () => {
  let called = null;
  global.fetch = async (url, init) => {
    called = JSON.parse(init.body);
    return evrocReply(
      '```json\n{"updates":{"meta.name":"华容道","rules.win":"到达出口","rules":"oops","feasibility":{"runnableInBrowser1":false}},"reply":"知道，这是华容道。"}\n```',
    );
  };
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
    assert.equal(body.reply, "知道，这是华容道。");
    assert.equal(called.temperature, 0.4);
    // Reasoning is disabled by default: the model otherwise spends the token budget thinking and
    // returns content: null (the bug that made the live path degrade to the stub).
    assert.deepEqual(called.chat_template_kwargs, { enable_thinking: false });
    // The prompt carries the user's language, the leaf writes and the game question instruction.
    assert.match(called.messages[0].content, /Simplified Chinese/);
    assert.match(called.messages[0].content, /rules\.win/);
    assert.match(called.messages[0].content, /华容道/);
    assert.match(called.messages[0].content, /Value rules/);
    assert.match(called.messages[0].content, /game\.type: always "single-player"/);
    // The user content is the structured context, including the message and the history.
    assert.match(called.messages[1].content, /华容道/);
    assert.match(called.messages[1].content, /history/);
  } finally {
    global.fetch = originalFetch;
  }
});

test("a turn caps the reply so a wall of text cannot win", async () => {
  global.fetch = async () => evrocReply(JSON.stringify({ updates: {}, reply: "x".repeat(1000) }));
  try {
    const body = await bodyJson(
      await handleDesignLlm(post({ kind: "turn", message: "hi", language: "en" }), envWith({})),
    );
    assert.equal(body.reply.length, 400);
  } finally {
    global.fetch = originalFetch;
  }
});

test("a turn whose answer is not JSON answers 503, so the client degrades to the stub", async () => {
  global.fetch = async () => evrocReply("I think Klotski is lovely!");
  try {
    const response = await handleDesignLlm(
      post({ kind: "turn", message: "klotski?", language: "en" }),
      envWith({}),
    );
    assert.equal(response.status, 503);
    assert.equal((await bodyJson(response)).error, "llm_unavailable");
  } finally {
    global.fetch = originalFetch;
  }
});

test("the turn prompt carries the curated catalogue and a one-question guidance policy", async () => {
  let called = null;
  global.fetch = async (url, init) => {
    called = JSON.parse(init.body);
    return evrocReply(JSON.stringify({ updates: {}, reply: "ok" }));
  };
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
    const system = called.messages[0].content;
    // The catalogue comes from the same table the deterministic provider uses (no drift, no invented games).
    assert.match(system, /ONLY this catalogue of games/);
    assert.match(system, /Sliding Blocks/);
    assert.match(system, /华容道/);
    assert.match(system, /falling-blocks/);
    // The guidance policy: answer first, one question, 2–3 concrete directions, then fill and move on.
    assert.match(system, /at most ONE follow-up/);
    assert.match(system, /2–3 directions/);
    assert.match(system, /fill every checklist field/);
    assert.match(system, /Never ask for a field that is already green/);
    // The remaining fields are readable lines, not raw JSON.
    assert.match(system, /name \(名称; writes: meta\.name\): empty — no name yet/);
    assert.match(system, /Never claim the design is complete/);
    assert.match(system, /Never claim you changed the generated engine's code/);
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
    return evrocReply(JSON.stringify({ updates: {}, reply: "ok" }));
  };
  try {
    const response = await handleDesignLlm(
      post({ kind: "turn", message: "做一个华容道", language: "zh-CN" }),
      envWith({}),
    );
    assert.equal(response.status, 200);
    assert.equal(calls.length, 2, "one retry, never a loop");
    assert.equal(calls[0].max_tokens, 700);
    assert.equal(calls[1].max_tokens, 1400);
    assert.deepEqual(calls[0].chat_template_kwargs, { enable_thinking: false });
  } finally {
    global.fetch = originalFetch;
  }
});

test("thinking can be re-enabled for a provider that needs it", async () => {
  let called = null;
  global.fetch = async (url, init) => {
    called = JSON.parse(init.body);
    return evrocReply(JSON.stringify({ updates: {}, reply: "ok" }));
  };
  try {
    await handleDesignLlm(
      post({ kind: "turn", message: "做一个华容道", language: "zh-CN" }),
      { ...envWith({}), EVROC_LLM_THINKING: "on" },
    );
    assert.equal("chat_template_kwargs" in called, false);
  } finally {
    global.fetch = originalFetch;
  }
});


test("the gateway normalises a loose model answer to the spec's exact shapes", async () => {
  global.fetch = async () => evrocReply(JSON.stringify({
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
    reply: "ok",
  }));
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
  global.fetch = async () => evrocReply(JSON.stringify({
    updates: { "meta.name": "华容道" },
    reply: "知道，要做一个吗？",
  }));
  try {
    const asked = await bodyJson(await handleDesignLlm(
      post({ kind: "turn", message: "你知道华容道吗？", language: "zh-CN" }),
      envWith({}),
    ));
    assert.deepEqual(asked.updates, {}, "the model's updates are discarded on a question");
    assert.equal(asked.reply, "知道，要做一个吗？", "the answer is still shown");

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
test("a loose yes to a pending game fills its preset (pendingGame from the page)", async () => {
  global.fetch = async () => evrocReply(JSON.stringify({ updates: {}, reply: "好的" }));
  try {
    const body = await bodyJson(await handleDesignLlm(
      post({ kind: "turn", message: "就做这个", language: "zh-CN", detected: "zh-CN", pendingGame: "sliding-blocks" }),
      envWith({}),
    ));
    assert.equal(body.updates["rules.mechanicKind"], "sliding-blocks");
    assert.deepEqual(body.updates["game.board"], { layout: "grid", size: 20 });
    assert.equal(body.updates["meta.name"], "华容道");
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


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
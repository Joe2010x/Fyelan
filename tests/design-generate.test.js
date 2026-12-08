const test = require("node:test");
const assert = require("node:assert/strict");
const { handleDesignGenerate } = require("../src/design-generate.js");
const schema = require("../promptplay/schema.js");

/**
 * Contract tests for `/api/design/generate` (D25). These run in node: the ESM handler is required
 * (node reparses it), the auth is stubbed via a Better Auth session cookie, and generation is the
 * deterministic baseline (promptplay/generate.js) — no model, no network. The endpoint is the seam
 * a future live provider would run behind; on failure it degrades to 503 (the client falls back to
 * the local generator, D23), and a not-complete design is refused (422), the confirm gate (D25).
 */

/** A Worker env; auth is injected via `getSession` (production uses the real Better Auth). */
function envWith({ authed = true } = {}) {
  const env = { getSession: async () => (authed ? { user: { id: "u-1" } } : null) };
  return env;
}

function post(body) {
  return new Request("https://fyelan.test/api/design/generate", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function bodyJson(response) {
  return JSON.parse(await response.text());
}

/** A confirmed, all-green spec (every field green — promptplay/schema.js). */
function confirmedBody() {
  return { spec: schema.sampleDesign() };
}

test("generation without a session answers 401 (login-gated, D14)", async () => {
  const response = await handleDesignGenerate(post(confirmedBody()), envWith({ authed: false }));
  assert.equal(response.status, 401);
});

test("generation is refused when the design is not complete (the confirm gate, D25) — 422", async () => {
  // A draft spec is structurally valid but not all-green → the endpoint refuses, the client is not
  // even offered a 503 degrade (the design simply cannot be generated yet).
  const response = await handleDesignGenerate(post({ spec: schema.emptyDesign() }), envWith());
  assert.equal(response.status, 422);
  const body = await bodyJson(response);
  assert.equal(body.error, "not_confirmed");
});

test("a confirmed design returns the game package's data — 200", async () => {
  // A game package's *engine is code* (functions), which cannot cross a JSON boundary: the endpoint
  // returns the package's data (manifest + ui), not the engine. The client rebuilds the engine
  // locally (the deterministic generator is in the page) or runs it in a container later (②/6b).
  const response = await handleDesignGenerate(post(confirmedBody()), envWith());
  assert.equal(response.status, 200);
  const body = await bodyJson(response);
  assert.equal(body.ok, true);
  assert.equal(body.kind, "baseline"); // honestly labeled; never a claim of a finished game
  assert.equal(body.manifest.host, "browser");
  assert.equal(body.manifest.runtime, "browser-1");
  assert.equal(body.manifest.mode, "solo");
  assert.equal(body.manifest.name, "Sudoku");
  assert.equal(body.manifest.id, "sudoku-20261207-0001");
  // The presentation data travels too; the engine (code) does not.
  assert.ok(body.ui, "ui is returned");
  assert.equal(typeof body.engine, "undefined", "the engine is code and is not transmitted");
  // No validator-internal state leaks onto the wire.
  assert.equal(body.status, undefined);
  assert.equal(body.isComplete, undefined);
});

test("a malformed request body answers 400, not a 503 degrade", async () => {
  // No body → JSON.parse fails → 400 (a client error, not a generation failure).
  const response = await handleDesignGenerate(
    new Request("https://fyelan.test/api/design/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
    }),
    envWith(),
  );
  assert.equal(response.status, 400);
  assert.equal((await bodyJson(response)).error, "bad_json");
});

test("a missing or wrong-typed spec answers 400", async () => {
  const noSpec = await handleDesignGenerate(post({}), envWith());
  assert.equal(noSpec.status, 400);
  assert.equal((await bodyJson(noSpec)).error, "bad_spec");

  const notObject = await handleDesignGenerate(post({ spec: "not-a-spec" }), envWith());
  assert.equal(notObject.status, 400);
});

test("a structurally invalid spec answers 400 (the design's shape gate, not a 503)", async () => {
  const broken = schema.sampleDesign();
  broken.meta.name = 42; // wrong type → validateShape fails
  const response = await handleDesignGenerate(post({ spec: broken }), envWith());
  assert.equal(response.status, 400);
  assert.equal((await bodyJson(response)).error, "invalid_spec");
});

test("generation is idempotent: two calls of one spec agree", async () => {
  const a = await bodyJson(await handleDesignGenerate(post(confirmedBody()), envWith()));
  const b = await bodyJson(await handleDesignGenerate(post(confirmedBody()), envWith()));
  assert.deepEqual(a.manifest, b.manifest);
  assert.deepEqual(a.ui, b.ui);
});

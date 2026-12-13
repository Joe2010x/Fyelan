const test = require("node:test");
const assert = require("node:assert/strict");

const { handleSession } = require("../src/session.js");

/**
 * M1-5's site side: `GET /api/session` is what the game runtime calls. It returns only an id and a
 * name — never the email — and a guest gets a 401 the runtime turns into "play as a guest".
 */

function envWith(overrides = {}) {
  return {
    DB: {},
    BETTER_AUTH_SECRET: "x".repeat(40),
    BETTER_AUTH_URL: "http://localhost:8787",
    getSession: async () => ({ user: { id: "u-1", name: "Joe", email: "joe@example.com" } }),
    ...overrides,
  };
}

function call(env) {
  return handleSession(
    new Request("https://fyelan.test/api/session", { headers: { cookie: "better-auth.session_token=abc" } }),
    env,
  );
}

async function bodyJson(response) {
  return JSON.parse(await response.text());
}

test("a guest gets 401 and a signed-in caller gets only id and name", async () => {
  const guest = await call(envWith({ getSession: async () => null }));
  assert.equal(guest.status, 401);
  assert.equal((await bodyJson(guest)).error, "unauthenticated");

  const response = await call(envWith());
  assert.equal(response.status, 200);
  assert.deepEqual(await bodyJson(response), { user: { id: "u-1", name: "Joe" } });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("a session without an id is unauthenticated", async () => {
  const response = await call(envWith({ getSession: async () => ({ user: { name: "no id" } }) }));
  assert.equal(response.status, 401);
});

test("missing auth bindings answer 503", async () => {
  assert.equal((await call(envWith({ DB: null }))).status, 503);
  assert.equal((await call(envWith({ BETTER_AUTH_SECRET: "" }))).status, 503);
  assert.equal((await call(envWith({ BETTER_AUTH_URL: "" }))).status, 503);
});

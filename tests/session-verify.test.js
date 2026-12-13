const test = require("node:test");
const assert = require("node:assert/strict");

const { createSessionVerifier } = require("../game/session.js");

/**
 * M1-5: the runtime asks the site who a socket is. These assertions are the security-relevant ones —
 * only the caller's cookie is forwarded, and every failure is a guest, never a crash.
 */

test("without a verify URL every socket is a guest, and no call is made", async () => {
  const verifier = createSessionVerifier({ verifyUrl: "" });
  assert.equal(verifier.configured, false);
  assert.equal(await verifier.verify({ cookie: "a=b" }), null);
});

test("no cookie and no authorization means no call at all", async () => {
  let calls = 0;
  const verifier = createSessionVerifier({
    verifyUrl: "https://site.test/api/session",
    fetchImpl: async () => {
      calls += 1;
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });
  assert.equal(await verifier.verify({}), null);
  assert.equal(calls, 0);
});

test("a verified session becomes { id, name } and only the caller's headers are forwarded", async () => {
  const seen = [];
  const verifier = createSessionVerifier({
    verifyUrl: "https://site.test/api/session",
    fetchImpl: async (url, options) => {
      seen.push({ url, headers: options.headers });
      return {
        ok: true,
        status: 200,
        json: async () => ({ user: { id: "u-1", name: "Joe", email: "joe@example.com" } }),
      };
    },
  });

  const user = await verifier.verify({
    cookie: "better-auth.session_token=abc",
    authorization: "Bearer x",
    "x-secret": "nope",
  });
  assert.deepEqual(user, { id: "u-1", name: "Joe" });
  assert.equal(seen[0].url, "https://site.test/api/session");
  assert.deepEqual(seen[0].headers, {
    accept: "application/json",
    cookie: "better-auth.session_token=abc",
    authorization: "Bearer x",
  });
});

test("a 401, a bad body or a network failure is a guest, never an error", async () => {
  const unauthorized = createSessionVerifier({
    verifyUrl: "https://site.test/api/session",
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
  });
  assert.equal(await unauthorized.verify({ cookie: "x" }), null);

  const badBody = createSessionVerifier({
    verifyUrl: "https://site.test/api/session",
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ user: {} }) }),
  });
  assert.equal(await badBody.verify({ cookie: "x" }), null);

  const broken = createSessionVerifier({
    verifyUrl: "https://site.test/api/session",
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });
  assert.equal(await broken.verify({ cookie: "x" }), null);

  const noJson = createSessionVerifier({
    verifyUrl: "https://site.test/api/session",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error("not json");
      },
    }),
  });
  assert.equal(await noJson.verify({ cookie: "x" }), null);
});
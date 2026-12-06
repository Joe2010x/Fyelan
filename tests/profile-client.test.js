const test = require("node:test");
const assert = require("node:assert/strict");

const profile = require("../scripts/profile-client.js");

test("only known game ids and results pass validation", () => {
  assert.ok(profile.isValidResult({ gameId: "dino", result: "loss" }));
  assert.ok(profile.isValidResult({ gameId: "gomoku", result: "win", score: 0 }));
  assert.equal(profile.isValidResult({ gameId: "chess", result: "win" }), false);
  assert.equal(profile.isValidResult({ gameId: "dino", result: "forfeit" }), false);
  assert.equal(profile.isValidResult({ gameId: "dino", result: "win", score: -1 }), false);
  assert.equal(profile.isValidResult(null), false);
});

test("the payload clamps score and detail and always carries a client id", () => {
  const payload = profile.buildPayload(
    { gameId: "dino", result: "loss", score: 42.9, detail: "x".repeat(500) },
    "cid",
  );
  assert.equal(payload.score, 42);
  assert.equal(payload.detail.length, 120);
  assert.equal(payload.clientId, "cid");

  const generated = profile.buildPayload({ gameId: "gomoku", result: "win" });
  assert.equal(generated.score, null);
  assert.equal(generated.detail, null);
  assert.ok(generated.clientId && generated.clientId.length > 0);
});

test("urls point at the same-origin profile API and tolerate trailing slashes", () => {
  assert.equal(profile.resultsUrl("https://fyelan.com/"), "https://fyelan.com/api/profile/results");
  assert.equal(profile.summaryUrl("https://fyelan.com"), "https://fyelan.com/api/profile/summary");
});

test("submit posts a valid result and reports ok", async () => {
  let seen;
  const fetchImpl = (url, options) => {
    seen = { url, options };
    return Promise.resolve({ ok: true });
  };
  const ok = await profile.submit(
    { gameId: "mastermind", result: "win", detail: "solved" },
    { origin: "https://fyelan.com", fetchImpl, clientId: "abc" },
  );
  assert.equal(ok, true);
  assert.equal(seen.url, "https://fyelan.com/api/profile/results");
  assert.equal(seen.options.method, "POST");
  assert.equal(seen.options.credentials, "same-origin");
  assert.equal(JSON.parse(seen.options.body).clientId, "abc");
});

test("submit is silent on an invalid result, a throw, or a non-ok response", async () => {
  let called = false;
  const spy = () => {
    called = true;
    return Promise.resolve({ ok: true });
  };
  assert.equal(await profile.submit({ gameId: "nope", result: "win" }, { fetchImpl: spy }), false);
  assert.equal(called, false, "an invalid result must not reach the network");

  const failing = () => Promise.reject(new Error("offline"));
  assert.equal(await profile.submit({ gameId: "dino", result: "loss" }, { fetchImpl: failing }), false);

  const notOk = () => Promise.resolve({ ok: false });
  assert.equal(await profile.submit({ gameId: "dino", result: "loss" }, { fetchImpl: notOk }), false);
});

const test = require("node:test");
const assert = require("node:assert/strict");

const guards = require("../game/guards.js");

/**
 * M1-4's two guards, tested as pure functions: the sliding creation window and the address the
 * window is keyed on. The clock is an argument, so these assertions are instant and exact.
 */

test("the window allows the limit, refuses the next, and reopens on the boundary", () => {
  const limiter = guards.createWindowLimiter({ limit: 3, windowMs: 1000 });

  assert.equal(limiter.check("a", 1000).ok, true);
  assert.equal(limiter.check("a", 1100).ok, true);
  assert.equal(limiter.check("a", 1200).ok, true);

  const refused = limiter.check("a", 1300);
  assert.equal(refused.ok, false);
  assert.equal(refused.retryAfterMs, 700, "the oldest stamp expires at 2000");

  assert.equal(limiter.check("b", 1300).ok, true, "another address has its own window");
  assert.equal(limiter.check("a", 2000).ok, true, "an event exactly a window old no longer counts");
});

test("the limiter keeps a bounded number of keys", () => {
  const limiter = guards.createWindowLimiter({ limit: 1, windowMs: 10_000, maxKeys: 2 });
  assert.equal(limiter.check("a", 1).ok, true);
  assert.equal(limiter.check("b", 2).ok, true);
  assert.equal(limiter.check("c", 3).ok, true);
  assert.equal(limiter.size(), 2, "the least recently touched bucket is dropped");

  assert.equal(limiter.check("a", 4).ok, true, "a dropped key starts a fresh window");
});

test("X-Forwarded-For is ignored unless the proxy is trusted", () => {
  const request = {
    headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1" },
    socket: { remoteAddress: "127.0.0.1" },
  };
  assert.equal(guards.clientAddress(request), "127.0.0.1");
  assert.equal(guards.clientAddress(request, { trustProxy: true }), "203.0.113.7");
  assert.equal(guards.clientAddress({ headers: {}, socket: {} }), "unknown");
  assert.equal(
    guards.clientAddress({ headers: { "x-forwarded-for": "" }, socket: { remoteAddress: "::1" } }, { trustProxy: true }),
    "::1",
    "an empty header falls back to the socket address",
  );
});

test("a bad limit falls back instead of disabling the guard", () => {
  const limiter = guards.createWindowLimiter({ limit: "abc", windowMs: -5 });
  for (let index = 0; index < guards.DEFAULT_CREATE_LIMIT; index += 1) {
    assert.equal(limiter.check("a", index).ok, true);
  }
  assert.equal(limiter.check("a", 100).ok, false);

  assert.equal(guards.readNonNegativeInt("", 7), 7);
  assert.equal(guards.readNonNegativeInt(null, 7), 7);
  assert.equal(guards.readNonNegativeInt("12", 7), 12);
  assert.equal(guards.readNonNegativeInt("-1", 7), 7);
  assert.equal(guards.readNonNegativeInt("1.9", 7), 1);
});

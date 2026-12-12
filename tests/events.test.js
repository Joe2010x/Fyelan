const test = require("node:test");
const assert = require("node:assert/strict");

const {
  RETENTION_DAYS,
  noteResponseError,
  pruneEvents,
  recordEvent,
  routeName,
} = require("../src/events.js");
const worker = require("../src/index.js");

/**
 * M0's event log: the admin overview counts sign-ups, sign-ins and API failures, so the writer must
 * be bounded, best-effort and invisible to the response. A tiny in-memory D1 stands in for the
 * binding, the same way `tests/design-projects.test.js` does it.
 */

function fakeDb({ fail = false } = {}) {
  const inserts = [];
  const deletes = [];
  return {
    inserts,
    deletes,
    prepare(sql) {
      const statement = String(sql).replace(/\s+/g, " ").trim();
      return {
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async run() {
          if (fail) throw new Error("database unavailable");
          if (/^INSERT INTO site_events/.test(statement)) {
            inserts.push(this.args);
            return { success: true, meta: { changes: 1 } };
          }
          if (/^DELETE FROM site_events/.test(statement)) {
            deletes.push(this.args);
            return { success: true, meta: { changes: 3 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
      };
    },
  };
}

function envWith(DB) {
  return { DB };
}

test("an event is stored with every field bounded", async () => {
  const db = fakeDb();
  const written = await recordEvent(envWith(db), null, {
    kind: "login",
    route: `/api/designs/${"r".repeat(200)}`,
    status: 200,
    code: "c".repeat(80),
    userId: "u".repeat(100),
    detail: { message: "m".repeat(900) },
  });

  assert.equal(written, true);
  assert.equal(db.inserts.length, 1);
  const [id, kind, route, status, code, userId, detail, createdAt] = db.inserts[0];
  assert.equal(typeof id, "string");
  assert.ok(id.length >= 8);
  assert.equal(kind, "login");
  assert.equal(route.length, 80);
  assert.equal(status, 200);
  assert.equal(code.length, 40);
  assert.equal(userId.length, 64);
  assert.ok(detail.length <= 500);
  assert.ok(Number.isInteger(createdAt));
});

test("a missing database, a blank kind or a storage failure never throws", async () => {
  assert.equal(await recordEvent(null, null, { kind: "login" }), null);
  assert.equal(await recordEvent({}, null, { kind: "login" }), null);
  assert.equal(await recordEvent(envWith(fakeDb()), null, { kind: "   " }), null);
  assert.equal(await recordEvent(envWith(fakeDb({ fail: true })), null, { kind: "error" }), false);
});

test("an unserialisable detail is dropped but the event is still written", async () => {
  const db = fakeDb();
  const circular = {};
  circular.self = circular;
  const written = await recordEvent(envWith(db), null, { kind: "error", detail: circular });
  assert.equal(written, true);
  assert.equal(db.inserts[0][6], null);
});

test("the write is handed to ctx.waitUntil instead of blocking the response", async () => {
  const db = fakeDb();
  const waited = [];
  const ctx = { waitUntil: (promise) => waited.push(promise) };

  const write = recordEvent(envWith(db), ctx, { kind: "signup", userId: "u-1" });
  assert.equal(typeof write.then, "function");
  assert.equal(waited.length, 1);

  await waited[0];
  assert.equal(db.inserts.length, 1);
});

test("route names are bounded and stable", () => {
  assert.equal(routeName("/api/designs/abc-123"), "/api/designs/*");
  assert.equal(routeName("/api/designs"), "/api/designs");
  assert.equal(routeName("/api/auth/sign-in/email"), "/api/auth/*");
  assert.equal(routeName("/g/some-game"), "/g/*");
  assert.equal(routeName("/r/AB12C"), "/r/*");
  assert.equal(routeName("/"), "/");
});

test("only an /api 5xx becomes an error event, and the response body stays readable", async () => {
  const db = fakeDb();
  const ctx = { waitUntil: () => {} };
  const url = new URL("https://fyelan.test/api/designs/1");

  assert.equal(noteResponseError(envWith(db), ctx, new URL("https://fyelan.test/g/x"), Response.json({}, { status: 500 })), null);
  assert.equal(noteResponseError(envWith(db), ctx, url, Response.json({ error: "not_found" }, { status: 404 })), null);
  assert.equal(db.inserts.length, 0);

  const failing = Response.json({ error: "storage_failed" }, { status: 500 });
  await noteResponseError(envWith(db), ctx, url, failing);
  assert.equal(db.inserts.length, 1);
  const [, kind, route, status, code] = db.inserts[0];
  assert.equal(kind, "error");
  assert.equal(route, "/api/designs/*");
  assert.equal(status, 500);
  assert.equal(code, "storage_failed");
  // The caller's response is untouched: the helper read a clone.
  assert.deepEqual(await failing.json(), { error: "storage_failed" });
});

test("pruning deletes only events past the retention window", async () => {
  const db = fakeDb();
  const now = 1_700_000_000_000;
  const removed = await pruneEvents(envWith(db), { now });

  assert.equal(removed, 3);
  assert.equal(db.deletes.length, 1);
  assert.equal(db.deletes[0][0], now - RETENTION_DAYS * 24 * 60 * 60 * 1000);
  assert.equal(await pruneEvents(null, { now }), 0);
  assert.equal(await pruneEvents(envWith(fakeDb({ fail: true })), { now }), 0);
});

test("a thrown handler is recorded once and rethrown unchanged", async () => {
  const db = fakeDb();
  const env = {
    DB: db,
    ASSETS: { fetch() { throw new Error("asset handler exploded"); } },
  };
  const ctx = { waitUntil() {} };

  await assert.rejects(
    () => worker.default.fetch(new Request("https://fyelan.test/nope"), env, ctx),
    /asset handler exploded/,
  );

  assert.equal(db.inserts.length, 1);
  const [, kind, route, status, code, , detail] = db.inserts[0];
  assert.equal(kind, "error");
  assert.equal(route, "/nope");
  assert.equal(status, 500);
  assert.equal(code, "unhandled");
  assert.match(detail, /asset handler exploded/);
});

test("an /api 5xx response is recorded once, and the client response is unchanged", async () => {
  const db = fakeDb();
  const env = {
    DB: db,
    ASSETS: { fetch: async () => Response.json({ error: "storage_failed" }, { status: 503 }) },
  };
  const waited = [];
  const ctx = { waitUntil: (promise) => waited.push(promise) };

  const response = await worker.default.fetch(new Request("https://fyelan.test/api/unknown"), env, ctx);
  assert.equal(response.status, 503);
  await Promise.all(waited);

  assert.equal(db.inserts.length, 1);
  const [, kind, route, status, code] = db.inserts[0];
  assert.equal(kind, "error");
  assert.equal(route, "/api/unknown");
  assert.equal(status, 503);
  assert.equal(code, "storage_failed");
  assert.deepEqual(await response.json(), { error: "storage_failed" });
});

test("the daily cron prunes events and stays quiet without a database", async () => {
  const db = fakeDb();
  const ctx = { waitUntil() {} };

  await worker.default.scheduled({ cron: "17 3 * * *" }, { DB: db }, ctx);
  assert.equal(db.deletes.length, 1);
  await worker.default.scheduled({ cron: "17 3 * * *" }, {}, ctx);
});

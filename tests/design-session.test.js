const test = require("node:test");
const assert = require("node:assert/strict");
const { handleDesignSession } = require("../src/design-session.js");
const schema = require("../promptplay/schema.js");

/**
 * The design draft endpoint (D38). A tiny in-memory D1 stands in for the binding: the point is the
 * contract (one draft per user, a validated spec, a restore that survives a reload), not SQL.
 */

function fakeDb() {
  const rows = new Map();
  return {
    rows,
    prepare(sql) {
      const statement = String(sql);
      return {
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() {
          return rows.get(this.args[0]) || null;
        },
        async run() {
          // The reset's DELETE (D46) shares the prepare/bind/run surface with the upsert.
          if (/^\s*DELETE\s+FROM/i.test(statement)) {
            rows.delete(this.args[0]);
            return { success: true };
          }
          const [id, userId, spec, ledger, phase, language, notes, , updatedAt] = this.args;
          const existing = rows.get(userId);
          rows.set(userId, {
            id: existing ? existing.id : id,
            spec,
            ledger,
            phase,
            language,
            notes,
            updatedAt,
          });
          return { success: true };
        },
      };
    },
  };
}

function envWith({ db = fakeDb(), authed = true } = {}) {
  return {
    DB: db,
    BETTER_AUTH_SECRET: "x",
    BETTER_AUTH_URL: "http://localhost",
    getSession: async () => (authed ? { user: { id: "u-1" } } : null),
  };
}

function request(body, method = "PUT") {
  return new Request("https://fyelan.test/api/design/session", {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function bodyJson(response) {
  return JSON.parse(await response.text());
}

const DESIGN = () => ({
  spec: schema.sampleDesign(),
  ledger: { fields: { mechanic: { state: "proposed", source: "preset" } } },
  phase: "wait",
  language: "zh-CN",
});

test("a draft without a session is refused (the page is login-gated)", async () => {
  const response = await handleDesignSession(request(DESIGN()), envWith({ authed: false }));
  assert.equal(response.status, 401);
});

test("a deployment without the D1 binding answers 503, not a crash", async () => {
  const env = { ...envWith(), DB: null };
  const response = await handleDesignSession(request(DESIGN()), env);
  assert.equal(response.status, 503);
  assert.equal((await bodyJson(response)).error, "no_database");
});

test("nothing saved yet is a null design, not an error", async () => {
  const response = await handleDesignSession(request(undefined, "GET"), envWith());
  assert.equal(response.status, 200);
  assert.deepEqual(await bodyJson(response), { design: null });
});

test("a saved draft round-trips: spec, ledger, phase and language", async () => {
  const env = envWith();
  const put = await handleDesignSession(request(DESIGN()), env);
  assert.equal(put.status, 200);
  assert.equal((await bodyJson(put)).ok, true);

  const got = await bodyJson(await handleDesignSession(request(undefined, "GET"), env));
  assert.equal(got.design.phase, "wait");
  assert.equal(got.design.language, "zh-CN");
  assert.equal(got.design.spec.rules.mechanicKind, "grid-deduction");
  // The ledger is what makes "green but not confirmed" survive a reload (D37).
  assert.equal(got.design.ledger.fields.mechanic.state, "proposed");
});

test("saving twice keeps one draft per user (an upsert, not a pile of rows)", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  await handleDesignSession(request(DESIGN()), env);
  await handleDesignSession(request({ ...DESIGN(), language: "en" }), env);
  assert.equal(db.rows.size, 1);
  const got = await bodyJson(await handleDesignSession(request(undefined, "GET"), env));
  assert.equal(got.design.language, "en", "the newest draft wins");
});

test("a malformed design is refused instead of saved", async () => {
  const env = envWith();
  const bad = await handleDesignSession(request({ spec: { nope: true }, ledger: {} }), env);
  assert.equal(bad.status, 422);
  assert.equal((await bodyJson(bad)).error, "invalid_design");
  // Nothing was written.
  assert.equal(env.DB.rows.size, 0);
});

test("an unknown phase falls back to wait instead of being trusted", async () => {
  const env = envWith();
  await handleDesignSession(request({ ...DESIGN(), phase: "hacked" }), env);
  const got = await bodyJson(await handleDesignSession(request(undefined, "GET"), env));
  assert.equal(got.design.phase, "wait");
});

test("an oversized body is refused (a draft is a page of JSON, not a payload)", async () => {
  const env = envWith();
  const huge = request({ ...DESIGN(), padding: "x".repeat(70 * 1024) });
  const response = await handleDesignSession(huge, env);
  assert.equal(response.status, 413);
});

test("a row written by an older version is ignored rather than half-restored", async () => {
  const db = fakeDb();
  db.rows.set("u-1", { id: "d-1", spec: "{not json", ledger: "{}", phase: "wait", language: null, updatedAt: 1 });
  const got = await bodyJson(await handleDesignSession(request(undefined, "GET"), envWith({ db })));
  assert.deepEqual(got, { design: null });
});

test("code review notes round-trip, and the server keeps only the valid ones", async () => {
  const env = envWith();
  const put = await handleDesignSession(request({
    ...DESIGN(),
    notes: [
      { file: "engine.js", line: 12, text: "  the click stops after one move  ", snippet: "function tap()" },
      { file: "evil.txt", line: 1, text: "not a generated file" },
      { file: "engine.js", line: 0, text: "no line zero" },
      { file: "engine.js", line: 3, text: "   " },
      { file: "manifest.json", line: 2, text: "x".repeat(900) },
    ],
  }), env);
  assert.equal(put.status, 200);

  const got = await bodyJson(await handleDesignSession(request(undefined, "GET"), env));
  assert.equal(got.design.notes.length, 2, "the unknown file, the bad line and the blank text are dropped");
  assert.deepEqual(got.design.notes[0], {
    file: "engine.js",
    line: 12,
    text: "the click stops after one move",
    snippet: "function tap()",
  });
  assert.equal(got.design.notes[1].file, "manifest.json");
  assert.equal(got.design.notes[1].text.length, 500, "the text is capped, never trusted");
});

test("a draft with no notes round-trips as an empty list", async () => {
  const env = envWith();
  await handleDesignSession(request(DESIGN()), env);
  const got = await bodyJson(await handleDesignSession(request(undefined, "GET"), env));
  assert.deepEqual(got.design.notes, []);
});

test("DELETE clears the saved draft — the reset button's server half", async () => {
  const env = envWith();
  await handleDesignSession(request(DESIGN()), env);
  const removed = await handleDesignSession(request(undefined, "DELETE"), env);
  assert.equal(removed.status, 200);
  assert.equal((await bodyJson(removed)).ok, true);
  const got = await bodyJson(await handleDesignSession(request(undefined, "GET"), env));
  assert.deepEqual(got, { design: null });
});

test("DELETE without a session is refused, and without D1 answers 503", async () => {
  const guest = await handleDesignSession(request(undefined, "DELETE"), envWith({ authed: false }));
  assert.equal(guest.status, 401);
  const dry = await handleDesignSession(request(undefined, "DELETE"), { ...envWith(), DB: null });
  assert.equal(dry.status, 503);
  assert.equal((await bodyJson(dry)).error, "no_database");
});

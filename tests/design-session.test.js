const test = require("node:test");
const assert = require("node:assert/strict");
const { handleDesignSession } = require("../src/design-session.js");
const schema = require("../promptplay/schema.js");

/**
 * The legacy draft endpoint (D38, now a compatibility layer over the Studio's projects — D54). A
 * tiny in-memory D1 stands in for the binding: the point is the contract (a validated spec, a
 * restore that survives a reload, the latest project winning), not SQL.
 */

function fakeDb() {
  const rows = [];
  const statementOf = (sql) => String(sql).replace(/\s+/g, " ").trim();
  return {
    rows,
    prepare(sql) {
      const statement = statementOf(sql);
      return {
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() {
          if (/SELECT id FROM designs WHERE user_id = \? ORDER BY updated_at DESC/.test(statement)) {
            const list = rows
              .filter((row) => row.userId === this.args[0])
              .sort((a, b) => b.updatedAt - a.updatedAt);
            return list[0] ? { id: list[0].id } : null;
          }
          if (/FROM designs WHERE id = \? AND user_id = \?/.test(statement)) {
            return rows.find((row) => row.id === this.args[0] && row.userId === this.args[1]) || null;
          }
          if (/COUNT\(\*\)/.test(statement)) {
            return { n: rows.filter((row) => row.userId === this.args[0]).length };
          }
          if (/FROM builds/.test(statement)) return null;
          return null;
        },
        async all() {
          const list = rows
            .filter((row) => row.userId === this.args[0])
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, Number(this.args[1]) || 50)
            .map((row) => ({
              id: row.id,
              title: row.title,
              mechanic: row.mechanic,
              phase: row.phase,
              updatedAt: row.updatedAt,
            }));
          return { results: list };
        },
        async run() {
          if (/^INSERT INTO designs/.test(statement)) {
            const [id, userId, title, mechanic, spec, ledger, phase, language, notes, createdAt, updatedAt] = this.args;
            rows.push({
              id, userId, title, mechanic, spec, ledger, phase, language, notes,
              createdAt, updatedAt, parentArtifactId: null,
            });
          } else if (/^UPDATE designs/.test(statement)) {
            const [spec, ledger, phase, language, notes, transcript, title, mechanic, updatedAt, id, userId] = this.args;
            const row = rows.find((entry) => entry.id === id && entry.userId === userId);
            if (row) Object.assign(row, { spec, ledger, phase, language, notes, transcript, title, mechanic, updatedAt });
          } else if (/^DELETE FROM designs/.test(statement)) {
            const index = rows.findIndex((row) => row.id === this.args[0] && row.userId === this.args[1]);
            if (index !== -1) rows.splice(index, 1);
          }
          return { success: true, meta: { changes: 1 } };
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

test("saving twice keeps one project for the legacy page (an upsert, not a pile of rows)", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  await handleDesignSession(request(DESIGN()), env);
  await handleDesignSession(request({ ...DESIGN(), language: "en" }), env);
  assert.equal(db.rows.length, 1);
  const got = await bodyJson(await handleDesignSession(request(undefined, "GET"), env));
  assert.equal(got.design.language, "en", "the newest draft wins");
});

test("a malformed design is refused instead of saved", async () => {
  const env = envWith();
  const bad = await handleDesignSession(request({ spec: { nope: true }, ledger: {} }), env);
  assert.equal(bad.status, 422);
  assert.equal((await bodyJson(bad)).error, "invalid_design");
  // Nothing was written — not even an empty project.
  assert.equal(env.DB.rows.length, 0);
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
  db.rows.push({
    id: "d-1", userId: "u-1", spec: "{not json", ledger: "{}", phase: "wait",
    language: null, notes: "[]", updatedAt: 1,
  });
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

test("the conversation transcript round-trips with the draft, cleaned and bounded (D55)", async () => {
  const env = envWith();
  const body = {
    ...DESIGN(),
    transcript: [
      { role: "user", text: "做个数独" },
      { role: "spark", text: "好，做多大？" },
      { role: "system", text: "ignored role" },
      { role: "user", text: "" },
      { role: "user", text: 42 },
    ],
  };
  const saved = await handleDesignSession(request(body, "PUT"), env);
  assert.equal(saved.status, 200);
  const got = await bodyJson(await handleDesignSession(request(undefined, "GET"), env));
  assert.deepEqual(got.design.transcript, [
    { role: "user", text: "做个数独" },
    { role: "spark", text: "好，做多大？" },
  ]);

  // A long conversation is capped (120 entries, newest kept), and a line's text is capped too.
  const long = Array.from({ length: 150 }, (_, index) => ({ role: "user", text: `line ${index}` }));
  const capped = await handleDesignSession(request({ ...DESIGN(), transcript: long }, "PUT"), env);
  assert.equal(capped.status, 200);
  const after = await bodyJson(await handleDesignSession(request(undefined, "GET"), env));
  assert.equal(after.design.transcript.length, 120);
  assert.equal(after.design.transcript[0].text, "line 30", "the oldest lines are the ones dropped");
  assert.equal(after.design.transcript[119].text, "line 149", "the newest line is kept");

  // One long line is capped, while the newest message still survives the cap.
  const one = [ { role: "user", text: "x".repeat(5000) }, { role: "user", text: "the latest ask" } ];
  await handleDesignSession(request({ ...DESIGN(), transcript: one }, "PUT"), env);
  const bounded = await bodyJson(await handleDesignSession(request(undefined, "GET"), env));
  assert.equal(bounded.design.transcript[0].text.length, 4000, "one line is bounded");
  assert.equal(bounded.design.transcript[1].text, "the latest ask");
});


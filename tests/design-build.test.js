const test = require("node:test");
const assert = require("node:assert/strict");
const { handleDesignBuild } = require("../src/design-build.js");
const schema = require("../promptplay/schema.js");

/**
 * The build endpoint (D47). A tiny in-memory D1 stands in for the binding: the contract is a
 * content-addressed build stored with its test report, owned by its author, with the code available
 * only to the author until it is published (P1).
 */

function fakeDb() {
  const builds = new Map();
  const designs = new Map([["d-1", { id: "d-1", userId: "u-1" }]]);
  return {
    builds,
    designs,
    prepare(sql) {
      const statement = String(sql);
      return {
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() {
          if (/FROM designs/.test(statement)) {
            const row = designs.get(this.args[0]);
            return row && row.userId === this.args[1] ? row : null;
          }
          if (/FROM builds WHERE design_id = \?/.test(statement)) {
            const own = builds.get([...builds.keys()].find((key) => {
              const row = builds.get(key);
              return row.designId === this.args[0] && row.userId === this.args[1];
            }));
            return own || null;
          }
          if (/FROM builds/.test(statement)) return builds.get(this.args[0]) || null;
          return null;
        },
        async run() {
          if (/INSERT OR IGNORE INTO builds/.test(statement)) {
            const [id, userId, spec, specHash, manifest, ui, engineSource, testReport, generatorVersion, status, createdAt, designId] = this.args;
            if (!builds.has(id)) {
              builds.set(id, { id, userId, spec, specHash, manifest, ui, engineSource, testReport, generatorVersion, status, createdAt, designId });
            }
          }
          return { success: true };
        },
        // The project's build history (D57) reads a list; the fake answers the one query that asks.
        async all() {
          if (/FROM builds WHERE design_id = \?/.test(statement)) {
            const results = [...builds.values()]
              .filter((row) => row.designId === this.args[0] && row.userId === this.args[1])
              .map((row) => ({
                id: row.id,
                status: row.status,
                generatorVersion: row.generatorVersion,
                createdAt: row.createdAt,
                testReport: row.testReport,
              }));
            return { results };
          }
          return { results: [] };
        },
      };
    },
  };
}

function envWith({ db = fakeDb(), authed = true, userId = "u-1" } = {}) {
  return { DB: db, getSession: async () => (authed ? { user: { id: userId } } : null) };
}

function request(body, method = "POST") {
  return new Request("https://fyelan.test/api/builds", {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const urlFor = (path) => new URL(`https://fyelan.test${path}`);
const bodyJson = async (response) => JSON.parse(await response.text());
const SPEC = () => {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "sliding-blocks";
  return spec;
};

test("a build without a session is refused (the build page is login-gated)", async () => {
  const response = await handleDesignBuild(request({ spec: SPEC() }), envWith({ authed: false }), urlFor("/api/builds"));
  assert.equal(response.status, 401);
});

test("a deployment without the D1 binding answers 503", async () => {
  const response = await handleDesignBuild(request({ spec: SPEC() }), { ...envWith(), DB: null }, urlFor("/api/builds"));
  assert.equal(response.status, 503);
  assert.equal((await bodyJson(response)).error, "no_database");
});

test("a malformed spec is a 400, and a draft is a 422 (the confirm gate)", async () => {
  const env = envWith();
  const bad = await handleDesignBuild(request({ spec: { nope: true } }), env, urlFor("/api/builds"));
  assert.equal(bad.status, 400);
  assert.equal((await bodyJson(bad)).error, "invalid_spec");

  const draft = await handleDesignBuild(request({ spec: schema.emptyDesign() }), env, urlFor("/api/builds"));
  assert.equal(draft.status, 422);
  assert.equal((await bodyJson(draft)).error, "not_confirmed");
});

test("a confirmed spec builds, stores and reports; retrying is idempotent", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  const response = await handleDesignBuild(request({ spec: SPEC() }), env, urlFor("/api/builds"));
  assert.equal(response.status, 200);
  const body = await bodyJson(response);
  assert.match(body.buildId, /^[a-f0-9]{64}$/);
  assert.equal(body.status, "tested");
  assert.equal(body.report.ok, true);
  assert.equal(body.report.replay.mechanic, "sliding-blocks");
  assert.equal(db.builds.size, 1);
  assert.match([...db.builds.values()][0].engineSource, /export const manifest/);

  const again = await bodyJson(await handleDesignBuild(request({ spec: SPEC() }), env, urlFor("/api/builds")));
  assert.equal(again.buildId, body.buildId, "the same build id");
  assert.equal(db.builds.size, 1, "no duplicate row");
});

test("the author reads the metadata and the code; another user cannot", async () => {
  const db = fakeDb();
  const owner = envWith({ db });
  const created = await bodyJson(await handleDesignBuild(request({ spec: SPEC() }), owner, urlFor("/api/builds")));

  const meta = await handleDesignBuild(request(undefined, "GET"), owner, urlFor(`/api/builds/${created.buildId}`));
  assert.equal(meta.status, 200);
  const detail = await bodyJson(meta);
  assert.equal(detail.status, "tested");
  assert.equal(detail.manifest.mechanic, "sliding-blocks");
  assert.ok(detail.report.replay.hash);
  assert.equal(detail.engineSource, undefined, "the metadata never dumps the source");

  const code = await handleDesignBuild(request(undefined, "GET"), owner, urlFor(`/api/builds/${created.buildId}/code`));
  assert.equal(code.status, 200);
  const files = (await bodyJson(code)).files;
  assert.deepEqual(files.map((file) => file.name), ["engine.js", "manifest.json", "ui.json", "test-report.json"]);
  assert.match(files.find((file) => file.name === "engine.js").content, /function tap\(/);

  const stranger = envWith({ db, userId: "u-2" });
  const hidden = await handleDesignBuild(request(undefined, "GET"), stranger, urlFor(`/api/builds/${created.buildId}`));
  assert.equal(hidden.status, 404, "a build is private until it is published");
});

test("an unknown method is refused, not silently accepted", async () => {
  const response = await handleDesignBuild(request(undefined, "DELETE"), envWith(), urlFor("/api/builds"));
  assert.equal(response.status, 405);
});

test("a project's newest build is readable with its source, owner only", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  const spec = SPEC();
  const created = await bodyJson(await handleDesignBuild(
    request({ spec, designId: "d-1" }),
    env,
    urlFor("/api/builds"),
  ));
  assert.equal(created.designId, "d-1");

  const response = await handleDesignBuild(request(undefined, "GET"), env, urlFor("/api/builds?designId=d-1"));
  assert.equal(response.status, 200);
  const body = await bodyJson(response);
  assert.equal(body.buildId, created.buildId);
  assert.equal(body.spec.meta.name, spec.meta.name, "the preview restores the design it was built from");
  assert.match(body.engineSource, /export const manifest/, "the source travels so the preview can run it");

  const stranger = envWith({ db, userId: "u-2" });
  const hidden = await handleDesignBuild(request(undefined, "GET"), stranger, urlFor("/api/builds?designId=d-1"));
  assert.equal(hidden.status, 404, "a project's build is private to its owner");

  const missing = await handleDesignBuild(request(undefined, "GET"), env, urlFor("/api/builds?designId=nope"));
  assert.equal(missing.status, 404);
});

test("a build's trace — prompt and thinking — is readable by its author only (D57)", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  const created = await bodyJson(await handleDesignBuild(request({ spec: SPEC() }), env, urlFor("/api/builds")));
  // The deterministic build route has no model; attach a trace the way the compiler stores one.
  const row = db.builds.get(created.buildId);
  row.promptSystem = "You are a senior browser-game engineer.";
  row.promptUser = JSON.stringify({ spec: { name: "x" } });
  row.trace = JSON.stringify({
    attempts: [{ attempt: 1, thinking: "I planned the grid.", raw: "code", errors: [] }],
    restatement: { skipped: true, reason: "model down" },
  });

  const response = await handleDesignBuild(request(undefined, "GET"), env, urlFor(`/api/builds/${created.buildId}/trace`));
  assert.equal(response.status, 200);
  const body = await bodyJson(response);
  assert.equal(body.promptSystem, "You are a senior browser-game engineer.");
  assert.match(body.promptUser, /"name":"x"/);
  assert.equal(body.trace.attempts[0].thinking, "I planned the grid.");
  assert.equal(body.trace.restatement.skipped, true);
  assert.equal(body.engineSource, undefined, "the trace read never dumps the source");

  const stranger = envWith({ db, userId: "u-2" });
  const hidden = await handleDesignBuild(request(undefined, "GET"), stranger, urlFor(`/api/builds/${created.buildId}/trace`));
  assert.equal(hidden.status, 404, "the trace is private until the build is published");

  const method = await handleDesignBuild(request(undefined, "POST"), env, urlFor(`/api/builds/${created.buildId}/trace`));
  assert.equal(method.status, 405);
});

test("a project's build history lists every build with what it was asked to change (D57)", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  const spec = SPEC();
  const first = await bodyJson(await handleDesignBuild(request({ spec, designId: "d-1" }), env, urlFor("/api/builds")));
  db.builds.set("second-build", {
    id: "second-build",
    userId: "u-1",
    designId: "d-1",
    status: "tested",
    generatorVersion: "v2",
    createdAt: 2000,
    testReport: JSON.stringify({
      compile: { model: "m-2", instruction: "make the cells smaller", changes: ["brief.base.cell.px: 36 → 30"], parentBuildId: first.buildId },
    }),
  });

  const response = await handleDesignBuild(request(undefined, "GET"), env, urlFor("/api/builds?designId=d-1&all=1"));
  assert.equal(response.status, 200);
  const body = await bodyJson(response);
  assert.equal(body.builds.length, 2);
  const second = body.builds.find((entry) => entry.buildId === "second-build");
  assert.equal(second.instruction, "make the cells smaller");
  assert.deepEqual(second.changes, ["brief.base.cell.px: 36 → 30"]);
  assert.equal(second.parentBuildId, first.buildId);

  const stranger = envWith({ db, userId: "u-2" });
  const hidden = await handleDesignBuild(request(undefined, "GET"), stranger, urlFor("/api/builds?designId=d-1&all=1"));
  assert.equal(hidden.status, 404, "a project's history is private to its owner");
});


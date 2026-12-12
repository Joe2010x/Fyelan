const test = require("node:test");
const assert = require("node:assert/strict");
const { handleDesignBuild } = require("../src/design-build.js");
const { handleDesignArtifacts } = require("../src/design-artifacts.js");
const schema = require("../promptplay/schema.js");

/**
 * Published artifacts (D48): a tested build becomes an immutable, public artifact; another client can
 * read the spec/report, download the code, fork it into a draft and walk the lineage. Publishing is
 * idempotent and only the build's author can do it; a failed build is refused.
 */

function fakeDb() {
  const builds = new Map();
  const artifacts = new Map();
  const designs = new Map();
  return {
    builds,
    artifacts,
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
          if (/FROM builds/.test(statement)) return builds.get(this.args[0]) || null;
          if (/FROM artifacts/.test(statement)) return artifacts.get(this.args[0]) || null;
          if (/FROM designs/.test(statement)) return designs.get(this.args[0]) || null;
          return null;
        },
        async run() {
          if (/INSERT OR IGNORE INTO builds/.test(statement)) {
            const [id, userId, spec, specHash, manifest, ui, engineSource, testReport, generatorVersion, status, createdAt] = this.args;
            if (!builds.has(id)) {
              builds.set(id, { id, userId, spec, specHash, manifest, ui, engineSource, testReport, generatorVersion, status, createdAt });
            }
          } else if (/INSERT OR IGNORE INTO artifacts/.test(statement)) {
            const [id, buildId, userId, title, specHash, parentArtifactId, provenance, createdAt] = this.args;
            if (!artifacts.has(id)) {
              artifacts.set(id, { id, buildId, userId, title, specHash, parentArtifactId, provenance, createdAt });
            }
          } else if (/INSERT INTO designs/.test(statement)) {
            const [id, userId, spec, ledger, phase, language, notes, createdAt, updatedAt, parentArtifactId, title] = this.args;
            designs.set(userId, { id, userId, spec, ledger, phase, language, notes, createdAt, updatedAt, parentArtifactId, title });
          }
          return { success: true };
        },
      };
    },
  };
}

function envWith({ db = fakeDb(), authed = true, userId = "u-1" } = {}) {
  return { DB: db, getSession: async () => (authed ? { user: { id: userId } } : null) };
}

function request(path, body, method = "POST") {
  return new Request(`https://fyelan.test${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const urlFor = (path) => new URL(`https://fyelan.test${path}`);
const bodyJson = async (response) => JSON.parse(await response.text());

async function createBuild(env) {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "sliding-blocks";
  const response = await handleDesignBuild(request("/api/builds", { spec }), env, urlFor("/api/builds"));
  assert.equal(response.status, 200);
  return bodyJson(response);
}

function publish(env, buildId, parentArtifactId) {
  const body = parentArtifactId ? { buildId, parentArtifactId } : { buildId };
  return handleDesignArtifacts(request("/api/artifacts", body), env, urlFor("/api/artifacts"));
}

test("publishing without a session is refused", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  const build = await createBuild(env);
  const response = await publish(envWith({ db, authed: false }), build.buildId);
  assert.equal(response.status, 401);
});

test("a tested build publishes, and publishing again is the same artifact", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  const build = await createBuild(env);

  const first = await publish(env, build.buildId);
  assert.equal(first.status, 200);
  const created = await bodyJson(first);
  assert.match(created.artifactId, /^[a-f0-9]{64}$/);
  assert.equal(db.artifacts.size, 1);

  const again = await bodyJson(await publish(env, build.buildId));
  assert.equal(again.artifactId, created.artifactId, "the artifact id is derived from the build + publisher");
  assert.equal(db.artifacts.size, 1);
});

test("a published artifact is public: spec, report, code and provenance", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  const build = await createBuild(env);
  const { artifactId } = await bodyJson(await publish(env, build.buildId));
  const guest = envWith({ db, authed: false });

  const response = await handleDesignArtifacts(
    request(`/api/artifacts/${artifactId}`, undefined, "GET"),
    guest,
    urlFor(`/api/artifacts/${artifactId}`),
  );
  assert.equal(response.status, 200);
  const detail = await bodyJson(response);
  assert.equal(detail.artifact.title, "Sudoku");
  assert.equal(detail.manifest.mechanic, "sliding-blocks");
  assert.equal(detail.report.replay.mechanic, "sliding-blocks");
  assert.equal(detail.provenance.generatorVersion, "1.0.0");
  assert.equal(detail.spec.meta.name, "Sudoku");

  const code = await handleDesignArtifacts(
    request(`/api/artifacts/${artifactId}/code`, undefined, "GET"),
    guest,
    urlFor(`/api/artifacts/${artifactId}/code`),
  );
  assert.equal(code.status, 200);
  const files = (await bodyJson(code)).files;
  assert.deepEqual(files.map((file) => file.name), ["engine.js", "manifest.json", "ui.json", "test-report.json"]);
  assert.match(files.find((file) => file.name === "engine.js").content, /function tap\(/);
});

test("fork copies the spec into the caller's draft and records the parent", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  const build = await createBuild(env);
  const { artifactId } = await bodyJson(await publish(env, build.buildId));

  const guest = await handleDesignArtifacts(
    request(`/api/artifacts/${artifactId}/fork`),
    envWith({ db, authed: false }),
    urlFor(`/api/artifacts/${artifactId}/fork`),
  );
  assert.equal(guest.status, 401);

  const response = await handleDesignArtifacts(
    request(`/api/artifacts/${artifactId}/fork`),
    envWith({ db, userId: "u-2" }),
    urlFor(`/api/artifacts/${artifactId}/fork`),
  );
  assert.equal(response.status, 200);
  const body = await bodyJson(response);
  assert.equal(body.parentArtifactId, artifactId);
  assert.equal(body.spec.meta.name, "Sudoku");
  assert.match(body.designId, /^[0-9a-f-]{36}$/, "the fork is a project of its own (D54)");

  const draft = db.designs.get("u-2");
  assert.ok(draft, "the fork is the caller's project");
  assert.equal(draft.parentArtifactId, artifactId);
  assert.equal(draft.title, "Sudoku", "the project borrows the artifact's title");
  assert.deepEqual(JSON.parse(draft.ledger).fields, {}, "the forker must confirm the decisions themselves");
  assert.equal(draft.phase, "wait");

  // Forking the same artifact again returns the project that already came from it, not a duplicate.
  const again = await bodyJson(await handleDesignArtifacts(
    request(`/api/artifacts/${artifactId}/fork`),
    envWith({ db, userId: "u-2" }),
    urlFor(`/api/artifacts/${artifactId}/fork`),
  ));
  assert.equal(again.designId, body.designId);
  assert.equal(db.designs.size, 1, "no second project for the same fork");
});


test("lineage walks the parent chain", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  const build = await createBuild(env);
  const parent = await bodyJson(await publish(env, build.buildId));

  // An upgrade is a *new build* of the forked design, published with the parent artifact.
  db.builds.set("build-b", {
    id: "build-b",
    userId: "u-1",
    status: "tested",
    spec: JSON.stringify(schema.sampleDesign()),
    specHash: "b",
    manifest: JSON.stringify({ name: "Child", mechanic: "sliding-blocks" }),
    ui: "{}",
    engineSource: "// child",
    testReport: "{}",
    generatorVersion: "1.0.0",
    createdAt: 2,
  });
  const child = await bodyJson(await publish(env, "build-b", parent.artifactId));
  assert.notEqual(child.artifactId, parent.artifactId);

  const response = await handleDesignArtifacts(
    request(`/api/artifacts/${child.artifactId}/lineage`, undefined, "GET"),
    env,
    urlFor(`/api/artifacts/${child.artifactId}/lineage`),
  );
  assert.equal(response.status, 200);
  const lineage = (await bodyJson(response)).lineage;
  assert.equal(lineage[0].id, child.artifactId);
  assert.equal(lineage[1].id, parent.artifactId);
});

test("only the author can publish, and only a tested build", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  const build = await createBuild(env);
  db.builds.set("failed", { id: "failed", userId: "u-1", status: "failed", spec: "{}", specHash: "x", manifest: "{}", ui: "{}", engineSource: "", testReport: "{}", generatorVersion: "1.0.0", createdAt: 1 });
  db.builds.set("foreign", { id: "foreign", userId: "u-9", status: "tested", spec: "{}", specHash: "x", manifest: "{}", ui: "{}", engineSource: "", testReport: "{}", generatorVersion: "1.0.0", createdAt: 1 });

  const failed = await publish(env, "failed");
  assert.equal(failed.status, 422);
  assert.equal((await bodyJson(failed)).error, "build_not_tested");

  const foreign = await publish(env, "foreign");
  assert.equal(foreign.status, 404, "no leak: another user's build does not exist to you");

  const missing = await publish(env, "nope");
  assert.equal(missing.status, 404);
  assert.equal((await bodyJson(missing)).error, "not_found");

  const badParent = await handleDesignArtifacts(
    request("/api/artifacts", { buildId: build.buildId, parentArtifactId: "ghost" }),
    env,
    urlFor("/api/artifacts"),
  );
  assert.equal(badParent.status, 400);
  assert.equal((await bodyJson(badParent)).error, "bad_parent");
});

test("an unknown artifact is a 404, and storage without D1 is a 503", async () => {
  const env = envWith();
  const missing = await handleDesignArtifacts(
    request("/api/artifacts/unknown", undefined, "GET"),
    env,
    urlFor("/api/artifacts/unknown"),
  );
  assert.equal(missing.status, 404);

  const dry = await handleDesignArtifacts(
    request("/api/artifacts", { buildId: "x" }),
    { ...env, DB: null },
    urlFor("/api/artifacts"),
  );
  assert.equal(dry.status, 503);
  assert.equal((await bodyJson(dry)).error, "no_database");
});


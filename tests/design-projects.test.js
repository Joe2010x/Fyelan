const test = require("node:test");
const assert = require("node:assert/strict");
const { handleDesignProjects } = require("../src/design-projects.js");
const schema = require("../promptplay/schema.js");

/**
 * The Studio's project collection (D54): a signed-in user keeps many games, each with its own
 * draft, build and code notes. A tiny in-memory D1 stands in for the binding; the contract under
 * test is ownership, the cap, validation and the fact that deleting a project never breaks a
 * published artifact.
 */

function fakeDb() {
  const designs = [];
  const builds = [];
  const artifacts = [];
  const statementOf = (sql) => String(sql).replace(/\s+/g, " ").trim();
  return {
    designs,
    builds,
    artifacts,
    prepare(sql) {
      const statement = statementOf(sql);
      return {
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() {
          if (/SELECT id, status FROM builds WHERE design_id = \?/.test(statement)) {
            const list = builds
              .filter((row) => row.designId === this.args[0])
              .sort((a, b) => b.createdAt - a.createdAt);
            return list[0] ? { id: list[0].id, status: list[0].status } : null;
          }
          if (/SELECT COUNT\(\*\) AS n FROM designs/.test(statement)) {
            return { n: designs.filter((row) => row.userId === this.args[0]).length };
          }
          if (/FROM designs WHERE id = \? AND user_id = \?/.test(statement)) {
            return designs.find((row) => row.id === this.args[0] && row.userId === this.args[1]) || null;
          }
          return null;
        },
        async all() {
          const list = designs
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
            designs.push({
              id, userId, title, mechanic, spec, ledger, phase, language, notes,
              createdAt, updatedAt, parentArtifactId: null,
            });
          } else if (/^UPDATE designs/.test(statement)) {
            const [spec, ledger, phase, language, notes, transcript, title, mechanic, updatedAt, id, userId] = this.args;
            const row = designs.find((entry) => entry.id === id && entry.userId === userId);
            if (row) Object.assign(row, { spec, ledger, phase, language, notes, transcript, title, mechanic, updatedAt });
          } else if (/^DELETE FROM builds/.test(statement)) {
            const designId = this.args[0];
            for (let index = builds.length - 1; index >= 0; index -= 1) {
              const row = builds[index];
              if (row.designId === designId && !artifacts.some((artifact) => artifact.buildId === row.id)) {
                builds.splice(index, 1);
              }
            }
          } else if (/^DELETE FROM designs/.test(statement)) {
            const index = designs.findIndex((row) => row.id === this.args[0] && row.userId === this.args[1]);
            if (index !== -1) designs.splice(index, 1);
          }
          return { success: true, meta: { changes: 1 } };
        },
      };
    },
  };
}

function envWith({ db = fakeDb(), authed = true, userId = "u-1" } = {}) {
  return { DB: db, getSession: async () => (authed ? { user: { id: userId } } : null) };
}

function call(env, path, method = "GET", body) {
  const url = new URL(`https://fyelan.test${path}`);
  const request = new Request(url, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return handleDesignProjects(request, env, url);
}

async function bodyJson(response) {
  return JSON.parse(await response.text());
}

const DRAFT = () => ({
  spec: schema.sampleDesign(),
  ledger: { fields: { mechanic: { state: "proposed", source: "preset" } } },
  phase: "wait",
  language: "zh-CN",
  notes: [{ file: "engine.js", line: 3, text: "keep moving", snippet: "tap()" }],
});

test("without a session the collection is refused, and without D1 it answers 503", async () => {
  const guest = await call(envWith({ authed: false }), "/api/designs");
  assert.equal(guest.status, 401);

  const dry = await call({ ...envWith(), DB: null }, "/api/designs");
  assert.equal(dry.status, 503);
  assert.equal((await bodyJson(dry)).error, "no_database");
});

test("an empty account lists no projects", async () => {
  const response = await call(envWith(), "/api/designs");
  assert.equal(response.status, 200);
  assert.deepEqual(await bodyJson(response), { designs: [] });
});

test("a project can be created, listed, opened, saved and deleted", async () => {
  const db = fakeDb();
  const env = envWith({ db });

  const created = await bodyJson(await call(env, "/api/designs", "POST", { title: "华容道" }));
  assert.match(created.design.id, /^[0-9a-f-]{36}$/);
  assert.equal(created.design.title, "华容道");
  assert.equal(created.design.latestBuildId, null);
  assert.deepEqual(created.design.notes, []);
  assert.equal(db.designs.length, 1);

  const listed = await bodyJson(await call(env, "/api/designs"));
  assert.equal(listed.designs.length, 1);
  assert.equal(listed.designs[0].id, created.design.id);
  assert.equal(listed.designs[0].title, "华容道", "the list is metadata only, including the title");

  const opened = await bodyJson(await call(env, `/api/designs/${created.design.id}`));
  assert.equal(opened.design.id, created.design.id);
  assert.equal(opened.design.spec.rules.mechanicKind, "", "a new project starts empty");

  const saved = await bodyJson(await call(env, `/api/designs/${created.design.id}`, "PUT", {
    ...DRAFT(),
    title: "华容道 v2",
  }));
  assert.equal(saved.ok, true);
  assert.equal(saved.title, "华容道 v2");
  assert.equal(saved.mechanic, "grid-deduction");
  const after = await bodyJson(await call(env, `/api/designs/${created.design.id}`));
  assert.equal(after.design.notes.length, 1, "the notes travel with the project");
  assert.equal(after.design.title, "华容道 v2");
  assert.equal(after.design.mechanic, "grid-deduction", "the list can draw an icon for it");

  const removed = await bodyJson(await call(env, `/api/designs/${created.design.id}`, "DELETE"));
  assert.equal(removed.ok, true);
  assert.equal(db.designs.length, 0);
  const missing = await call(env, `/api/designs/${created.design.id}`);
  assert.equal(missing.status, 404);
});

test("another user's project is always a 404, never a 403", async () => {
  const db = fakeDb();
  const owner = envWith({ db });
  const created = await bodyJson(await call(owner, "/api/designs", "POST", {}));

  const other = envWith({ db, userId: "u-2" });
  assert.equal((await call(other, `/api/designs/${created.design.id}`)).status, 404);
  assert.equal((await call(other, `/api/designs/${created.design.id}`, "PUT", DRAFT())).status, 404);
  assert.equal((await call(other, `/api/designs/${created.design.id}`, "DELETE")).status, 404);
  const listed = await bodyJson(await call(other, "/api/designs"));
  assert.deepEqual(listed.designs, [], "the list is per user");
});

test("a malformed design is refused, and the draft is untouched", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  const created = await bodyJson(await call(env, "/api/designs", "POST", {}));
  const bad = await call(env, `/api/designs/${created.design.id}`, "PUT", { spec: { nope: true } });
  assert.equal(bad.status, 422);
  assert.equal((await bodyJson(bad)).error, "invalid_design");
  assert.equal(db.designs[0].spec, JSON.stringify(schema.emptyDesign()), "nothing was written");
});

test("the 50-project cap is enforced with an honest 422", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  for (let index = 0; index < 50; index += 1) {
    db.designs.push({
      id: `d-${index}`, userId: "u-1", title: null, mechanic: null,
      spec: JSON.stringify(schema.emptyDesign()), ledger: "{}", phase: "wait",
      language: null, notes: "[]", createdAt: index, updatedAt: index,
    });
  }
  const response = await call(env, "/api/designs", "POST", {});
  assert.equal(response.status, 422);
  assert.equal((await bodyJson(response)).error, "too_many_projects");
});

test("deleting a project keeps the builds a published artifact points at", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  const created = await bodyJson(await call(env, "/api/designs", "POST", {}));
  const designId = created.design.id;
  db.builds.push(
    { id: "b-frozen", designId, status: "tested", createdAt: 1 },
    { id: "b-loose", designId, status: "tested", createdAt: 2 },
  );
  db.artifacts.push({ id: "a-1", buildId: "b-frozen" });

  await call(env, `/api/designs/${designId}`, "DELETE");
  assert.deepEqual(db.builds.map((row) => row.id), ["b-frozen"], "the published build survives");
});

test("a project can be renamed without losing the design", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  const created = await bodyJson(await call(env, "/api/designs", "POST", {}));
  await call(env, `/api/designs/${created.design.id}`, "PUT", { ...DRAFT(), title: "贪吃蛇" });
  const opened = await bodyJson(await call(env, `/api/designs/${created.design.id}`));
  assert.equal(opened.design.title, "贪吃蛇");
  assert.equal(opened.design.spec.rules.mechanicKind, "grid-deduction", "the spec is kept");
  assert.equal(opened.design.ledger.fields.mechanic.state, "proposed");
});

test("the title falls back to the stored one when a save omits it", async () => {
  const db = fakeDb();
  const env = envWith({ db });
  const created = await bodyJson(await call(env, "/api/designs", "POST", { title: "Snake" }));
  await call(env, `/api/designs/${created.design.id}`, "PUT", DRAFT());
  const opened = await bodyJson(await call(env, `/api/designs/${created.design.id}`));
  assert.equal(opened.design.title, "Snake");
});


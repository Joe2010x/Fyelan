const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const schema = require("../promptplay/schema.js");
const generate = require("../promptplay/generate.js");
const contract = require("../promptplay/contract.js");
const buildModule = require("../promptplay/build.js");
const mountSmoke = require("../promptplay/mountsmoke.js");
const recipes = require("../promptplay/recipes.js");
const compileModule = import("../src/design-compile.js");

/** A D1-ish recorder: enough for INSERT OR IGNORE + bind().run() and an owned-project lookup. */
function fakeDb() {
  const rows = [];
  const failures = [];
  const designs = new Map([["d-1", { id: "d-1", userId: "user-1" }]]);
  // The refinement chain (D57) reads parent builds by id; tests seed this map.
  const builds = new Map();
  return {
    rows,
    failures,
    designs,
    builds,
    prepare(sql) {
      return {
        sql,
        args: null,
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() {
          if (/FROM designs/.test(String(this.sql))) return designs.get(this.args[0]) || null;
          if (/FROM builds WHERE id = \?/.test(String(this.sql))) {
            const row = builds.get(this.args[0]);
            return row && row.userId === this.args[1] ? row : null;
          }
          return null;
        },
        async run() {
          // Failed-compile telemetry (0014) is recorded separately from builds.
          if (/INSERT INTO compile_failures/.test(String(this.sql))) {
            failures.push({ sql: this.sql, args: this.args });
            return { success: true };
          }
          rows.push({ sql: this.sql, args: this.args });
          return { success: true };
        },
      };
    },
  };
}

function request(spec, { body = null } = {}) {
  return new Request("https://fyelan.com/api/design/compile", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === null ? JSON.stringify({ spec }) : body,
  });
}

/** Validate a wrapped module locally, exactly as the sandbox's /validate will. */
async function localValidate({ source, manifest }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fyelan-compile-"));
  const file = path.join(dir, `engine-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`);
  try {
    fs.writeFileSync(file, source, { mode: 0o600 });
    const mod = await import(`${pathToFileURL(file).href}?v=${Date.now()}`);
    const check = generate.validatePackage({ manifest: mod.manifest, engine: mod });
    if (!check.ok) return { ok: false, errors: check.errors };
    // Mirror the sandbox's mount smoke (D59): a per-frame DOM rebuild is rejected just as there.
    const smoke = mountSmoke.run(mod, mod.manifest);
    if (!smoke.ok) return { ok: false, errors: smoke.errors };
    const played = contract.replayCompiled(mod);
    return {
      ok: true,
      errors: [],
      hash: await buildModule.sha256(JSON.stringify(played.state)),
      summary: mod.summary(played.state),
      frames: played.frames,
      mount: smoke.stats,
      cellVerbs: played.cellVerbs === true,
      state: played.state,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function envWith(overrides = {}) {
  return {
    DB: fakeDb(),
    getSession: async () => ({ user: { id: "user-1" } }),
    ...overrides,
  };
}

test("compile: the model's engine body is wrapped, validated, stored and returned", async () => {
  const { handleDesignCompile } = await compileModule;
  const env = envWith({
    compileEngine: async ({ system }) => {
      assert.match(system, /ENGINE CONTRACT/);
      return contract.REFERENCE_ENGINE;
    },
    validateEngine: localValidate,
  });

  const response = await handleDesignCompile(request(schema.sampleDesign()), env);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.status, "tested");
  assert.equal(body.engineKind, "compiled");
  assert.match(body.engineSource, /Compiled by Fyelan/);
  assert.match(body.engineSource, /function createState\(/);
  assert.equal(body.report.engineKind, "compiled");
  assert.equal(body.report.replay.script, "compiled-v1");
  assert.equal(typeof body.report.replay.hash, "string");
  assert.equal(body.report.compile.attempts.length, 1);
  assert.ok(body.report.mount && body.report.mount.stopped === true, "the mount-smoke stats reach the report");
  assert.equal(typeof body.report.cellVerbs, "boolean", "the report says whether the cell verbs ran in the replay");
  assert.equal(env.DB.rows.length, 1, "the build is stored");
  assert.equal(env.DB.rows[0].args[0], body.buildId);
  assert.equal(env.DB.rows[0].args[9], "tested");
});

test("compile: a contract failure is repaired with the previous source and the errors", async () => {
  const { handleDesignCompile } = await compileModule;
  const seen = [];
  const env = envWith({
    compileEngine: async ({ attempt, previous, errors }) => {
      seen.push({ attempt, previous, errors: errors.slice() });
      if (attempt === 1) return "function createState() { return {}; }";
      return contract.REFERENCE_ENGINE;
    },
    validateEngine: localValidate,
  });

  const response = await handleDesignCompile(request(schema.sampleDesign()), env);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  assert.equal(body.report.compile.attempts.length, 2);
  assert.ok(body.report.compile.attempts[0].error || body.report.compile.attempts[0].errors.length > 0);
  assert.equal(seen[1].attempt, 2);
  assert.match(seen[1].previous, /function createState/);
  assert.ok(seen[1].errors.length > 0, "the missing verbs are the repair context");
});

test("compile: a refinement carries the base source, instruction and notes and stores a child build", async () => {
  const { handleDesignCompile } = await compileModule;
  const spec = schema.sampleDesign();
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const baseSource = contract.wrapEngineSource({ manifest, config, body: contract.REFERENCE_ENGINE });
  const seen = [];
  const env = envWith({
    compileEngine: async (ctx) => {
      seen.push(ctx);
      return contract.REFERENCE_ENGINE;
    },
    validateEngine: localValidate,
  });

  const response = await handleDesignCompile(request(null, {
    body: JSON.stringify({
      spec,
      base: { source: baseSource, buildId: "b".repeat(64) },
      instruction: "make the tap add two points",
      notes: [{ file: "engine.js", line: 12, text: "the tap should be louder", snippet: "function tap" }],
    }),
  }), env);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  assert.equal(seen[0].baseSource, baseSource);
  assert.equal(seen[0].instruction, "make the tap add two points");
  assert.deepEqual(seen[0].notes, [
    { file: "engine.js", line: 12, text: "the tap should be louder", snippet: "function tap" },
  ]);
  assert.match(seen[0].system, /REFINEMENT/);
  assert.equal(body.report.compile.parentBuildId, "b".repeat(64));
  assert.equal(typeof body.report.compile.baseSourceHash, "string");
  assert.equal(env.DB.rows.length, 1);
});

test("compile: three failures return 422 and store no build — there is no fallback", async () => {

  const { handleDesignCompile } = await compileModule;
  const env = envWith({
    EVROC_CODEGEN_MAX_ATTEMPTS: "3",
    compileEngine: async () => "function createState() { return {}; }",
    validateEngine: localValidate,
  });

  const response = await handleDesignCompile(request(schema.sampleDesign()), env);
  const body = await response.json();
  assert.equal(response.status, 422);
  assert.equal(body.error, "compile_failed");
  assert.equal(body.attempts.length, 3);
  assert.equal(env.DB.rows.length, 0, "a failed compile is not a build");
  assert.equal(body.engineSource, undefined, "no source is handed to the page");
  assert.equal(body.manifest, undefined);
});

test("compile: a non-deterministic engine fails validation instead of being mounted", async () => {
  const { handleDesignCompile } = await compileModule;
  const broken = contract.REFERENCE_ENGINE.replace(
    "function start(state) {\n  return { ...state, phase: \"running\" };\n}",
    "function start(state) {\n  return { ...state, phase: \"running\", noise: Math.random() };\n}",
  );
  const env = envWith({
    compileEngine: async () => broken,
    validateEngine: localValidate,
  });

  const response = await handleDesignCompile(request(schema.sampleDesign()), env);
  const body = await response.json();
  assert.equal(response.status, 422);
  assert.equal(body.error, "compile_failed");
  assert.ok(
    body.errors.some((line) => /deterministic/i.test(line)),
    `the reason is explicit: ${body.errors.join("; ")}`,
  );
});

test("compile: auth, body, spec and confirm gates are enforced before the model", async () => {
  const { handleDesignCompile } = await compileModule;

  const guest = await handleDesignCompile(request(schema.sampleDesign()), envWith({ getSession: async () => null }));
  assert.equal(guest.status, 401);

  const badJson = await handleDesignCompile(request(null, { body: "{" }), envWith());
  assert.equal(badJson.status, 400);

  const noSpec = await handleDesignCompile(request(null, { body: "{}" }), envWith());
  assert.equal(noSpec.status, 400);

  const badSpec = await handleDesignCompile(request({ ...schema.emptyDesign(), game: "no" }), envWith());
  assert.equal(badSpec.status, 400);

  const incomplete = schema.emptyDesign();
  let called = false;
  const unconfirmed = await handleDesignCompile(request(incomplete), envWith({
    compileEngine: async () => { called = true; return contract.REFERENCE_ENGINE; },
  }));
  assert.equal(unconfirmed.status, 422);
  assert.equal(called, false, "a not-confirmed design never reaches the model");

  const noDb = await handleDesignCompile(request(schema.sampleDesign()), { getSession: async () => ({ user: { id: "u" } }) });
  assert.equal(noDb.status, 503);
});

test("compile: a sandbox transport failure is 503 and never a baseline", async () => {
  const { handleDesignCompile } = await compileModule;
  const env = envWith({
    compileEngine: async () => contract.REFERENCE_ENGINE,
    validateEngine: async () => ({ ok: false, unavailable: true, errors: ["sandbox down"] }),
  });

  const response = await handleDesignCompile(request(schema.sampleDesign()), env);
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.error, "sandbox_unavailable");
  assert.equal(env.DB.rows.length, 0);
  assert.equal(body.engineSource, undefined);
});

test("compile: a model failure is 503 and never a baseline", async () => {
  const { handleDesignCompile } = await compileModule;
  const env = envWith({
    compileEngine: async () => { throw new Error("model down"); },
  });

  const response = await handleDesignCompile(request(schema.sampleDesign()), env);
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.error, "compile_unavailable");
  assert.equal(env.DB.rows.length, 0);
});

test("compile: a build remembers its project, and another user's project is refused", async () => {
  const { handleDesignCompile } = await compileModule;
  const engine = async () => contract.REFERENCE_ENGINE;

  const plain = await (await handleDesignCompile(
    request(schema.sampleDesign()),
    envWith({ compileEngine: engine, validateEngine: localValidate }),
  )).json();

  const scopedEnv = envWith({ compileEngine: engine, validateEngine: localValidate });
  const spec = schema.sampleDesign();
  const response = await handleDesignCompile(
    request(spec, { body: JSON.stringify({ spec, designId: "d-1" }) }),
    scopedEnv,
  );
  const scoped = await response.json();
  assert.equal(response.status, 200, JSON.stringify(scoped));
  assert.equal(scoped.designId, "d-1");
  assert.notEqual(scoped.buildId, plain.buildId, "the project scopes the content-addressed id");
  assert.equal(scopedEnv.DB.rows[0].args[11], "d-1", "the build stores its project");

  const denied = await handleDesignCompile(
    request(spec, { body: JSON.stringify({ spec, designId: "someone-else" }) }),
    envWith({ compileEngine: engine, validateEngine: localValidate }),
  );
  assert.equal(denied.status, 404, "a project that is not the caller's is a 404");
});

test("compile: the brief, the conversation and the restatement reach the compiler (D55)", async () => {
  const { handleDesignCompile } = await compileModule;
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = "grid-deduction";
  spec.brief.audience = "Commuters, solo, 5 minutes";
  spec.brief.assumptions = [{ text: "Played on a phone", about: "audience", confidence: 0.7 }];
  spec.brief.quotes = [{ text: "做个数独，在地铁上玩" }];
  const seen = [];
  const restated = [];
  const db = fakeDb();
  // The transcript lives with the project: the server reads it itself (D55).
  db.designs.set("d-1", {
    id: "d-1",
    userId: "user-1",
    transcript: JSON.stringify([{ role: "user", text: "做个数独，在地铁上玩" }, { role: "spark", text: "好，做多大？" }]),
  });
  const env = envWith({
    DB: db,
    restateEngine: async ({ acceptance }) => {
      restated.push(acceptance);
      return { text: JSON.stringify({ understood: true, goal: "A calm Sudoku", acceptanceIds: acceptance.map((e) => e.id) }) };
    },
    compileEngine: async (ctx) => {
      seen.push(ctx);
      return contract.REFERENCE_ENGINE;
    },
    validateEngine: localValidate,
  });

  const response = await handleDesignCompile(
    request(spec, { body: JSON.stringify({ spec, designId: "d-1", changes: ["cell.px 36→30"] }) }),
    env,
  );
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);

  // The restatement call saw the acceptance criteria and the conversation; the compiler saw the
  // brief, the conversation, the changes and what the restatement understood.
  assert.ok(restated[0].some((entry) => entry.id === "bounds"));
  assert.match(seen[0].brief, /Audience: Commuters/);
  assert.match(seen[0].brief, /3×3 boxes are separated by a thicker border/);
  assert.match(seen[0].brief, /\[board\] Board: grid × 9/);
  assert.equal(seen[0].conversation[0].text, "做个数独，在地铁上玩");
  assert.deepEqual(seen[0].changes, ["cell.px 36→30"]);
  assert.equal(seen[0].understanding.goal, "A calm Sudoku");
  assert.match(seen[0].user, /DESIGN BRIEF/);
  assert.match(seen[0].system, /design's base information/);
  assert.match(seen[0].system, /config\.look/);
  // The build report records what was understood and what scale it compiled against.
  assert.equal(body.report.compile.restatement.understood, true);
  assert.deepEqual(body.report.compile.changes, ["cell.px 36→30"]);
  assert.equal(body.report.compile.base.cell.px, 36);
  assert.equal(body.report.compile.base.group.cols, 3);
});

/** The acceptance ids a complete sample design derives — used by the fake restatements above. */
function briefAcceptanceIds(spec) {
  return require("../promptplay/brief.js").acceptanceFor(spec).map((entry) => entry.id);
}

test("compile: the restatement gate refuses to guess — 409 needs_clarification, no build (D55)", async () => {
  const { handleDesignCompile } = await compileModule;
  const spec = schema.sampleDesign();
  let compiled = 0;
  const asking = envWith({
    restateEngine: async () => ({
      text: JSON.stringify({
        understood: false,
        questions: [{ text: "How big should the cells be?", about: "brief.base.cell" }],
        conflicts: [],
      }),
    }),
    compileEngine: async () => { compiled += 1; return contract.REFERENCE_ENGINE; },
    validateEngine: localValidate,
  });

  const response = await handleDesignCompile(request(spec), asking);
  const body = await response.json();
  assert.equal(response.status, 409);
  assert.equal(body.error, "needs_clarification");
  assert.equal(body.questions[0].text, "How big should the cells be?");
  assert.equal(body.questions[0].about, "brief.base.cell");
  assert.equal(compiled, 0, "no code is written when the compiler does not understand");
  assert.equal(asking.DB.rows.length, 0, "and no build is stored");

  // A restatement that understood but skipped an acceptance criterion is refused too.
  const partial = envWith({
    restateEngine: async () => ({ text: JSON.stringify({ understood: true, acceptanceIds: ["board"] }) }),
    compileEngine: async () => { compiled += 1; return contract.REFERENCE_ENGINE; },
    validateEngine: localValidate,
  });
  const missing = await handleDesignCompile(request(spec), partial);
  const missingBody = await missing.json();
  assert.equal(missing.status, 409);
  assert.equal(missingBody.error, "needs_clarification");
  assert.equal(missingBody.reason, "acceptance_missing");
  assert.ok(missingBody.missing.includes("bounds"));
  assert.equal(compiled, 0);
  assert.equal(partial.DB.rows.length, 0);

  // A conflict is a question too.
  const conflicting = envWith({
    restateEngine: async () => ({
      text: JSON.stringify({
        understood: true,
        acceptanceIds: briefAcceptanceIds(spec),
        conflicts: [{ text: "win and lose contradict", about: "winlose" }],
      }),
    }),
    compileEngine: async () => { compiled += 1; return contract.REFERENCE_ENGINE; },
    validateEngine: localValidate,
  });
  const conflict = await handleDesignCompile(request(spec), conflicting);
  assert.equal(conflict.status, 409);
  assert.equal(compiled, 0);
});

test("compile: an unavailable restatement is skipped, never fatal — the compiler still runs (D55)", async () => {
  const { handleDesignCompile } = await compileModule;
  const env = envWith({
    restateEngine: async () => { throw new Error("model down"); },
    compileEngine: async () => contract.REFERENCE_ENGINE,
    validateEngine: localValidate,
  });
  const response = await handleDesignCompile(request(schema.sampleDesign()), env);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  assert.equal(body.report.compile.restatement.skipped, true);
  assert.equal(body.report.compile.restatement.reason, "model down");
});

test("contract: restatement parsing is tolerant and the verdict checks acceptance coverage (D55)", () => {
  const parsed = contract.parseRestatement('```json\n{"understood":true,"acceptanceIds":["board"]}\n```');
  assert.equal(parsed.understood, true);
  assert.deepEqual(parsed.acceptanceIds, ["board"]);
  const asking = contract.parseRestatement('Here: {"understood": false, "questions": [{"text": "how big?", "about": "brief.base"}]}');
  assert.equal(asking.understood, false);
  assert.equal(asking.questions[0].text, "how big?");
  assert.equal(contract.parseRestatement("not json"), null);
  assert.equal(contract.checkRestatement(null, []).reason, "unreadable");
  assert.equal(contract.checkRestatement(parsed, [{ id: "board" }, { id: "bounds" }]).missing[0], "bounds");
  assert.equal(contract.checkRestatement(parsed, [{ id: "board" }]).ok, true);

  // The conversation passed to the compiler is bounded: a few entries, a character budget.
  const bounded = contract.boundConversation(
    Array.from({ length: 60 }, (_, i) => ({ role: i % 2 ? "user" : "spark", text: "x".repeat(900) })),
    5,
    1200,
  );
  assert.ok(bounded.length <= 5);
  assert.ok(bounded.reduce((sum, entry) => sum + entry.text.length, 0) <= 1200);
});

test("contract: the compiler keeps the newest conversation lines and can diff two specs (D57)", () => {
  const lines = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? "user" : "spark", text: `line-${i}` }));
  const bounded = contract.boundConversation(lines, 3, 12000);
  assert.deepEqual(bounded.map((entry) => entry.text), ["line-37", "line-38", "line-39"], "the newest lines survive, in order");
  const tight = contract.boundConversation(lines, 40, 40);
  assert.equal(tight[tight.length - 1].text, "line-39", "a tight budget still keeps the last message");

  const before = { rules: { goal: { target: 5 } }, meta: { name: "A" } };
  const after = { rules: { goal: { target: 8 } }, meta: { name: "A" }, brief: { base: { cell: { px: 30 } } } };
  const diff = contract.diffSpec(before, after);
  assert.ok(diff.includes("rules.goal.target: 5 → 8"));
  assert.ok(diff.includes("brief.base.cell.px: — → 30"));
  assert.equal(diff.some((line) => line.startsWith("meta.name")), false, "unchanged leaves are not listed");
});

test("contract: restatement uncertainties are recorded without blocking the build (D58)", () => {
  const parsed = contract.parseRestatement(JSON.stringify({
    understood: true,
    goal: "Tap to score",
    assumptions: [],
    acceptanceIds: ["board"],
    uncertainties: [{ text: "The exact cell colour is a guess", about: "brief.base.colors" }],
  }));
  assert.equal(parsed.uncertainties[0].text, "The exact cell colour is a guess");
  assert.equal(parsed.uncertainties[0].about, "brief.base.colors");
  const verdict = contract.checkRestatement(parsed, [{ id: "board" }]);
  assert.equal(verdict.ok, true, "an uncertainty does not stop the build");
  const prompt = contract.buildRestatePrompt({ spec: schema.sampleDesign(), acceptance: [{ id: "board" }] });
  assert.match(prompt.system, /uncertainties/);
});

test("compile: a streamed request reports each stage and ends with the same result (D58)", async () => {
  const { handleDesignCompile } = await compileModule;
  const env = envWith({
    compileEngine: async () => contract.REFERENCE_ENGINE,
    validateEngine: localValidate,
  });
  const response = await handleDesignCompile(new Request("https://fyelan.com/api/design/compile", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify({ spec: schema.sampleDesign(), stream: true }),
  }), env);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /ndjson/);
  const text = await response.text();
  const events = text.trim().split("\n").map((line) => JSON.parse(line));
  const stages = events.map((event) => event.stage);
  assert.equal(stages[0], "started");
  assert.ok(stages.includes("restating"), `restating: ${stages.join(",")}`);
  assert.ok(stages.includes("codegen"));
  assert.ok(stages.includes("validating"));
  assert.ok(stages.includes("validated"));
  assert.ok(stages.includes("done"));
  const result = events[events.length - 1];
  assert.equal(result.stage, "result");
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  assert.match(result.body.engineSource, /Compiled by Fyelan/);
  assert.equal(env.DB.rows.length, 1, "the streamed compile still stores the build");
});

test("compile: the build loop plans, writes, self-reviews and repairs a failing review (D60)", async () => {
  const { handleDesignCompile } = await compileModule;
  const seen = [];
  let reviews = 0;
  const env = envWith({
    compileEngine: async (ctx) => { seen.push(ctx); return contract.REFERENCE_ENGINE; },
    planEngine: async () => JSON.stringify({
      layout: "one static 3×3 grid",
      state: "board",
      interactions: "tap",
      rendering: "text only",
      acceptancePlan: [],
      risks: [],
    }),
    reviewEngine: async () => {
      reviews += 1;
      if (reviews === 1) {
        return JSON.stringify({
          pass: false,
          findings: [{ severity: "block", acceptanceId: "board", issue: "the clock never paints", fix: "paint the score each frame" }],
        });
      }
      return JSON.stringify({ pass: true, findings: [] });
    },
    validateEngine: localValidate,
  });

  const response = await handleDesignCompile(request(schema.sampleDesign()), env);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(seen.length, 2, "the failing review sent the engine back to the writer");
  assert.match(seen[0].plan.layout, /static 3×3 grid/);
  assert.match(seen[0].buildNotes, /place\(state, digit\)/, "the Sudoku build notes travelled with the prompt");
  assert.ok(seen[1].errors.some((line) => /self-review \(board\): the clock never paints/.test(line)));
  assert.equal(reviews, 2);
  assert.equal(body.report.compile.review.pass, true);
  assert.equal(body.report.compile.plan.layout, "one static 3×3 grid");
  assert.equal(body.trace.review.pass, true);
});

test("compile: a block finding repairs even when the review says pass:true, and the review sees config (D60)", async () => {
  const { handleDesignCompile } = await compileModule;
  const seenReviews = [];
  let reviews = 0;
  const env = envWith({
    compileEngine: async () => contract.REFERENCE_ENGINE,
    reviewEngine: async (ctx) => {
      reviews += 1;
      seenReviews.push(ctx);
      if (reviews === 1) {
        // The real D60 failure: the model named the user's requirement but marked it `warn` and
        // still answered pass:true, so the old gate accepted the build with the defect.
        return JSON.stringify({
          pass: true,
          findings: [{ severity: "block", acceptanceId: "", issue: "the digit pad is permanently visible", fix: "show a popover under the selected cell" }],
        });
      }
      return JSON.stringify({ pass: true, findings: [] });
    },
    validateEngine: localValidate,
  });
  const response = await handleDesignCompile(request(schema.sampleDesign()), env);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(reviews, 2, "the block finding sent the engine back even with pass:true");
  assert.ok(seenReviews[0].config && seenReviews[0].config.look, "the review receives the server-generated config");
  assert.ok(seenReviews[0].manifest && seenReviews[0].manifest.mechanic, "the review receives the manifest");
  assert.equal(body.report.compile.review.pass, true);
});

test("compile: a blocking review on the last attempt fails the build and stores nothing (D60)", async () => {
  const { handleDesignCompile } = await compileModule;
  let reviews = 0;
  const env = envWith({
    EVROC_CODEGEN_MAX_ATTEMPTS: "3",
    compileEngine: async () => contract.REFERENCE_ENGINE,
    reviewEngine: async () => {
      reviews += 1;
      return JSON.stringify({
        pass: false,
        findings: [{ severity: "block", acceptanceId: "bounds", issue: "the clock never ends the match", fix: "read config.maxSeconds" }],
      });
    },
    validateEngine: localValidate,
  });
  const response = await handleDesignCompile(request(schema.sampleDesign()), env);
  const body = await response.json();
  assert.equal(response.status, 422, JSON.stringify(body));
  assert.equal(body.error, "compile_failed");
  assert.equal(reviews, 3, "all three attempts ran");
  assert.ok(body.errors.some((line) => /self-review \(bounds\): the clock never ends the match/.test(line)));
  assert.equal(body.code, "review_blocked", "the 422 carries the failure code");
  assert.equal(env.DB.rows.length, 0, "a known-failing build is never stored as tested");
  assert.equal(env.DB.failures.length, 1, "the failure is persisted for inspection (0014)");
  assert.equal(env.DB.failures[0].args[4], "review_blocked");
});

test("compile: a truncated model answer is a model_output_truncated error and is recorded (D61)", async () => {
  const { handleDesignCompile } = await compileModule;
  const env = envWith({
    EVROC_CODEGEN_MAX_ATTEMPTS: "3",
    compileEngine: async () => ({
      text: "function createState() { return {}; }",
      model: "m-1",
      finishReason: "length",
      usage: { completionTokens: 16000, reasoningTokens: 9000 },
    }),
    validateEngine: localValidate,
  });
  const response = await handleDesignCompile(request(schema.sampleDesign()), env);
  const body = await response.json();
  assert.equal(response.status, 422);
  assert.equal(body.code, "model_output_truncated");
  assert.equal(body.attempts.length, 3);
  assert.ok(body.attempts.every((entry) => entry.code === "model_output_truncated"));
  assert.match(body.errors[0], /cut off at the token limit.*maxTokens/);
  assert.equal(env.DB.failures.length, 1, "the failure is persisted");
  const args = env.DB.failures[0].args;
  assert.equal(args[4], "model_output_truncated");
  const trace = JSON.parse(args[7]);
  assert.equal(trace.attempts[0].finishReason, "length");
  assert.equal(trace.attempts[0].usage.completionTokens, 16000);
});

test("compile: the default attempt budget is 4 and EVROC_CODEGEN_MAX_ATTEMPTS tunes it (D62)", async () => {
  const { handleDesignCompile } = await compileModule;
  let calls = 0;
  const env = envWith({
    compileEngine: async () => { calls += 1; return "function createState() { return {}; }"; },
    validateEngine: localValidate,
  });
  const response = await handleDesignCompile(request(schema.sampleDesign()), env);
  const body = await response.json();
  assert.equal(response.status, 422);
  assert.equal(body.code, "contract_missing_function");
  assert.equal(calls, 4, "four attempts by default");
  assert.equal(body.attempts.length, 4);
});

test("compile: a sandbox failure carries its code/failures into the response and the failure row (D61)", async () => {
  const { handleDesignCompile } = await compileModule;
  const message = "place(state, 1) threw: Cannot read properties of null (reading 'slice') (engine line 12: \"const board = state.board.slice();\")";
  const env = envWith({
    compileEngine: async () => contract.REFERENCE_ENGINE,
    validateEngine: async () => ({
      ok: false,
      errors: [`replay: ${message}`],
      codes: ["replay_failed"],
      failures: [{ code: "replay_failed", message, verb: "place", line: 12, snippet: "const board = state.board.slice();" }],
    }),
  });
  const response = await handleDesignCompile(request(schema.sampleDesign()), env);
  const body = await response.json();
  assert.equal(response.status, 422);
  assert.equal(body.code, "replay_failed");
  assert.equal(body.attempts[0].code, "replay_failed");
  assert.equal(body.attempts[0].failures[0].verb, "place");
  assert.equal(body.attempts[0].failures[0].line, 12);
  assert.equal(env.DB.failures.length, 1);
  assert.equal(env.DB.failures[0].args[4], "replay_failed");
});

test("compile: EVROC_CODEGEN_LOOP=off keeps the original restate → write → validate loop (D60)", async () => {
  const { handleDesignCompile } = await compileModule;
  let planned = 0;
  let reviewed = 0;
  const env = envWith({
    EVROC_CODEGEN_LOOP: "off",
    compileEngine: async () => contract.REFERENCE_ENGINE,
    planEngine: async () => { planned += 1; return "{}"; },
    reviewEngine: async () => { reviewed += 1; return "{}"; },
    validateEngine: localValidate,
  });
  const response = await handleDesignCompile(request(schema.sampleDesign()), env);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(planned, 0, "no plan call");
  assert.equal(reviewed, 0, "no review call");
  assert.equal(body.report.compile.plan, null);
  assert.equal(body.report.compile.review, null);
});

test("compile: the build keeps the prompt, the model's thinking and the restatement trace (D57/D58)", async () => {
  const { handleDesignCompile } = await compileModule;
  const briefModule = require("../promptplay/brief.js");
  const spec = schema.sampleDesign();
  const acceptanceIds = briefModule.acceptanceFor(spec).map((entry) => entry.id);
  const env = envWith({
    compileEngine: async () => ({
      text: contract.REFERENCE_ENGINE,
      model: "code-1",
      reasoning: "I planned the grid, the clock and the pad before writing.",
    }),
    restateEngine: async () => ({
      text: JSON.stringify({
        understood: true,
        goal: "Tap a 3×3 board to score before the clock runs out.",
        rules: ["tap scores one point"],
        nonGoals: [],
        assumptions: [],
        acceptanceIds,
      }),
      reasoning: "Read the brief and the acceptance list.",
    }),
    validateEngine: localValidate,
  });

  const response = await handleDesignCompile(request(spec), env);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.match(body.trace.promptSystem, /ENGINE CONTRACT/, "the system prompt travels with the build");
  assert.match(body.trace.promptUser, /"spec"/, "the user prompt too");
  assert.equal(body.trace.attempts[0].thinking, "I planned the grid, the clock and the pad before writing.");
  assert.equal(body.trace.attempts[0].raw, contract.REFERENCE_ENGINE);
  assert.equal(body.trace.restatement.goal, "Tap a 3×3 board to score before the clock runs out.");
  assert.equal(body.trace.restateThinking, "Read the brief and the acceptance list.");
  assert.match(body.trace.restateRaw, /"understood":true/, "the raw restatement answer is kept for diagnosis");

  const stored = env.DB.rows[0].args;
  assert.match(stored[12], /ENGINE CONTRACT/, "prompt_system is stored");
  assert.match(stored[13], /"spec"/, "prompt_user is stored");
  const trace = JSON.parse(stored[14]);
  assert.equal(trace.attempts[0].thinking, "I planned the grid, the clock and the pad before writing.");
  assert.equal(trace.restatement.goal, "Tap a 3×3 board to score before the clock runs out.");
  assert.equal(trace.instruction, "");
});

test("compile: a refinement carries the parent chain's earlier asks and the spec diff (D57)", async () => {
  const { handleDesignCompile } = await compileModule;
  const spec = schema.sampleDesign();
  spec.brief.base = { cell: { px: 30 } };
  const parentSpec = schema.sampleDesign();
  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const baseSource = contract.wrapEngineSource({ manifest, config, body: contract.REFERENCE_ENGINE });
  const env = envWith({
    compileEngine: async () => contract.REFERENCE_ENGINE,
    validateEngine: localValidate,
  });
  env.DB.builds.set("parent-1", {
    id: "parent-1",
    userId: "user-1",
    spec: JSON.stringify(parentSpec),
    testReport: JSON.stringify({
      compile: {
        instruction: "make the cells a bit smaller",
        changes: [],
        parentBuildId: null,
        restatement: { goal: "tap a board" },
      },
    }),
  });
  const seen = [];
  env.compileEngine = async (ctx) => {
    seen.push(ctx);
    return contract.REFERENCE_ENGINE;
  };

  const response = await handleDesignCompile(request(null, {
    body: JSON.stringify({
      spec,
      base: { source: baseSource, buildId: "parent-1" },
      instruction: "even smaller, please",
    }),
  }), env);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));

  assert.deepEqual(seen[0].previousRevisions, [{ instruction: "make the cells a bit smaller", notes: [], changes: [] }]);
  assert.ok(
    seen[0].specChanges.some((line) => /brief\.base\.cell\.px: — → 30/.test(line)),
    `the spec diff names what changed: ${seen[0].specChanges.join("; ")}`,
  );
  const sent = JSON.parse(seen[0].user);
  assert.equal(sent.previousRevisions[0].instruction, "make the cells a bit smaller");
  assert.ok(sent.specChanges.length > 0, "the codegen prompt carries the diff");
  assert.equal(body.report.compile.instruction, "even smaller, please");
  assert.ok(body.report.compile.changes.some((line) => /brief\.base\.cell\.px/.test(line)));
  assert.deepEqual(body.trace.previousRevisions, seen[0].previousRevisions);
});


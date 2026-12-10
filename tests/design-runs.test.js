const test = require("node:test");
const assert = require("node:assert/strict");
const { handleDesignRuns } = require("../src/design-runs.js");

/**
 * The run endpoint (D49): the Worker looks up a published artifact's emitted source and forwards it
 * to the sandbox with the shared token. The Worker never evals — these tests use a fake sandbox and
 * assert exactly what is sent, and that every failure mode is a status, not a crash.
 */

const ARTIFACT = "a".repeat(64);
const BUILD = "b".repeat(64);

function fakeDb() {
  const artifacts = new Map([[ARTIFACT, { artifactId: ARTIFACT, buildId: BUILD }]]);
  const builds = new Map([[BUILD, { engineSource: "export const manifest = { id: \"x\" };" }]]);
  return {
    artifacts,
    builds,
    prepare(sql) {
      const statement = String(sql);
      return {
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() {
          if (/JOIN builds/.test(statement)) {
            const artifact = artifacts.get(this.args[0]);
            if (!artifact) return null;
            const build = builds.get(artifact.buildId);
            return build
              ? {
                  artifactId: artifact.artifactId,
                  buildId: artifact.buildId,
                  engineSource: build.engineSource,
                  testReport: build.testReport,
                }
              : null;
          }
          return null;
        },
      };
    },
  };
}

function envWith({ db = fakeDb(), authed = true, sandbox = true } = {}) {
  return {
    DB: db,
    getSession: async () => (authed ? { user: { id: "u-1" } } : null),
    ...(sandbox ? { SANDBOX_URL: "https://sandbox.test/run", SANDBOX_TOKEN: "test-secret" } : {}),
  };
}

function request(body, method = "POST") {
  return new Request("https://fyelan.test/api/runs", {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const url = new URL("https://fyelan.test/api/runs");
const bodyJson = async (response) => JSON.parse(await response.text());

async function withFetch(handler, run) {
  const original = global.fetch;
  const calls = [];
  global.fetch = async (target, init) => {
    calls.push({ target: String(target), init: init || {} });
    return handler(target, init);
  };
  try {
    const response = await run();
    return { response, calls };
  } finally {
    global.fetch = original;
  }
}

const okSandbox = () => ({
  ok: true,
  status: 200,
  json: async () => ({ ok: true, result: { mechanic: "sliding-blocks", hash: "h", frames: 10 }, durationMs: 12 }),
});

test("running without a session is refused", async () => {
  const response = await handleDesignRuns(request({ artifactId: ARTIFACT }), envWith({ authed: false }), url);
  assert.equal(response.status, 401);
});

test("the method must be POST; the body must name an artifact", async () => {
  const env = envWith();
  assert.equal((await handleDesignRuns(request(undefined, "GET"), env, url)).status, 405);
  assert.equal((await handleDesignRuns(request({}), env, url)).status, 400);
  assert.equal((await handleDesignRuns(request({ artifactId: "nope" }), env, url)).status, 404);
});

test("a deployment without a sandbox says so instead of pretending", async () => {
  const response = await handleDesignRuns(request({ artifactId: ARTIFACT }), envWith({ sandbox: false }), url);
  assert.equal(response.status, 503);
  assert.equal((await bodyJson(response)).error, "sandbox_unavailable");
});

test("a run forwards the artifact source and seed to the sandbox with the token", async () => {
  const { response, calls } = await withFetch(okSandbox, () =>
    handleDesignRuns(request({ artifactId: ARTIFACT, seed: 11 }), envWith(), url),
  );
  assert.equal(response.status, 200);
  const body = await bodyJson(response);
  assert.equal(body.ok, true);
  assert.equal(body.artifactId, ARTIFACT);
  assert.equal(body.buildId, BUILD);
  assert.equal(body.seed, 11);
  assert.equal(body.result.hash, "h");

  assert.equal(calls.length, 1);
  assert.equal(calls[0].target, "https://sandbox.test/run");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.authorization, "Bearer test-secret");
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.source, "export const manifest = { id: \"x\" };");
  assert.equal(sent.seed, 11);
});

test("a compiled build forwards the compiled-v1 script so its hash can match", async () => {
  const db = fakeDb();
  db.builds.get(BUILD).testReport = JSON.stringify({ replay: { script: "compiled-v1", hash: "h" } });
  const { response, calls } = await withFetch(okSandbox, () =>
    handleDesignRuns(request({ artifactId: ARTIFACT }), envWith({ db }), url),
  );
  assert.equal(response.status, 200);
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.script, "compiled-v1");
});

test("a sandbox error is a 502, and an abort is a 504", async () => {
  const failed = await withFetch(
    () => ({ ok: false, status: 422, json: async () => ({ ok: false, error: "engine_failed" }) }),
    () => handleDesignRuns(request({ artifactId: ARTIFACT }), envWith(), url),
  );
  assert.equal(failed.response.status, 502);
  assert.equal((await bodyJson(failed.response)).error, "sandbox_failed");

  const aborted = await withFetch(
    () => Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
    () => handleDesignRuns(request({ artifactId: ARTIFACT }), envWith(), url),
  );
  assert.equal(aborted.response.status, 504);
  assert.equal((await bodyJson(aborted.response)).error, "sandbox_timeout");

  const unreachable = await withFetch(
    () => Promise.reject(new Error("connection refused")),
    () => handleDesignRuns(request({ artifactId: ARTIFACT }), envWith(), url),
  );
  assert.equal(unreachable.response.status, 502);
  assert.equal((await bodyJson(unreachable.response)).error, "sandbox_unreachable");
});

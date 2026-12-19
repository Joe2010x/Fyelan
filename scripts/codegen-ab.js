#!/usr/bin/env node
/**
 * Live A/B of the codegen loop (D63): one design compiled twice through the real
 * `handleDesignCompile` — the default plan → write → validate → review → repair loop and
 * `EVROC_CODEGEN_LOOP=off` (restate → write → validate) — against the real model and sandbox.
 *
 *   npm run ab:codegen                          # sample Sudoku design, both arms
 *   npm run ab:codegen -- --attempts 2          # pin EVROC_CODEGEN_MAX_ATTEMPTS for both arms
 *   npm run ab:codegen -- --spec design.json    # a saved spec instead of the sample design
 *   npm run ab:codegen -- --out C:\temp\ab      # where the engines and summary.json are written
 *
 * `.dev.vars` supplies the model key and the sandbox token; their values are never printed. The
 * compile runs against an in-memory DB stub, so nothing is stored in D1 (`builds` neither gets a
 * build nor `compile_failures` a row) — the point is the comparison, not a library entry.
 * `summary.json` holds both arms' metrics: attempts, codes, findings, mount stats, tokens, time.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

/** Read `.dev.vars` (KEY=VALUE lines) without ever logging a value. */
function readDevVars(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return {};
  }
  const vars = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const index = trimmed.indexOf("=");
    if (index === -1) continue;
    vars[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
  }
  return vars;
}

/** An in-memory D1 stand-in: the compile only needs `.run()` to succeed and `.first()` to be empty. */
function memoryDb() {
  return {
    prepare(sql) {
      return {
        sql,
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() { return null; },
        async run() { return { success: true }; },
      };
    },
  };
}

/** The token totals of one arm: restatement + plan + every attempt's usage. */
function sumUsage(trace, attempts) {
  const total = { promptTokens: 0, completionTokens: 0, reasoningTokens: 0, totalTokens: 0 };
  const add = (usage) => {
    if (!usage || typeof usage !== "object") return;
    for (const key of Object.keys(total)) total[key] += Number(usage[key]) || 0;
  };
  if (trace) {
    add(trace.restateUsage);
    add(trace.planUsage);
  }
  for (const attempt of attempts) add(attempt && attempt.usage);
  return total;
}

/** The metrics a comparison needs, from the endpoint's own response body. */
function summarize(status, body, elapsedMs) {
  const report = body && body.report ? body.report : null;
  const compile = report && report.compile ? report.compile : null;
  const trace = body && body.trace ? body.trace : null;
  const attempts = compile && Array.isArray(compile.attempts)
    ? compile.attempts
    : (Array.isArray(body && body.attempts) ? body.attempts : []);
  const traceAttempts = trace && Array.isArray(trace.attempts) ? trace.attempts : [];
  const review = (compile && compile.review) || (trace && trace.review) || null;
  const findings = review && Array.isArray(review.findings) ? review.findings : [];
  return {
    status,
    ok: Boolean(body && body.ok === true),
    code: (body && body.code) || null,
    error: (body && body.error) || null,
    elapsedMs,
    contractVersion: compile ? compile.contractVersion : null,
    model: (compile && compile.model) || null,
    attemptCount: attempts.length,
    attempts: attempts.map((attempt) => ({
      attempt: attempt.attempt,
      code: attempt.code || null,
      errors: Array.isArray(attempt.errors) ? attempt.errors.slice(0, 6) : [],
      failureCodes: Array.isArray(attempt.failures) ? attempt.failures.map((entry) => entry.code) : [],
    })),
    review: review
      ? {
        pass: review.pass === true,
        findings: findings.map((finding) => ({
          severity: finding.severity || null,
          issue: String(finding.issue || "").slice(0, 200),
        })),
      }
      : null,
    mount: report && report.mount ? report.mount : null,
    cellVerbs: report ? report.cellVerbs === true : null,
    sourceBytes: body && typeof body.engineSource === "string" ? Buffer.byteLength(body.engineSource) : null,
    usage: sumUsage(trace, traceAttempts),
    errors: Array.isArray(body && body.errors) ? body.errors.slice(0, 8) : [],
  };
}

/** The two arms: the loop on (default) and off (one-shot restate → write → validate). */
const ARMS = [
  { name: "loop-on", loop: "on" },
  { name: "loop-off", loop: "off" },
];

function parseArgs(argv) {
  const options = { out: path.join(os.tmpdir(), "fyelan-codegen-ab"), attempts: null, spec: null, arms: "on,off" };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === "--out" && value) { options.out = path.resolve(value); index += 1; }
    else if (flag === "--attempts" && value) { options.attempts = Number(value); index += 1; }
    else if (flag === "--spec" && value) { options.spec = path.resolve(value); index += 1; }
    else if (flag === "--arms" && value) { options.arms = value; index += 1; }
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const vars = readDevVars(path.join(ROOT, ".dev.vars"));
  if (!vars.EVROC_LLM_API_KEY) {
    console.error("ab:codegen: EVROC_LLM_API_KEY is not set in .dev.vars — nothing to run.");
    process.exitCode = 1;
    return;
  }
  if (!(vars.SANDBOX_VALIDATE_URL || vars.SANDBOX_URL) || !vars.SANDBOX_TOKEN) {
    console.error("ab:codegen: SANDBOX_URL / SANDBOX_VALIDATE_URL and SANDBOX_TOKEN are needed in .dev.vars.");
    process.exitCode = 1;
    return;
  }
  const schema = require("../promptplay/schema.js");
  const generate = require("../promptplay/generate.js");
  const { handleDesignCompile } = await import("../src/design-compile.js");

  const spec = options.spec ? JSON.parse(fs.readFileSync(options.spec, "utf8")) : schema.sampleDesign();
  if (!spec.rules || !spec.rules.mechanicKind) spec.rules = { ...(spec.rules || {}), mechanicKind: "grid-deduction" };
  const shape = schema.validateShape(spec);
  if (!shape.ok || !generate.canGenerate(spec)) {
    console.error("ab:codegen: the spec is not a complete design (validateShape / canGenerate failed).");
    process.exitCode = 1;
    return;
  }

  fs.mkdirSync(options.out, { recursive: true });
  const wanted = options.arms.split(",").map((name) => name.trim()).filter(Boolean);
  const summary = {
    startedAt: new Date().toISOString(),
    mechanic: spec.rules.mechanicKind,
    name: spec.meta && spec.meta.name ? spec.meta.name : null,
    model: vars.EVROC_CODEGEN_MODEL || vars.EVROC_LLM_MODEL || null,
    maxAttempts: Number.isInteger(options.attempts) ? options.attempts : (Number(vars.EVROC_CODEGEN_MAX_ATTEMPTS) || 4),
    arms: {},
  };
  const writeSummary = () => fs.writeFileSync(path.join(options.out, "summary.json"), JSON.stringify(summary, null, 2));
  writeSummary();

  for (const arm of ARMS) {
    if (!wanted.includes(arm.loop)) continue;
    const env = {
      ...vars,
      DB: memoryDb(),
      getSession: async () => ({ user: { id: "ab-user" } }),
      EVROC_CODEGEN_LOOP: arm.loop,
    };
    if (Number.isInteger(options.attempts) && options.attempts > 0) env.EVROC_CODEGEN_MAX_ATTEMPTS = String(options.attempts);
    const request = new Request("https://fyelan.com/api/design/compile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ spec }),
    });
    const started = Date.now();
    let status = 0;
    let body = null;
    try {
      const response = await handleDesignCompile(request, env);
      status = response.status;
      body = await response.json();
    } catch (error) {
      body = { ok: false, error: "ab_crashed", errors: [String((error && error.stack) || error)] };
    }
    const elapsedMs = Date.now() - started;
    const metrics = summarize(status, body, elapsedMs);
    summary.arms[arm.name] = metrics;
    if (body && typeof body.engineSource === "string") {
      fs.writeFileSync(path.join(options.out, `${arm.name}.engine.mjs`), body.engineSource);
    }
    if (body && body.trace) {
      fs.writeFileSync(path.join(options.out, `${arm.name}.trace.json`), JSON.stringify(body.trace, null, 2));
    }
    writeSummary();
    console.log(JSON.stringify({
      arm: arm.name,
      ok: metrics.ok,
      status: metrics.status,
      code: metrics.code,
      attempts: metrics.attemptCount,
      attemptCodes: metrics.attempts.map((entry) => entry.code),
      reviewPass: metrics.review ? metrics.review.pass : null,
      findings: metrics.review ? metrics.review.findings.length : 0,
      mount: metrics.mount ? { nodes: metrics.mount.nodes, interactive: metrics.mount.interactive, stopped: metrics.mount.stopped } : null,
      cellVerbs: metrics.cellVerbs,
      totalTokens: metrics.usage.totalTokens,
      elapsedMs,
    }));
  }
  summary.finishedAt = new Date().toISOString();
  writeSummary();
  console.log(`ab:codegen: wrote ${path.join(options.out, "summary.json")}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error("ab:codegen failed:", String((error && error.stack) || error));
    process.exitCode = 1;
  });
}

module.exports = { readDevVars, memoryDb, summarize, sumUsage };



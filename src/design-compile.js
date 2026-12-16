/**
 * The compiled-engine endpoint (`/api/design/compile`, D51): a confirmed design → an engine the model
 * wrote, validated in the VM sandbox, stored as a build.
 *
 * This is the only generation path. The server builds `manifest`/`config`/`ui` deterministically and
 * asks the model for the engine **body** only; it wraps the body with the trusted metadata, runs it
 * through the sandbox (`validatePackage` + canonical replay), and repairs once or twice on a failure.
 * If it cannot produce a passing engine, it returns the errors — it never falls back to a template.
 *
 * `POST /api/design/compile { spec }` → `{ ok, buildId, status, manifest, ui, engineSource, report }`
 * `env.compileEngine` and `env.validateEngine` are injection seams for tests; production uses the
 * evroc code model and the sandbox service. The key never reaches the browser.
 */
import { createAuth } from "./auth.js";
import schema from "../promptplay/schema.js";
import generate from "../promptplay/generate.js";
import contract from "../promptplay/contract.js";
import brief from "../promptplay/brief.js";
import recipes from "../promptplay/recipes.js";
import buildModule from "../promptplay/build.js";
import { complete } from "./design-llm.js";
import { cleanTranscript } from "./design-draft.js";
import errcodes from "../promptplay/errcodes.js";

const E = errcodes.CODES;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_SOURCE_BYTES = 512 * 1024;
const DEFAULT_MAX_ATTEMPTS = 4;
const SANDBOX_TIMEOUT_MS = 20_000;
// Token/size budgets (measured on evroc gpt-oss-120b, 2026-12-16): the gateway ignores
// `enable_thinking:false` for this model, so reasoning competes with the answer; codegen gets
// room for both and the helper JSON calls ask for `reasoning_effort: "low"`.
const CODEGEN_DEFAULT_MAX_TOKENS = 16_000;
const CODEGEN_DEFAULT_TIMEOUT_MS = 180_000;
const HELPER_DEFAULT_MAX_TOKENS = 2_000;
const HELPER_RETRY_MAX_TOKENS = 4_000;
const HELPER_TIMEOUT_MS = 60_000;
const HELPER_REASONING_EFFORT = "low";
// Bounds for the stored trace (D57/D58): big enough to study a bad build, small enough that one
// row cannot grow without limit.
const MAX_PROMPT_SYSTEM = 48_000;
const MAX_PROMPT_USER = 200_000;
const MAX_TRACE_RAW = 128_000;
const MAX_TRACE_THINKING = 16_000;
const MAX_REVISIONS = 10;

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

/** Verify the session (the design/build pages are login-gated, D14). */
async function currentUserId(env, request) {
  try {
    const session = typeof env.getSession === "function"
      ? await env.getSession(request.headers)
      : await createAuth(env).api.getSession({ headers: request.headers });
    return session?.user?.id ?? null;
  } catch {
    return null;
  }
}

/** The sandbox validation URL: explicit, or the /validate sibling of the existing /run URL. */
function validateUrl(env) {
  if (env.SANDBOX_VALIDATE_URL) return env.SANDBOX_VALIDATE_URL;
  const run = env.SANDBOX_URL;
  if (typeof run !== "string" || run === "") return "";
  return run.replace(/\/run$/, "/validate");
}

/**
 * Validate one wrapped module in the sandbox. The seam (`env.validateEngine`) lets tests run the real
 * local sandbox or a deterministic stub; production calls the token-auth VM service. A transport
 * failure is `unavailable` (503), a contract failure is `ok:false` with the errors (the repair loop).
 */
async function validateInSandbox(env, { source, manifest, config }) {
  if (typeof env.validateEngine === "function") {
    try {
      const result = await env.validateEngine({ source, manifest, config });
      return {
        ok: result?.ok === true,
        unavailable: result?.unavailable === true,
        errors: Array.isArray(result?.errors) ? result.errors : [],
        hash: result?.hash || null,
        summary: result?.summary || null,
        frames: result?.frames,
        mount: result?.mount || null,
        cellVerbs: result?.cellVerbs === true,
        codes: Array.isArray(result?.codes) ? result.codes : [],
        failures: Array.isArray(result?.failures) ? result.failures : [],
      };
    } catch (error) {
      return {
        ok: false,
        unavailable: true,
        errors: [`sandbox validation failed: ${String((error && error.message) || error)}`],
      };
    }
  }

  const url = validateUrl(env);
  if (!url || !env.SANDBOX_TOKEN) {
    return { ok: false, unavailable: true, errors: ["sandbox validation is not configured"] };
  }

  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.SANDBOX_TOKEN}`,
      },
      body: JSON.stringify({ source, manifest, config, script: "compiled-v1" }),
      signal: AbortSignal.timeout(SANDBOX_TIMEOUT_MS),
    });
  } catch (error) {
    return {
      ok: false,
      unavailable: true,
      errors: [`sandbox validation failed: ${String((error && error.message) || error)}`],
    };
  }

  let body = null;
  try {
    body = await response.json();
  } catch {
    return { ok: false, unavailable: true, errors: [`sandbox returned ${response.status}`] };
  }

  if (response.status === 503) {
    return { ok: false, unavailable: true, errors: [body?.error || "sandbox unavailable"] };
  }
  if (!response.ok || !body || body.ok !== true) {
    return {
      ok: false,
      errors: [body?.detail || body?.error || `sandbox returned ${response.status}`],
    };
  }

  const result = body.result || {};
  return {
    ok: result.ok === true,
    errors: Array.isArray(result.errors) ? result.errors : [],
    hash: result.hash || null,
    summary: result.summary || null,
    frames: result.frames,
    mount: result.mount || null,
    cellVerbs: result.cellVerbs === true,
    codes: Array.isArray(result.codes) ? result.codes : [],
    failures: Array.isArray(result.failures) ? result.failures : [],
  };
}

/**
 * One model call (a test seam or the evroc code model). Returns the answer plus what was asked and
 * what the model thought (`{ text, model, reasoning, system, user }`) so the build can keep the
 * trace (D57/D58).
 */
async function compileOnce(env, {
  spec,
  manifest,
  config,
  attempt,
  previous,
  errors,
  baseSource = null,
  instruction = "",
  notes = [],
  briefText = null,
  conversation = [],
  changes = [],
  understanding = null,
  previousRevisions = [],
  specChanges = [],
  buildNotes = null,
  plan = null,
}) {
  const prompt = contract.buildCodegenPrompt({
    spec, manifest, config, attempt, previous, errors, baseSource, instruction, notes,
    brief: briefText, conversation, changes, understanding, previousRevisions, specChanges, buildNotes, plan,
  });
  const maxTokens = Number(env.EVROC_CODEGEN_MAX_TOKENS) || CODEGEN_DEFAULT_MAX_TOKENS;
  const timeoutMs = Number(env.EVROC_CODEGEN_TIMEOUT_MS) || CODEGEN_DEFAULT_TIMEOUT_MS;
  if (typeof env.compileEngine === "function") {
    const result = await env.compileEngine({
      ...prompt, spec, manifest, config, attempt, previous, errors, baseSource, instruction, notes,
      brief: briefText, conversation, changes, understanding, previousRevisions, specChanges, buildNotes, plan,
    });
    if (typeof result === "string") {
      return {
        text: result, model: "test", reasoning: null, finishReason: null, usage: null, maxTokens,
        system: prompt.system, user: prompt.user,
      };
    }
    return {
      text: result?.text ?? "",
      model: result?.model || "test",
      reasoning: typeof result?.reasoning === "string" ? result.reasoning : null,
      finishReason: typeof result?.finishReason === "string" ? result.finishReason : null,
      usage: result && typeof result.usage === "object" ? result.usage : null,
      maxTokens,
      system: prompt.system,
      user: prompt.user,
    };
  }
  const result = await complete(env, {
    ...prompt,
    temperature: 0.2,
    // Thinking is on for code generation by default (D58), so the budget leaves room for the
    // reasoning trace as well as the engine body (16k default; complete() retries once with double
    // the budget up to EVROC_CODEGEN_MAX_TOKENS_CAP on a `length` finish).
    maxTokens,
    timeoutMs,
  });
  return {
    text: result.text,
    model: result.model,
    reasoning: typeof result.reasoning === "string" ? result.reasoning : null,
    finishReason: result.finishReason || null,
    usage: result.usage || null,
    maxTokens: result.maxTokens || maxTokens,
    system: prompt.system,
    user: prompt.user,
  };
}

/**
 * Walk the refinement chain from `parentBuildId` (newest parent first, bounded). Each step is the
 * stored build of this user — another user's id answers nothing, exactly as a missing row does.
 */
async function loadBuildChain(env, userId, parentBuildId) {
  const chain = [];
  let cursor = typeof parentBuildId === "string" && parentBuildId !== "" ? parentBuildId : null;
  for (let depth = 0; depth < MAX_REVISIONS && cursor; depth += 1) {
    let row;
    try {
      row = await env.DB.prepare(
        "SELECT id, spec, test_report AS testReport FROM builds WHERE id = ? AND user_id = ?",
      ).bind(cursor, userId).first();
    } catch {
      break;
    }
    if (!row) break;
    let report = null;
    try {
      report = typeof row.testReport === "string" ? JSON.parse(row.testReport) : row.testReport;
    } catch {
      report = null;
    }
    chain.push({ id: row.id, spec: row.spec, report });
    const compile = report && report.compile ? report.compile : null;
    cursor = compile && typeof compile.parentBuildId === "string" ? compile.parentBuildId : null;
  }
  return chain;
}

/** The chain's refinement asks, oldest first, as the codegen prompt's `previousRevisions`. */
function revisionsFromChain(chain) {
  return (Array.isArray(chain) ? chain : [])
    .slice()
    .reverse()
    .map((entry) => {
      const compile = entry.report && entry.report.compile ? entry.report.compile : {};
      const review = compile.review && Array.isArray(compile.review.findings) ? compile.review.findings : [];
      const revision = {
        instruction: typeof compile.instruction === "string" ? compile.instruction.slice(0, 500) : "",
        notes: Array.isArray(compile.notes) ? compile.notes.slice(0, 10) : [],
        changes: Array.isArray(compile.changes) ? compile.changes.slice(0, 20) : [],
      };
      // D60: the parent build's self-review findings travel too, so a regenerate/refine does not
      // re-introduce the defect the reviewer already named (warnings included).
      const findings = review
        .map((finding) => `${finding.severity || "warn"}: ${finding.issue || ""}${finding.fix ? ` — fix: ${finding.fix}` : ""}`.slice(0, 300))
        .filter((line) => line.trim() !== "")
        .slice(0, 6);
      if (findings.length > 0) revision.reviewFindings = findings;
      return revision;
    })
    .filter((entry) => entry.instruction !== "" || entry.changes.length > 0 || entry.notes.length > 0
      || (Array.isArray(entry.reviewFindings) && entry.reviewFindings.length > 0));
}

/** The spec diff between the parent build and this design, so a refinement is told what changed. */
function specChangesFromChain(chain, spec) {
  if (!Array.isArray(chain) || chain.length === 0) return [];
  try {
    const parentSpec = typeof chain[0].spec === "string" ? JSON.parse(chain[0].spec) : chain[0].spec;
    return contract.diffSpec(parentSpec, spec);
  } catch {
    return [];
  }
}

/** One attempt as it is stored in the trace: bounded raw answer, bounded reasoning, the errors. */
function traceAttempt(attempt, compiled, errors) {
  return {
    attempt,
    model: compiled && compiled.model ? compiled.model : null,
    raw: typeof compiled?.text === "string" ? compiled.text.slice(0, MAX_TRACE_RAW) : "",
    thinking: typeof compiled?.reasoning === "string" ? compiled.reasoning.slice(0, MAX_TRACE_THINKING) : null,
    errors: Array.isArray(errors) ? errors.slice(0, 12) : [],
    finishReason: compiled && typeof compiled.finishReason === "string" ? compiled.finishReason : null,
    usage: compiled && compiled.usage && typeof compiled.usage === "object" ? compiled.usage : null,
    maxTokens: compiled && Number.isInteger(compiled.maxTokens) ? compiled.maxTokens : null,
  };
}

/**
 * The restatement call (D55): before writing any code the implementation model says what it
 * understood — or says it does not understand and asks. Returns
 * `{ status: "ok", restatement } | { status: "clarify", verdict, restatement } | { status: "skipped", reason }`.
 * A transport/parse failure is *skipped* (the compiler still runs, as before D55); a model that
 * answers `understood: false`, misses an acceptance id or raises a question is *clarify* — no code.
 */
async function restateOnce(env, { spec, briefText, acceptance, conversation, previousRevisions = [], specChanges = [] }) {
  const prompt = contract.buildRestatePrompt({
    spec, brief: briefText, acceptance, conversation, previousRevisions, specChanges,
  });
  // One JSON verdict, retried once when the answer was cut off by the token budget. Before this,
  // `complete` returned truncated text with a non-empty `content`, so the parse failure was stored
  // as "unreadable restatement" every time (no understanding reached the codegen call).
  const ask = async (maxTokens) => {
    if (typeof env.restateEngine === "function") {
      const result = await env.restateEngine({
        ...prompt, spec, brief: briefText, acceptance, conversation, previousRevisions, specChanges,
      });
      return {
        text: typeof result === "string" ? result : (result?.text ?? ""),
        reasoning: typeof result?.reasoning === "string" ? result.reasoning : null,
        finishReason: result && typeof result.finishReason === "string" ? result.finishReason : null,
        usage: result && typeof result.usage === "object" ? result.usage : null,
      };
    }
    return complete(env, {
      ...prompt,
      temperature: 0,
      maxTokens,
      timeoutMs: HELPER_TIMEOUT_MS,
      thinking: false,
      reasoningEffort: HELPER_REASONING_EFFORT,
    });
  };
  let text = "";
  let reasoning = null;
  let finishReason = null;
  let usage = null;
  try {
    const first = await ask(HELPER_DEFAULT_MAX_TOKENS);
    text = first.text || "";
    reasoning = typeof first.reasoning === "string" ? first.reasoning : null;
    finishReason = first.finishReason || null;
    usage = first.usage || null;
  } catch (error) {
    return { status: "skipped", reason: String((error && error.message) || error) };
  }
  let restatement = contract.parseRestatement(text);
  if (!restatement) {
    // Retry once with more room: a cut-off JSON answer is the common failure; junk gets one chance
    // to answer again too, and the raw text of the last answer still travels with the trace.
    try {
      const retry = await ask(HELPER_RETRY_MAX_TOKENS);
      if (retry.text) {
        text = retry.text;
        finishReason = retry.finishReason || null;
        usage = retry.usage || usage;
        restatement = contract.parseRestatement(text);
      }
    } catch {
      // keep the first answer as the raw trace
    }
  }
  if (!restatement) {
    return {
      status: "skipped",
      reason: finishReason === "length" ? "restatement truncated" : "unreadable restatement",
      raw: text,
      reasoning,
      finishReason,
      usage,
    };
  }
  const verdict = contract.checkRestatement(restatement, acceptance);
  if (!verdict.ok) return { status: "clarify", verdict, restatement, reasoning, raw: text, finishReason, usage };
  return { status: "ok", restatement, reasoning, raw: text, finishReason, usage };
}

/** The plan call (D60): a short JSON implementation plan before the engine is written. */
async function planOnce(env, { spec, briefText, acceptance, understanding, conversation, buildNotes }) {
  const prompt = contract.buildPlanPrompt({
    spec, brief: briefText, acceptance, understanding, conversation, buildNotes,
  });
  const ask = async (maxTokens) => {
    if (typeof env.planEngine === "function") {
      const result = await env.planEngine({
        ...prompt, spec, brief: briefText, acceptance, understanding, conversation, buildNotes,
      });
      return {
        text: typeof result === "string" ? result : (result?.text ?? ""),
        reasoning: typeof result?.reasoning === "string" ? result.reasoning : null,
        finishReason: result && typeof result.finishReason === "string" ? result.finishReason : null,
        usage: result && typeof result.usage === "object" ? result.usage : null,
      };
    }
    return complete(env, {
      ...prompt,
      temperature: 0.2,
      maxTokens,
      timeoutMs: HELPER_TIMEOUT_MS,
      thinking: false,
      reasoningEffort: HELPER_REASONING_EFFORT,
    });
  };
  let text = "";
  let reasoning = null;
  let finishReason = null;
  let usage = null;
  try {
    const first = await ask(HELPER_DEFAULT_MAX_TOKENS);
    text = first.text || "";
    reasoning = typeof first.reasoning === "string" ? first.reasoning : null;
    finishReason = first.finishReason || null;
    usage = first.usage || null;
  } catch {
    return { plan: null, reasoning: null, raw: "", finishReason: null, usage: null };
  }
  let plan = contract.parsePlan(text);
  if (!plan) {
    try {
      const retry = await ask(HELPER_RETRY_MAX_TOKENS);
      if (retry.text) {
        text = retry.text;
        if (typeof retry.reasoning === "string") reasoning = retry.reasoning;
        finishReason = retry.finishReason || null;
        usage = retry.usage || usage;
        plan = contract.parsePlan(text);
      }
    } catch {
      // keep the first answer as the raw trace
    }
  }
  return {
    plan,
    reasoning: reasoning ? reasoning.slice(0, MAX_TRACE_THINKING) : null,
    raw: text.slice(0, MAX_TRACE_RAW),
    finishReason,
    usage,
  };
}

/** The review call (D60): check the engine against the brief before accepting it. */
async function reviewOnce(env, { spec, briefText, acceptance, conventions = [], source, plan, understanding, manifest = null, config = null }) {
  const ask = async (maxTokens) => {
    const prompt = contract.buildReviewPrompt({
      spec, brief: briefText, acceptance, conventions, source, plan, understanding, manifest, config,
    });
    if (typeof env.reviewEngine === "function") {
      const result = await env.reviewEngine({
        ...prompt, spec, brief: briefText, acceptance, conventions, source, plan, understanding, manifest, config,
      });
      return typeof result === "string" ? result : (result?.text ?? "");
    }
    const result = await complete(env, {
      ...prompt,
      temperature: 0,
      maxTokens,
      timeoutMs: HELPER_TIMEOUT_MS,
      thinking: false,
      reasoningEffort: HELPER_REASONING_EFFORT,
    });
    return result.text;
  };
  let text = "";
  try {
    text = await ask(HELPER_DEFAULT_MAX_TOKENS);
  } catch {
    return { review: null, raw: null, usage: null };
  }
  let review = contract.parseReview(text);
  if (!review) {
    // A truncated JSON review is unparseable too; retry once with more room before giving up.
    try {
      const retry = await ask(HELPER_RETRY_MAX_TOKENS);
      if (retry) {
        text = retry;
        review = contract.parseReview(text);
      }
    } catch {
      // keep the first answer as the raw trace
    }
  }
  return { review, raw: text.slice(0, MAX_TRACE_RAW) };
}

/** Best-effort record of a failed compile, so "why did it fail?" can be answered later (D57). */
async function recordCompileFailure(env, { userId, designId, spec, code, errors, trace }) {
  if (!env || !env.DB) return;
  try {
    const id = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `fail-${Date.now()}`;
    const boundedTrace = {
      ...trace,
      attempts: (Array.isArray(trace.attempts) ? trace.attempts : []).map((attempt) => ({
        ...attempt,
        raw: typeof attempt.raw === "string" ? attempt.raw.slice(0, 20_000) : attempt.raw,
        thinking: typeof attempt.thinking === "string" ? attempt.thinking.slice(0, 4_000) : attempt.thinking,
      })),
    };
    await env.DB.prepare(
      `INSERT INTO compile_failures (id, user_id, design_id, created_at, code, spec, errors, trace)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        userId,
        designId,
        Date.now(),
        code,
        JSON.stringify(spec),
        JSON.stringify(Array.isArray(errors) ? errors.slice(0, 12) : []),
        JSON.stringify(boundedTrace),
      )
      .run();
  } catch {
    // failure telemetry must never break the response
  }
}

/** The build's change list: bounded strings (e.g. "cell.px 44→36"), never free-form objects. */
function cleanChanges(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => (typeof entry === "string" ? entry.trim().slice(0, 160) : ""))
    .filter(Boolean)
    .slice(0, 20);
}

/** Entry point for `/api/design/compile`; `src/index.js` routes it. */
export async function handleDesignCompile(request, env) {
  const userId = await currentUserId(env, request);
  if (!userId) return json({ error: "unauthenticated" }, 401);
  if (!env.DB) return json({ error: "no_database" }, 503);

  let raw;
  try {
    raw = await request.text();
  } catch {
    return json({ error: "bad_body" }, 400);
  }
  if (raw.length > MAX_BODY_BYTES) return json({ error: "too_large" }, 413);
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "bad_json" }, 400);
  }
  const spec = body && body.spec;
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    return json({ error: "bad_spec" }, 400);
  }
  if (!schema.validateShape(spec).ok) return json({ error: "invalid_spec" }, 400);
  if (!generate.canGenerate(spec)) {
    return json({ error: "not_confirmed", reason: "the design is not complete" }, 422);
  }

  // D58: `stream: true` (or an ndjson Accept) answers a stream of stage events ending in the same
  // result object the plain JSON request gets. Older deployments ignore the flag; the response is
  // always HTTP 200 and the client reads the status from the final `result` event.
  const wantsStream = Boolean(body && body.stream === true) ||
    String(request.headers.get("accept") || "").includes("application/x-ndjson");
  if (wantsStream) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (event) => {
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
          } catch {
            // the client went away; the compile still finishes on the server
          }
        };
        send({ stage: "started" });
        try {
          const result = await compileDesign(env, userId, body, send);
          send({ stage: "result", status: result.status, body: result.body });
        } catch (error) {
          send({ stage: "error", error: "compile_failed", reason: String((error && error.message) || error) });
        } finally {
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" },
    });
  }

  const result = await compileDesign(env, userId, body, () => {});
  return json(result.body, result.status);
}

/**
 * The compile itself (D51–D58): restate, write, validate, repair, store. `emit(event)` reports each
 * stage so the Studio can show what the builder is doing instead of a silent wait; the plain JSON
 * path passes a no-op emitter. Returns `{ status, body }` — the same statuses and payloads the
 * endpoint always answered.
 */
async function compileDesign(env, userId, body, emit) {
  const send = typeof emit === "function" ? emit : () => {};
  const spec = body && body.spec;
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    return { status: 400, body: { error: "bad_spec" } };
  }
  // A refinement carries the compiled source the user is looking at plus their instruction/notes.
  // The source is untrusted input to the model (never evaluated here); the sandbox still decides.
  const baseSource = body && body.base && typeof body.base.source === "string" ? body.base.source : null;
  if (baseSource && new TextEncoder().encode(baseSource).length > MAX_SOURCE_BYTES) {
    return { status: 413, body: { error: "too_large" } };
  }
  const instruction = body && typeof body.instruction === "string" ? body.instruction.slice(0, 4000) : "";
  const notes = body && Array.isArray(body.notes)
    ? body.notes
      .filter((note) => note && typeof note.text === "string" && note.text.trim() !== "")
      .slice(0, 20)
      .map((note) => ({
        file: typeof note.file === "string" ? note.file.slice(0, 40) : "",
        line: Number.isInteger(note.line) ? note.line : 0,
        text: note.text.slice(0, 500),
        snippet: typeof note.snippet === "string" ? note.snippet.slice(0, 200) : "",
      }))
    : [];
  const parentBuildId = body && body.base && typeof body.base.buildId === "string"
    ? body.base.buildId.slice(0, 128)
    : null;
  // The project a build belongs to (D54): the Studio reopens a project and restores its latest
  // build. The id is verified as the caller's own; another user's id is a 404, never trusted.
  const designId = body && typeof body.designId === "string" && body.designId !== ""
    ? body.designId.slice(0, 64)
    : null;
  let transcript = [];
  if (designId) {
    let owned;
    try {
      owned = await env.DB.prepare("SELECT id, transcript FROM designs WHERE id = ? AND user_id = ?")
        .bind(designId, userId)
        .first();
    } catch {
      return { status: 503, body: { error: "storage_failed" } };
    }
    if (!owned) return { status: 404, body: { error: "not_found" } };
    // The conversation lives with the project (D55): the server reads it itself instead of trusting
    // the request body, so a long transcript never stretches the POST body.
    try {
      const stored = typeof owned.transcript === "string" ? JSON.parse(owned.transcript) : owned.transcript;
      transcript = cleanTranscript(stored);
    } catch {
      transcript = [];
    }
  } else {
    transcript = cleanTranscript(body && body.transcript);
  }

  const manifest = generate.buildManifest(spec);
  const config = generate.engineConfig(spec);
  const ui = generate.buildUi(spec);
  const specHash = await buildModule.sha256(JSON.stringify(spec));

  // The design brief and its acceptance criteria travel to the compiler (D55); the conversation is
  // context, the brief is the normative contract.
  const briefText = brief.compose(spec);
  const acceptance = brief.acceptanceFor(spec);
  // The full history travels with every build (D57): the earlier refinement asks come from the
  // stored parent chain, and the spec diff is derived here instead of trusting the page (which
  // never sent `changes` at all).
  const chain = parentBuildId ? await loadBuildChain(env, userId, parentBuildId) : [];
  const previousRevisions = revisionsFromChain(chain);
  const specChanges = specChangesFromChain(chain, spec);
  const changes = [...new Set([...cleanChanges(body && body.changes), ...specChanges])].slice(0, 20);

  // The restatement gate (D55): the implementation model says what it understood first — or says it
  // does not understand and asks. A question/conflict/missing acceptance id refuses to compile (409)
  // and no build is stored; a failed or unreadable call is skipped so the compiler still runs.
  send({ stage: "restating" });
  const restated = await restateOnce(env, {
    spec, briefText, acceptance, conversation: transcript, previousRevisions, specChanges,
  });
  if (restated.status === "clarify") {
    send({ stage: "clarify", reason: restated.verdict.reason, questions: restated.verdict.questions.length });
    return {
      status: 409,
      body: {
        error: "needs_clarification",
        reason: restated.verdict.reason,
        questions: restated.verdict.questions,
        conflicts: restated.verdict.conflicts,
        missing: restated.verdict.missing,
        restatement: restated.restatement,
        restateThinking: typeof restated.reasoning === "string" ? restated.reasoning.slice(0, MAX_TRACE_THINKING) : null,
        restateRaw: typeof restated.raw === "string" ? restated.raw.slice(0, MAX_TRACE_RAW) : null,
      },
    };
  }
  if (restated.status === "ok") {
    send({
      stage: "restated",
      goal: restated.restatement.goal,
      assumptions: restated.restatement.assumptions,
    });
  }
  const understanding = restated.status === "ok" ? restated.restatement : null;
  const restatementRecord = restated.status === "ok"
    ? restated.restatement
    : { skipped: true, reason: restated.reason };
  const restateThinking = typeof restated.reasoning === "string"
    ? restated.reasoning.slice(0, MAX_TRACE_THINKING)
    : null;
  // D57: the raw answer is kept so an "unreadable restatement" can be diagnosed instead of guessed.
  const restateRaw = typeof restated.raw === "string" ? restated.raw.slice(0, MAX_TRACE_RAW) : null;
  const restateFinishReason = restated.finishReason || null;
  const restateUsage = restated.usage || null;

  // The build loop (D59/D60): plan → write → validate → review → repair. `EVROC_CODEGEN_LOOP=off`
  // skips the plan and review calls, leaving the original restate → write → validate loop.
  const buildNotes = recipes && typeof recipes.forCodegen === "function" ? recipes.forCodegen(spec) : "";
  const loopEnabled = String(env.EVROC_CODEGEN_LOOP || "").toLowerCase() !== "off";
  const conventions = brief && typeof brief.conventionsFor === "function" ? brief.conventionsFor(spec, "en") : [];
  const attemptsValue = Number(env.EVROC_CODEGEN_MAX_ATTEMPTS);
  const maxAttempts = Number.isInteger(attemptsValue) && attemptsValue > 0 ? Math.min(attemptsValue, 6) : DEFAULT_MAX_ATTEMPTS;
  let plan = null;
  let planThinking = null;
  let planRaw = null;
  let planFinishReason = null;
  let planUsage = null;
  if (loopEnabled) {
    send({ stage: "planning" });
    const planned = await planOnce(env, {
      spec, briefText, acceptance, understanding, conversation: transcript, buildNotes,
    });
    plan = planned.plan;
    planThinking = planned.reasoning || null;
    planRaw = typeof planned.raw === "string" && planned.raw !== "" ? planned.raw.slice(0, MAX_TRACE_RAW) : null;
    planFinishReason = planned.finishReason || null;
    planUsage = planned.usage || null;
    if (plan) send({ stage: "planned", layout: plan.layout });
  }

  let previous = null;
  let errors = [];
  let failureCode = null;
  const attempts = [];
  const traceAttempts = [];
  let lastReview = null;
  let lastReviewRaw = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    send({ stage: "codegen", attempt });
    let compiled;
    try {
      compiled = await compileOnce(env, {
        spec, manifest, config, attempt, previous, errors, baseSource, instruction, notes,
        briefText, conversation: transcript, changes, understanding, previousRevisions, specChanges,
        buildNotes, plan,
      });
    } catch (error) {
      const reason = String((error && error.message) || error);
      send({ stage: "failed", code: E.MODEL_UNAVAILABLE, reason });
      console.error("[compile-failed]", JSON.stringify({ code: E.MODEL_UNAVAILABLE, designId, attempt, reason }));
      return {
        status: 503,
        body: {
          error: "compile_unavailable",
          code: E.MODEL_UNAVAILABLE,
          reason,
        },
      };
    }
    send({ stage: "codegen-done", attempt, model: compiled.model });

    const extracted = contract.extractEngineBody(compiled.text);
    if (!extracted.ok) {
      const truncated = compiled.finishReason === "length";
      const code = truncated ? E.MODEL_TRUNCATED : E.CONTRACT_MISSING_FUNCTION;
      const usage = compiled.usage || null;
      const error = truncated
        ? `the model output was cut off at the token limit (maxTokens=${compiled.maxTokens || "?"}, completion_tokens=${usage && usage.completionTokens ? usage.completionTokens : "?"}) — return the complete engine`
        : extracted.error;
      errors = [error];
      failureCode = code;
      previous = compiled.text;
      attempts.push({ attempt, model: compiled.model, code, error });
      traceAttempts.push(traceAttempt(attempt, compiled, errors));
      console.warn?.("[codegen-failed]", JSON.stringify({ code, attempt, maxTokens: compiled.maxTokens || null, finishReason: compiled.finishReason || null, usage }));
      send({ stage: "validated", attempt, ok: false, code, errors });
      continue;
    }

    const source = contract.wrapEngineSource({ manifest, config, body: extracted.body });
    if (new TextEncoder().encode(source).length > MAX_SOURCE_BYTES) {
      errors = ["engine source is too large"];
      failureCode = E.SOURCE_TOO_LARGE;
      previous = extracted.body;
      attempts.push({ attempt, model: compiled.model, code: failureCode, error: errors[0] });
      traceAttempts.push(traceAttempt(attempt, compiled, errors));
      send({ stage: "validated", attempt, ok: false, code: failureCode, errors });
      continue;
    }

    send({ stage: "validating", attempt });
    const validation = await validateInSandbox(env, { source, manifest, config });
    if (validation.unavailable) {
      send({ stage: "failed", code: E.SANDBOX_UNAVAILABLE, reason: "sandbox_unavailable" });
      return {
        status: 503,
        body: {
          error: "sandbox_unavailable",
          code: E.SANDBOX_UNAVAILABLE,
          errors: validation.errors,
          trace: { restatement: restatementRecord, restateThinking, changes, specChanges, previousRevisions, attempts: traceAttempts },
        },
      };
    }

    const validationCodes = Array.isArray(validation.codes) ? validation.codes : [];
    const validationCode = validationCodes.length > 0
      ? validationCodes[0]
      : (validation.errors.some((line) => /deterministic/i.test(String(line)))
        ? E.ENGINE_NOT_DETERMINISTIC
        : E.CONTRACT_INVALID);
    attempts.push({
      attempt,
      model: compiled.model,
      sourceHash: await buildModule.sha256(source),
      code: validation.ok ? null : validationCode,
      errors: validation.errors,
      failures: validation.failures || [],
      finishReason: compiled.finishReason || null,
      usage: compiled.usage || null,
      maxTokens: compiled.maxTokens || null,
    });
    traceAttempts.push(traceAttempt(attempt, compiled, validation.errors));
    send({ stage: "validated", attempt, ok: validation.ok, code: validation.ok ? null : validationCode, errors: validation.errors });

    if (!validation.ok) {
      errors = validation.errors.length > 0 ? validation.errors : ["the engine did not pass the contract"];
      failureCode = validationCode;
      previous = extracted.body;
      continue;
    }

    // The self-review (D60): before a validated engine is accepted, it is checked against the brief.
    // Any `block` finding goes back to the repair loop even when the model marked its own review
    // `pass:true`; a `pass:false` review is a failure even without a block finding. A failing review
    // on the last attempt is a failed build — it is never stored as `tested` (the old code accepted
    // it there and wrote a known-failing build into the library).
    let review = null;
    if (loopEnabled) {
      send({ stage: "reviewing", attempt });
      const reviewed = await reviewOnce(env, {
        spec, briefText, acceptance, conventions, source: extracted.body, plan, understanding, manifest, config,
      });
      review = reviewed.review;
      lastReview = review;
      if (typeof reviewed.raw === "string" && reviewed.raw !== "") {
        lastReviewRaw = reviewed.raw.slice(0, MAX_TRACE_RAW);
      }
      if (review) {
        send({ stage: "reviewed", pass: review.pass, findings: review.findings.length });
        const block = review.findings.filter((finding) => finding.severity === "block");
        if (review.pass === false || block.length > 0) {
          const chosen = (block.length > 0 ? block : review.findings).slice(0, 6);
          const findings = chosen.map((finding) => (
            `self-review${finding.acceptanceId ? ` (${finding.acceptanceId})` : ""}: ${finding.issue}${finding.fix ? ` — fix: ${finding.fix}` : ""}`
          ));
          if (findings.length === 0) {
            findings.push("self-review: the reviewer marked the engine as failing without a concrete finding");
          }
          traceAttempts[traceAttempts.length - 1].review = review;
          if (attempt < maxAttempts) {
            errors = findings;
            previous = extracted.body;
            send({ stage: "repair", attempt: attempt + 1, errors });
            continue;
          }
          errors = findings;
          failureCode = E.REVIEW_BLOCKED;
          break;
        }
      }
    }

    const sourceHash = await buildModule.sha256(source);
    const generatorVersion = `${buildModule.GENERATOR_VERSION}+${contract.CONTRACT_VERSION}`;
    // Content-addressed, and project-scoped when a project is supplied (D54): the same design built
    // inside two projects is two builds, so "the latest build of this project" is unambiguous. A
    // caller without a project keeps the old material and therefore the old ids.
    const buildMaterial = designId
      ? `${specHash}:${sourceHash}:${generatorVersion}:${designId}`
      : `${specHash}:${sourceHash}:${generatorVersion}`;
    const buildId = await buildModule.sha256(buildMaterial);
    const trace = {
      contractVersion: contract.CONTRACT_VERSION,
      restatement: restatementRecord,
      restateThinking,
      // D57: the raw JSON answers, so a parse failure is diagnosable from the stored build.
      restateRaw,
      restateFinishReason,
      restateUsage,
      // D60: the builder's plan and self-review travel with the build too.
      plan,
      planThinking,
      planRaw,
      planFinishReason,
      planUsage,
      review,
      reviewRaw: lastReviewRaw,
      // D57: everything the refinement prompt needs from this build, and everything a later
      // "why is this game bad?" question needs to read back.
      instruction,
      notes,
      changes,
      specChanges,
      previousRevisions,
      attempts: traceAttempts,
    };
    const promptSystem = typeof compiled.system === "string" ? compiled.system.slice(0, MAX_PROMPT_SYSTEM) : null;
    const promptUser = typeof compiled.user === "string" ? compiled.user.slice(0, MAX_PROMPT_USER) : null;
    const report = {
      ok: true,
      engineKind: "compiled",
      contract: [],
      replay: {
        script: "compiled-v1",
        mechanic: "compiled",
        frames: Number.isInteger(validation.frames) ? validation.frames : 103,
        hash: validation.hash,
      },
      // D59: the sandbox's mount-smoke stats and whether the cell verbs ran in the replay. Both
      // used to be dropped here, so a build report could not show what the sandbox actually saw.
      mount: validation.mount || null,
      cellVerbs: validation.cellVerbs === true,
      compile: {
        contractVersion: contract.CONTRACT_VERSION,
        model: compiled.model,
        attempts,
        specHash,
        sourceHash,
        parentBuildId,
        designId,
        baseSourceHash: baseSource ? await buildModule.sha256(baseSource) : null,
        // D55: the restatement the compiler produced (or why it was skipped), the explicit changes
        // it was asked to make, and the scale baseline it compiled against.
        restatement: restatementRecord,
        plan,
        review,
        changes,
        specChanges,
        // D57: what this build was asked for — the next refinement's chain reads it back.
        instruction,
        notes,
        base: brief.baseFor(spec),
      },
      summary: validation.summary,
    };

    try {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO builds
           (id, user_id, spec, spec_hash, manifest, ui, engine_source, test_report, generator_version, status, created_at, design_id, prompt_system, prompt_user, trace)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          buildId, userId,
          JSON.stringify(spec), specHash,
          JSON.stringify(manifest), JSON.stringify(ui),
          source, JSON.stringify(report),
          generatorVersion, "tested", Date.now(), designId,
          promptSystem, promptUser, JSON.stringify(trace),
        )
        .run();
    } catch {
      return { status: 503, body: { error: "storage_failed" } };
    }

    send({ stage: "done", buildId, model: compiled.model });
    return {
      status: 200,
      body: {
        ok: true,
        buildId,
        designId,
        status: "tested",
        specHash,
        engineKind: "compiled",
        manifest,
        ui,
        engineSource: source,
        report,
        hash: validation.hash,
        // D57/D58: the prompt, the reasoning and the restatement travel with the build, so the page
        // can show "how it was built" without a second request.
        trace: { promptSystem, promptUser, ...trace },
      },
    };
  }

  const finalCode = failureCode || "compile_failed";
  const failureTrace = {
    restatement: restatementRecord, restateThinking, restateRaw, restateFinishReason, restateUsage,
    plan, planThinking, planRaw, planFinishReason, planUsage,
    review: lastReview, reviewRaw: lastReviewRaw,
    changes, specChanges, previousRevisions, attempts: traceAttempts,
  };
  await recordCompileFailure(env, { userId, designId, spec, code: finalCode, errors, trace: failureTrace });
  console.error("[compile-failed]", JSON.stringify({
    code: finalCode,
    designId,
    attempts: attempts.length,
    attemptCodes: attempts.map((entry) => entry.code || null),
    errors: errors.slice(0, 4),
  }));
  send({ stage: "failed", attempts: attempts.length, code: finalCode });
  return {
    status: 422,
    body: {
      error: "compile_failed",
      code: finalCode,
      attempts,
      errors: errors.slice(0, 8),
      trace: failureTrace,
    },
  };
}

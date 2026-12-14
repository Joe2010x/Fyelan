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
import buildModule from "../promptplay/build.js";
import { complete } from "./design-llm.js";
import { cleanTranscript } from "./design-draft.js";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_SOURCE_BYTES = 256 * 1024;
const MAX_ATTEMPTS = 3;
const SANDBOX_TIMEOUT_MS = 20_000;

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
  };
}

/** One model call (a test seam or the evroc code model). Returns `{ text, model }`. */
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
}) {
  const prompt = contract.buildCodegenPrompt({
    spec, manifest, config, attempt, previous, errors, baseSource, instruction, notes,
    brief: briefText, conversation, changes, understanding,
  });
  if (typeof env.compileEngine === "function") {
    const result = await env.compileEngine({
      ...prompt, spec, manifest, config, attempt, previous, errors, baseSource, instruction, notes,
      brief: briefText, conversation, changes, understanding,
    });
    if (typeof result === "string") return { text: result, model: "test" };
    return { text: result?.text ?? "", model: result?.model || "test" };
  }
  const result = await complete(env, {
    ...prompt,
    temperature: 0.2,
    maxTokens: Number(env.EVROC_CODEGEN_MAX_TOKENS) || 6000,
    timeoutMs: SANDBOX_TIMEOUT_MS * 5,
  });
  return { text: result.text, model: result.model };
}

/**
 * The restatement call (D55): before writing any code the implementation model says what it
 * understood — or says it does not understand and asks. Returns
 * `{ status: "ok", restatement } | { status: "clarify", verdict, restatement } | { status: "skipped", reason }`.
 * A transport/parse failure is *skipped* (the compiler still runs, as before D55); a model that
 * answers `understood: false`, misses an acceptance id or raises a question is *clarify* — no code.
 */
async function restateOnce(env, { spec, briefText, acceptance, conversation }) {
  const prompt = contract.buildRestatePrompt({ spec, brief: briefText, acceptance, conversation });
  let text = "";
  try {
    if (typeof env.restateEngine === "function") {
      const result = await env.restateEngine({ ...prompt, spec, brief: briefText, acceptance, conversation });
      text = typeof result === "string" ? result : (result?.text ?? "");
    } else {
      const result = await complete(env, {
        ...prompt,
        temperature: 0,
        maxTokens: 500,
        timeoutMs: SANDBOX_TIMEOUT_MS,
      });
      text = result.text;
    }
  } catch (error) {
    return { status: "skipped", reason: String((error && error.message) || error) };
  }
  const restatement = contract.parseRestatement(text);
  if (!restatement) return { status: "skipped", reason: "unreadable restatement" };
  const verdict = contract.checkRestatement(restatement, acceptance);
  if (!verdict.ok) return { status: "clarify", verdict, restatement };
  return { status: "ok", restatement };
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

  // A refinement carries the compiled source the user is looking at plus their instruction/notes.
  // The source is untrusted input to the model (never evaluated here); the sandbox still decides.
  const baseSource = body && body.base && typeof body.base.source === "string" ? body.base.source : null;
  if (baseSource && new TextEncoder().encode(baseSource).length > MAX_SOURCE_BYTES) {
    return json({ error: "too_large" }, 413);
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
      return json({ error: "storage_failed" }, 503);
    }
    if (!owned) return json({ error: "not_found" }, 404);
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
  const changes = cleanChanges(body && body.changes);

  // The restatement gate (D55): the implementation model says what it understood first — or says it
  // does not understand and asks. A question/conflict/missing acceptance id refuses to compile (409)
  // and no build is stored; a failed or unreadable call is skipped so the compiler still runs.
  const restated = await restateOnce(env, { spec, briefText, acceptance, conversation: transcript });
  if (restated.status === "clarify") {
    return json({
      error: "needs_clarification",
      reason: restated.verdict.reason,
      questions: restated.verdict.questions,
      conflicts: restated.verdict.conflicts,
      missing: restated.verdict.missing,
      restatement: restated.restatement,
    }, 409);
  }
  const understanding = restated.status === "ok" ? restated.restatement : null;
  const restatementRecord = restated.status === "ok"
    ? restated.restatement
    : { skipped: true, reason: restated.reason };

  let previous = null;
  let errors = [];
  const attempts = [];

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let compiled;
    try {
      compiled = await compileOnce(env, {
        spec, manifest, config, attempt, previous, errors, baseSource, instruction, notes,
        briefText, conversation: transcript, changes, understanding,
      });
    } catch (error) {
      return json({
        error: "compile_unavailable",
        reason: String((error && error.message) || error),
      }, 503);
    }

    const extracted = contract.extractEngineBody(compiled.text);
    if (!extracted.ok) {
      errors = [extracted.error];
      previous = compiled.text;
      attempts.push({ attempt, model: compiled.model, error: extracted.error });
      continue;
    }

    const source = contract.wrapEngineSource({ manifest, config, body: extracted.body });
    if (new TextEncoder().encode(source).length > MAX_SOURCE_BYTES) {
      errors = ["engine source is too large"];
      previous = extracted.body;
      attempts.push({ attempt, model: compiled.model, error: errors[0] });
      continue;
    }

    const validation = await validateInSandbox(env, { source, manifest, config });
    if (validation.unavailable) {
      return json({ error: "sandbox_unavailable", errors: validation.errors }, 503);
    }

    attempts.push({
      attempt,
      model: compiled.model,
      sourceHash: await buildModule.sha256(source),
      errors: validation.errors,
    });

    if (!validation.ok) {
      errors = validation.errors.length > 0 ? validation.errors : ["the engine did not pass the contract"];
      previous = extracted.body;
      continue;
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
        changes,
        base: brief.baseFor(spec),
      },
      summary: validation.summary,
    };

    try {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO builds
           (id, user_id, spec, spec_hash, manifest, ui, engine_source, test_report, generator_version, status, created_at, design_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          buildId, userId,
          JSON.stringify(spec), specHash,
          JSON.stringify(manifest), JSON.stringify(ui),
          source, JSON.stringify(report),
          generatorVersion, "tested", Date.now(), designId,
        )
        .run();
    } catch {
      return json({ error: "storage_failed" }, 503);
    }

    return json({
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
    });
  }

  return json({
    error: "compile_failed",
    attempts,
    errors: errors.slice(0, 8),
  }, 422);
}

/**
 * The sandbox run endpoint (`/api/runs`, D49): call a published artifact's game code.
 *
 * The Worker never executes generated code (it cannot eval at all, and D5 forbids it): it fetches the
 * artifact's engine source and asks the sandbox service to run it. The endpoint is login-gated — a
 * published artifact is public to read, but running costs CPU, so it is an account action.
 *
 *   POST /api/runs { artifactId, seed? } → { ok, artifactId, buildId, seed, result, durationMs }
 *
 * `SANDBOX_URL` (the exact run URL, e.g. https://play.fyelan.com/sandbox/run) and `SANDBOX_TOKEN`
 * are configuration: without them the endpoint answers 503 rather than pretending to run anything.
 */
import { createAuth } from "./auth.js";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_SEED = 2147483647;
const SANDBOX_TIMEOUT_MS = 6000;

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

/** Verify the session (running a published artifact is an account action). */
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

/** Entry point for `/api/runs`; `src/index.js` routes it. */
export async function handleDesignRuns(request, env, url) {
  if (url.pathname !== "/api/runs") return json({ error: "not_found" }, 404);
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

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
    body = raw ? JSON.parse(raw) : {};
  } catch {
    return json({ error: "bad_json" }, 400);
  }
  const artifactId = typeof body.artifactId === "string" ? body.artifactId : "";
  if (!artifactId) return json({ error: "bad_artifact" }, 400);
  const seed = Number.isInteger(body.seed) && body.seed > 0 && body.seed <= MAX_SEED ? body.seed : 7;

  let row;
  try {
    row = await env.DB.prepare(
      `SELECT a.id AS artifactId, a.build_id AS buildId, b.engine_source AS engineSource,
              b.test_report AS testReport
       FROM artifacts a JOIN builds b ON b.id = a.build_id
       WHERE a.id = ?`,
    )
      .bind(artifactId)
      .first();
  } catch {
    return json({ error: "storage_failed" }, 503);
  }
  if (!row || !row.engineSource) return json({ error: "not_found" }, 404);

  if (!env.SANDBOX_URL || !env.SANDBOX_TOKEN) {
    return json({ error: "sandbox_unavailable" }, 503);
  }

  // A compiled build replays the canonical `compiled-v1` script; the sandbox must use the same one
  // or its hash will not equal the build's golden hash (D51).
  let script = null;
  if (row.testReport) {
    try {
      const report = JSON.parse(row.testReport);
      if (report && report.replay && report.replay.script === "compiled-v1") script = "compiled-v1";
    } catch {
      // an unreadable report means the auto script; the hash comparison will surface any mismatch
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SANDBOX_TIMEOUT_MS);
  try {
    const response = await fetch(env.SANDBOX_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.SANDBOX_TOKEN}`,
      },
      body: JSON.stringify({ source: row.engineSource, seed, ...(script ? { script } : {}) }),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return json({ error: "sandbox_failed", status: response.status, detail: data }, 502);
    }
    return json({
      ok: true,
      artifactId: row.artifactId,
      buildId: row.buildId,
      seed,
      result: data.result,
      durationMs: data.durationMs,
    });
  } catch (error) {
    const aborted = error && error.name === "AbortError";
    return json({ error: aborted ? "sandbox_timeout" : "sandbox_unreachable" }, aborted ? 504 : 502);
  } finally {
    clearTimeout(timer);
  }
}

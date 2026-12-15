/**
 * The build endpoint (`/api/builds`, D47): a confirmed design → a stored, tested build artifact.
 *
 * This is the first step of the mature pipeline: the spec is no longer only a conversation result —
 * it becomes a build with an immutable id, the emitted `engine.js`, and a test report (contract +
 * golden replay). A build is content-addressed: the same spec + emitted code + generator version is
 * the same build, so retrying is safe and a changed engine is a new build.
 *
 * `POST /api/builds` { spec }        → build it, store it, return the report
 * `GET  /api/builds/<id>`            → metadata + report (owner only; publishing is P1)
 * `GET  /api/builds/<id>/code`       → the build's files (owner only)
 *
 * A guest gets 401 (D14), a deployment without D1 gets 503, and a design that is not confirmed is
 * 422 — the same gates as generation itself. Storage is D1 for now; the row is small (~20 KB) and an
 * R2 move is a storage swap, not a contract change (P1/P2).
 */
import { createAuth } from "./auth.js";
import schema from "../promptplay/schema.js";
import buildModule from "../promptplay/build.js";

const MAX_BODY_BYTES = 64 * 1024;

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

/** Parse `/api/builds` | `/api/builds/<id>` | `/api/builds/<id>/code` | `/api/builds/<id>/trace`. */
function segments(url) {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", "builds", id?, "code"|"trace"?]
  return {
    id: parts[2] || null,
    code: parts[3] === "code",
    trace: parts[3] === "trace",
    extra: parts[3] && parts[3] !== "code" && parts[3] !== "trace",
  };
}

/** Entry point for `/api/builds*`; `src/index.js` routes it. */
export async function handleDesignBuild(request, env, url) {
  const userId = await currentUserId(env, request);
  if (!userId) return json({ error: "unauthenticated" }, 401);
  if (!env.DB) return json({ error: "no_database" }, 503);

  const { id, code, trace, extra } = segments(url);
  if (extra) return json({ error: "not_found" }, 404);

  if (!id && request.method === "POST") {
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
    // The project a build belongs to (D54), verified as the caller's own.
    const designId = body && typeof body.designId === "string" && body.designId !== ""
      ? body.designId.slice(0, 64)
      : null;
    if (designId) {
      let owned;
      try {
        owned = await env.DB.prepare("SELECT id FROM designs WHERE id = ? AND user_id = ?")
          .bind(designId, userId)
          .first();
      } catch {
        return json({ error: "storage_failed" }, 503);
      }
      if (!owned) return json({ error: "not_found" }, 404);
    }

    const result = await buildModule.build(spec);
    if (result.status === "refused") {
      return json({ error: "not_confirmed", reason: result.reason }, 422);
    }
    // Project-scoped id when a project is supplied (D54), so two projects may hold the same spec
    // without sharing one "latest build". Without a project the content-addressed id is unchanged.
    const storedId = designId ? await buildModule.sha256(`${result.buildId}:${designId}`) : result.buildId;

    const now = Date.now();
    try {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO builds
           (id, user_id, spec, spec_hash, manifest, ui, engine_source, test_report, generator_version, status, created_at, design_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          storedId, userId,
          JSON.stringify(spec), result.specHash,
          JSON.stringify(result.manifest), JSON.stringify(result.ui),
          result.engineSource, JSON.stringify(result.report),
          buildModule.GENERATOR_VERSION, result.status, now, designId,
        )
        .run();
    } catch {
      return json({ error: "storage_failed" }, 503);
    }

    return json({
      buildId: storedId,
      designId,
      status: result.status,
      specHash: result.specHash,
      report: result.report,
      manifest: result.manifest,
      ui: result.ui,
    });
  }

  // The latest build of one project (D54): the Studio restores the generated game into the preview
  // pane when a project is reopened, so the source travels with this owner-only read.
  const designId = url.searchParams.get("designId");
  if (!id && request.method === "GET" && designId) {
    let owned;
    let row;
    try {
      owned = await env.DB.prepare("SELECT id FROM designs WHERE id = ? AND user_id = ?")
        .bind(designId, userId)
        .first();
      if (!owned) return json({ error: "not_found" }, 404);
      // D57: the build history of a project — every build, newest first, with what it was asked to
      // change — so the Code tab can list the versions and open each one's trace.
      if (url.searchParams.get("all") === "1") {
        let listed;
        try {
          listed = await env.DB.prepare(
            `SELECT id, status, generator_version AS generatorVersion, created_at AS createdAt, test_report AS testReport
             FROM builds WHERE design_id = ? AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 20`,
          )
            .bind(designId, userId)
            .all();
        } catch {
          return json({ error: "storage_failed" }, 503);
        }
        const rows = Array.isArray(listed && listed.results) ? listed.results : [];
        const builds = rows.map((entry) => {
          let report = null;
          try {
            report = typeof entry.testReport === "string" ? JSON.parse(entry.testReport) : entry.testReport;
          } catch {
            report = null;
          }
          const compile = report && report.compile ? report.compile : {};
          return {
            buildId: entry.id,
            status: entry.status,
            generatorVersion: entry.generatorVersion,
            createdAt: entry.createdAt,
            model: typeof compile.model === "string" ? compile.model : null,
            instruction: typeof compile.instruction === "string" ? compile.instruction : "",
            changes: Array.isArray(compile.changes) ? compile.changes.slice(0, 20) : [],
            parentBuildId: typeof compile.parentBuildId === "string" ? compile.parentBuildId : null,
          };
        });
        return json({ builds });
      }
      row = await env.DB.prepare(
        `SELECT id, spec, spec_hash AS specHash, manifest, ui, engine_source AS engineSource,
                test_report AS testReport, generator_version AS generatorVersion, status,
                created_at AS createdAt, design_id AS designId
         FROM builds WHERE design_id = ? AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
        .bind(designId, userId)
        .first();
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
    if (!row) return json({ error: "not_found" }, 404);
    let manifest;
    let ui;
    let report;
    let spec;
    try {
      manifest = JSON.parse(row.manifest);
      ui = JSON.parse(row.ui);
      report = JSON.parse(row.testReport);
      spec = JSON.parse(row.spec);
    } catch {
      return json({ error: "unreadable_build" }, 500);
    }
    return json({
      buildId: row.id,
      designId: row.designId,
      status: row.status,
      specHash: row.specHash,
      generatorVersion: row.generatorVersion,
      createdAt: row.createdAt,
      spec,
      manifest,
      ui,
      engineSource: row.engineSource,
      report,
    });
  }

  if (id && request.method === "GET") {
    let row;
    try {
      row = await env.DB.prepare(
        `SELECT id, user_id AS userId, spec_hash AS specHash, manifest, ui,
                engine_source AS engineSource, test_report AS testReport,
                generator_version AS generatorVersion, status, created_at AS createdAt,
                prompt_system AS promptSystem, prompt_user AS promptUser, trace
         FROM builds WHERE id = ?`,
      )
        .bind(id)
        .first();
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
    // A build belongs to its author until it is published (P1 makes a published artifact public).
    if (!row || row.userId !== userId) return json({ error: "not_found" }, 404);

    let manifest;
    let ui;
    let report;
    try {
      manifest = JSON.parse(row.manifest);
      ui = JSON.parse(row.ui);
      report = JSON.parse(row.testReport);
    } catch {
      return json({ error: "unreadable_build" }, 500);
    }

    if (trace) {
      // D57/D58: the prompt that produced the code, what the model thought, and the restatement —
      // owner only, like the code itself. A build stored before the migration has no trace.
      let parsed = null;
      try {
        parsed = typeof row.trace === "string" ? JSON.parse(row.trace) : (row.trace || null);
      } catch {
        parsed = null;
      }
      return json({
        buildId: row.id,
        status: row.status,
        promptSystem: row.promptSystem || null,
        promptUser: row.promptUser || null,
        trace: parsed,
        report,
      });
    }

    if (code) {
      const files = buildModule.files({
        ok: true,
        engineSource: row.engineSource,
        manifest,
        ui,
        report,
      });
      return json({ buildId: row.id, status: row.status, files });
    }

    return json({
      buildId: row.id,
      status: row.status,
      specHash: row.specHash,
      generatorVersion: row.generatorVersion,
      createdAt: row.createdAt,
      manifest,
      ui,
      report,
    });
  }

  return json({ error: "method_not_allowed" }, 405);
}

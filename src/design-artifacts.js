/**
 * Published artifacts (`/api/artifacts`, D48): the "定型" step of the pipeline.
 *
 * A build is private to its author; publishing freezes it into an immutable artifact that another
 * client can read, fork and upgrade later. An artifact points at a tested build and carries the
 * provenance (generator version + the build's test report), so "it passed" is shipped with it.
 *
 *   POST /api/artifacts                 { buildId, title?, parentArtifactId? } → publish (auth)
 *   GET  /api/artifacts/<id>            → spec + manifest + ui + report (public, published)
 *   GET  /api/artifacts/<id>/code       → engine.js + manifest + ui + report (public)
 *   POST /api/artifacts/<id>/fork       → copy the spec into the caller's draft (auth)
 *   GET  /api/artifacts/<id>/lineage    → the parent chain (public)
 *
 * Publishing is idempotent: the artifact id is derived from (build, publisher). A build that is not
 * `tested` is refused (422) — the test report is the acceptance gate, not the author's word.
 * `src/` stays ESM; storage is D1 (an R2 move for large bundles is a later swap).
 */
import { createAuth } from "./auth.js";
import buildModule from "../promptplay/build.js";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_TITLE = 120;
const MAX_LINEAGE = 20;

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

/** Verify the session (publishing and forking are account actions, D14); reads are public. */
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

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/** `/api/artifacts` | `/api/artifacts/<id>` | `/api/artifacts/<id>/<action>`. */
function segments(url) {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", "artifacts", id?, action?]
  return { id: parts[2] || null, action: parts[3] || null, extra: parts[4] || null };
}

function buildRow(env, id) {
  return env.DB.prepare(
    `SELECT id, user_id AS userId, spec, spec_hash AS specHash, manifest, ui,
            engine_source AS engineSource, test_report AS testReport,
            generator_version AS generatorVersion, status, created_at AS createdAt
     FROM builds WHERE id = ?`,
  )
    .bind(id)
    .first();
}

function artifactRow(env, id) {
  return env.DB.prepare(
    `SELECT id, build_id AS buildId, user_id AS userId, title, spec_hash AS specHash,
            parent_artifact_id AS parentArtifactId, provenance, created_at AS createdAt
     FROM artifacts WHERE id = ?`,
  )
    .bind(id)
    .first();
}

async function loadArtifact(env, id) {
  const artifact = await artifactRow(env, id);
  if (!artifact) return null;
  const build = await buildRow(env, artifact.buildId);
  if (!build) return null;
  return { artifact, build };
}

/** Entry point for `/api/artifacts*`; `src/index.js` routes it. */
export async function handleDesignArtifacts(request, env, url) {
  if (!env.DB) return json({ error: "no_database" }, 503);
  const { id, action, extra } = segments(url);
  if (extra) return json({ error: "not_found" }, 404);

  // Publish (auth): a tested build becomes an immutable artifact.
  if (!id && request.method === "POST") {
    const userId = await currentUserId(env, request);
    if (!userId) return json({ error: "unauthenticated" }, 401);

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
    const buildId = typeof body.buildId === "string" ? body.buildId : "";
    if (!buildId) return json({ error: "bad_build" }, 400);

    let build;
    try {
      build = await buildRow(env, buildId);
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
    // A build belongs to its author; publishing someone else's build is a 404, not a 403 (no leak).
    if (!build || build.userId !== userId) return json({ error: "not_found" }, 404);
    if (build.status !== "tested") return json({ error: "build_not_tested" }, 422);

    const parent = typeof body.parentArtifactId === "string" && body.parentArtifactId
      ? body.parentArtifactId
      : null;
    if (parent) {
      let exists;
      try {
        exists = await artifactRow(env, parent);
      } catch {
        return json({ error: "storage_failed" }, 503);
      }
      if (!exists) return json({ error: "bad_parent" }, 400);
    }

    const manifest = parseJson(build.manifest, {});
    const title = (typeof body.title === "string" ? body.title.trim() : "").slice(0, MAX_TITLE)
      || (manifest && manifest.name)
      || "Untitled";
    const artifactId = await buildModule.sha256(`${build.id}:${userId}`);
    const now = Date.now();
    const provenance = {
      generatorVersion: build.generatorVersion,
      report: parseJson(build.testReport, null),
      publishedAt: now,
      publishedBy: userId,
    };
    try {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO artifacts
           (id, build_id, user_id, title, spec_hash, parent_artifact_id, provenance, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(artifactId, build.id, userId, title, build.specHash, parent, JSON.stringify(provenance), now)
        .run();
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
    return json({ artifactId, buildId: build.id, specHash: build.specHash, title });
  }

  // Public read: the published artifact, its spec and its test report (not the code — /code is).
  if (id && request.method === "GET" && !action) {
    let loaded;
    try {
      loaded = await loadArtifact(env, id);
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
    if (!loaded) return json({ error: "not_found" }, 404);
    const { artifact, build } = loaded;
    return json({
      artifact: {
        id: artifact.id,
        buildId: artifact.buildId,
        title: artifact.title,
        specHash: artifact.specHash,
        parentArtifactId: artifact.parentArtifactId,
        createdAt: artifact.createdAt,
      },
      spec: parseJson(build.spec, null),
      manifest: parseJson(build.manifest, null),
      ui: parseJson(build.ui, null),
      report: parseJson(build.testReport, null),
      provenance: parseJson(artifact.provenance, null),
      generatorVersion: build.generatorVersion,
    });
  }

  // The code a client downloads to modify/upgrade, or to run in its own sandbox (P2).
  if (id && action === "code" && request.method === "GET") {
    let loaded;
    try {
      loaded = await loadArtifact(env, id);
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
    if (!loaded) return json({ error: "not_found" }, 404);
    const { artifact, build } = loaded;
    const files = buildModule.files({
      ok: true,
      engineSource: build.engineSource,
      manifest: parseJson(build.manifest, {}),
      ui: parseJson(build.ui, {}),
      report: parseJson(build.testReport, null),
    });
    return json({ artifactId: artifact.id, buildId: build.id, files });
  }

  // Fork (auth): the artifact's spec becomes the caller's draft. The ledger starts empty on purpose:
  // the decisions are the original author's, so the forker must confirm them (D37).
  if (id && action === "fork" && request.method === "POST") {
    const userId = await currentUserId(env, request);
    if (!userId) return json({ error: "unauthenticated" }, 401);
    let loaded;
    try {
      loaded = await loadArtifact(env, id);
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
    if (!loaded) return json({ error: "not_found" }, 404);
    const { artifact, build } = loaded;
    const spec = parseJson(build.spec, null);
    if (!spec) return json({ error: "unreadable_build" }, 500);

    // A fork is its own project (D54): the Studio lists it, and the forker's existing work is never
    // overwritten. Forking the same artifact twice returns the project that already came from it.
    let existing;
    try {
      existing = await env.DB.prepare(
        "SELECT id FROM designs WHERE user_id = ? AND parent_artifact_id = ? LIMIT 1",
      )
        .bind(userId, artifact.id)
        .first();
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
    if (existing) {
      return json({ ok: true, designId: existing.id, parentArtifactId: artifact.id, spec });
    }

    const manifest = parseJson(build.manifest, {});
    const title = (artifact.title || (manifest && manifest.name) || "").slice(0, 120) || null;
    const designId = crypto.randomUUID();
    const now = Date.now();
    try {
      // `title` is appended, so the parent-artifact position stays stable for older readers.
      await env.DB.prepare(
        `INSERT INTO designs
           (id, user_id, spec, ledger, phase, language, notes, created_at, updated_at, parent_artifact_id, title)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          designId, userId,
          JSON.stringify(spec), JSON.stringify({ fields: {} }),
          "wait", null, "[]", now, now, artifact.id, title,
        )
        .run();
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
    return json({ ok: true, designId, parentArtifactId: artifact.id, spec });
  }

  // Lineage: the parent chain, for "what was this upgraded from".
  if (id && action === "lineage" && request.method === "GET") {
    const lineage = [];
    let current = id;
    try {
      while (current && lineage.length < MAX_LINEAGE) {
        const artifact = await artifactRow(env, current);
        if (!artifact) break;
        lineage.push({
          id: artifact.id,
          buildId: artifact.buildId,
          title: artifact.title,
          parentArtifactId: artifact.parentArtifactId,
          createdAt: artifact.createdAt,
        });
        current = artifact.parentArtifactId;
      }
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
    if (lineage.length === 0) return json({ error: "not_found" }, 404);
    return json({ lineage });
  }

  return json({ error: "method_not_allowed" }, 405);
}

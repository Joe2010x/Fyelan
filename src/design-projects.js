/**
 * The Studio project endpoints (`/api/designs`, D54): the left-hand list of games a signed-in user
 * is building.
 *
 * A design used to be "the one draft" — the table had a UNIQUE index on user_id and the endpoint was
 * a single upsert. The Studio gives every requirement its own project: its own conversation, its own
 * checklist, its own generated build and its own code notes. This module is the collection's only
 * reader/writer; the legacy `/api/design/session` now delegates here so both surfaces agree.
 *
 *   GET    /api/designs            → the project list (metadata only, newest first)
 *   POST   /api/designs            → create an empty project
 *   GET    /api/designs/<id>       → one project (spec + ledger + notes + latest build)
 *   PUT    /api/designs/<id>       → save the draft
 *   DELETE /api/designs/<id>       → delete the project (published artifacts stay public)
 *
 * Ownership is enforced on every row: another user's project is a 404, never a 403 (no existence
 * leak). A guest gets 401 and a deployment without D1 gets 503, exactly as the draft endpoint did.
 * `src/` stays ESM.
 */
import schema from "../promptplay/schema.js";
import {
  cleanTitle,
  cleanWrite,
  currentUserId,
  json,
  mechanicOf,
  parseRow,
  MAX_BODY_BYTES,
  MAX_PROJECTS,
} from "./design-draft.js";

function segments(url) {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", "designs", id?]
  return { id: parts[2] || null, extra: parts[3] || null };
}

function buildId(row) {
  return row && typeof row.id === "string" ? row.id : null;
}

/** The newest build for a project: what the preview pane restores when the project is reopened. */
async function latestBuild(env, designId) {
  try {
    return await env.DB.prepare(
      `SELECT id, status FROM builds WHERE design_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
      .bind(designId)
      .first();
  } catch {
    return null;
  }
}

/** One stored row → the full design shape the page restores. */
function projectFromRow(row, latest) {
  const parsed = parseRow(row);
  if (!parsed) return null;
  return {
    id: row.id,
    title: row.title || null,
    mechanic: row.mechanic || mechanicOf(parsed.spec),
    ...parsed,
    latestBuildId: buildId(latest),
    latestBuildStatus: latest ? latest.status || null : null,
  };
}

const DESIGN_COLUMNS = `id, title, mechanic, spec, ledger, phase, language, notes, transcript,
         parent_artifact_id AS parentArtifactId, updated_at AS updatedAt`;

/** The list the sidebar renders: metadata only, so a page load never downloads 50 specs. */
export async function listDesigns(env, userId) {
  const { results } = await env.DB.prepare(
    `SELECT id, title, mechanic, phase, updated_at AS updatedAt
       FROM designs WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?`,
  )
    .bind(userId, MAX_PROJECTS)
    .all();
  const rows = Array.isArray(results) ? results : [];
  const designs = [];
  for (const row of rows) {
    const latest = await latestBuild(env, row.id);
    designs.push({
      id: row.id,
      title: row.title || null,
      mechanic: row.mechanic || null,
      phase: row.phase || "wait",
      updatedAt: Number(row.updatedAt) || null,
      latestBuildId: buildId(latest),
      latestBuildStatus: latest ? latest.status || null : null,
    });
  }
  return designs;
}

/** One project (owner only); null when it does not exist or belongs to someone else. */
export async function getDesign(env, userId, id) {
  const row = await env.DB.prepare(
    `SELECT ${DESIGN_COLUMNS} FROM designs WHERE id = ? AND user_id = ?`,
  )
    .bind(id, userId)
    .first();
  if (!row) return null;
  const latest = await latestBuild(env, id);
  return projectFromRow(row, latest);
}


/** Create an empty project. The cap keeps one account from filling the table. */
export async function createDesign(env, userId, { title = null } = {}) {
  const counted = await env.DB.prepare("SELECT COUNT(*) AS n FROM designs WHERE user_id = ?")
    .bind(userId)
    .first();
  const count = Number(counted && counted.n) || 0;
  if (count >= MAX_PROJECTS) return { error: "too_many_projects" };

  const id = crypto.randomUUID();
  const now = Date.now();
  const spec = schema.emptyDesign();
  await env.DB.prepare(
    `INSERT INTO designs
       (id, user_id, title, mechanic, spec, ledger, phase, language, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id, userId, cleanTitle(title), mechanicOf(spec),
      JSON.stringify(spec), JSON.stringify({ fields: {} }), "wait", null, "[]", now, now,
    )
    .run();
  return {
    id,
    title: cleanTitle(title),
    mechanic: mechanicOf(spec),
    spec,
    ledger: { fields: {} },
    phase: "wait",
    language: null,
    notes: [],
    transcript: [],
    parentArtifactId: null,
    updatedAt: now,
    latestBuildId: null,
    latestBuildStatus: null,
  };
}

/** Save one project; `null` when it is not the caller's. A malformed design is refused (422). */
export async function saveDesign(env, userId, id, body) {
  const existing = await env.DB.prepare(
    "SELECT id, title FROM designs WHERE id = ? AND user_id = ?",
  )
    .bind(id, userId)
    .first();
  if (!existing) return null;

  const clean = cleanWrite(body);
  if (!clean) return { error: "invalid_design" };
  const title = body && body.title === undefined ? existing.title || null : cleanTitle(body && body.title);
  const mechanic = mechanicOf(clean.spec);
  const now = Date.now();
  await env.DB.prepare(
    `UPDATE designs
        SET spec = ?, ledger = ?, phase = ?, language = ?, notes = ?, transcript = ?, title = ?, mechanic = ?, updated_at = ?
      WHERE id = ? AND user_id = ?`,
  )
    .bind(
      JSON.stringify(clean.spec), JSON.stringify(clean.ledger),
      clean.phase, clean.language, JSON.stringify(clean.notes), JSON.stringify(clean.transcript),
      title, mechanic, now,
      id, userId,
    )
    .run();
  return { ok: true, updatedAt: now, id, title, mechanic };
}

/**
 * Delete a project. A build that a published artifact points at is kept: publishing froze it (D48),
 * and deleting the project may not break the public artifact. Everything else follows the project.
 */
export async function deleteDesign(env, userId, id) {
  const existing = await env.DB.prepare(
    "SELECT id FROM designs WHERE id = ? AND user_id = ?",
  )
    .bind(id, userId)
    .first();
  if (!existing) return null;
  try {
    await env.DB.prepare(
      `DELETE FROM builds
        WHERE design_id = ? AND id NOT IN (SELECT build_id FROM artifacts)`,
    )
      .bind(id)
      .run();
  } catch {
    // A deployment without the builds/artifacts tables still has to be able to delete a design.
  }
  await env.DB.prepare("DELETE FROM designs WHERE id = ? AND user_id = ?").bind(id, userId).run();
  return { ok: true };
}

async function readBody(request) {
  let raw;
  try {
    raw = await request.text();
  } catch {
    return { error: json({ error: "bad_body" }, 400) };
  }
  if (raw.length > MAX_BODY_BYTES) return { error: json({ error: "too_large" }, 413) };
  if (raw.trim() === "") return { body: {} };
  try {
    return { body: JSON.parse(raw) };
  } catch {
    return { error: json({ error: "bad_json" }, 400) };
  }
}

/** Entry point for `/api/designs*`; `src/index.js` routes it. */
export async function handleDesignProjects(request, env, url) {
  const userId = await currentUserId(env, request);
  if (!userId) return json({ error: "unauthenticated" }, 401);
  if (!env.DB) return json({ error: "no_database" }, 503);

  const { id, extra } = segments(url);
  if (extra) return json({ error: "not_found" }, 404);

  try {
    if (!id && request.method === "GET") {
      return json({ designs: await listDesigns(env, userId) });
    }

    if (!id && request.method === "POST") {
      const parsedBody = await readBody(request);
      if (parsedBody.error) return parsedBody.error;
      const created = await createDesign(env, userId, parsedBody.body || {});
      if (created.error) return json({ error: created.error }, 422);
      return json({ design: created });
    }

    if (id && request.method === "GET") {
      const design = await getDesign(env, userId, id);
      if (!design) return json({ error: "not_found" }, 404);
      return json({ design });
    }

    if (id && request.method === "PUT") {
      const parsedBody = await readBody(request);
      if (parsedBody.error) return parsedBody.error;
      const saved = await saveDesign(env, userId, id, parsedBody.body);
      if (!saved) return json({ error: "not_found" }, 404);
      if (saved.error) return json({ error: saved.error }, 422);
      return json(saved);
    }

    if (id && request.method === "DELETE") {
      const removed = await deleteDesign(env, userId, id);
      if (!removed) return json({ error: "not_found" }, 404);
      return json(removed);
    }
  } catch {
    return json({ error: "storage_failed" }, 503);
  }

  return json({ error: "method_not_allowed" }, 405);
}

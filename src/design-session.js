/**
 * The legacy draft endpoint (`/api/design/session`): save and restore "the current design".
 *
 * Until D54 a design was the one draft: `designs` had a UNIQUE index on user_id and this endpoint
 * was its only reader/writer. The Studio now owns many projects (`/api/designs`), so this file is a
 * one-release compatibility layer in front of them: `GET` is the most recently updated project,
 * `PUT` saves that project (creating one when the account has none), and `DELETE` removes it.
 *
 * It stays for cached pages and for the promise the old page made ("draft saved"), and it keeps the
 * exact error vocabulary the page already handles: 401 without a session, 503 without D1, 413 for an
 * oversized body, 422 for a design that cannot be generated. `src/` stays ESM.
 */
import { cleanWrite, currentUserId, json, MAX_BODY_BYTES } from "./design-draft.js";
import { createDesign, deleteDesign, getDesign, saveDesign } from "./design-projects.js";

/** The project a legacy page means by "the draft": the one updated last. */
async function latestId(env, userId) {
  const row = await env.DB.prepare(
    "SELECT id FROM designs WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1",
  )
    .bind(userId)
    .first();
  return row && typeof row.id === "string" ? row.id : null;
}

/** Entry point for `/api/design/session`; `src/index.js` routes it. */
export async function handleDesignSession(request, env) {
  const userId = await currentUserId(env, request);
  if (!userId) return json({ error: "unauthenticated" }, 401);
  // No D1 binding: the page must still work, so this is "no draft" with a reason, not a crash.
  if (!env.DB) return json({ error: "no_database" }, 503);

  if (request.method === "GET") {
    try {
      const id = await latestId(env, userId);
      if (!id) return json({ design: null });
      const design = await getDesign(env, userId, id);
      return json({ design: design || null });
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
  }

  if (request.method === "PUT") {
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
    // Validate before creating: a malformed write must not leave an empty project behind.
    if (!cleanWrite(body)) return json({ error: "invalid_design" }, 422);

    try {
      const id = (await latestId(env, userId)) || null;
      if (id) {
        const saved = await saveDesign(env, userId, id, body);
        if (!saved) return json({ error: "storage_failed" }, 503);
        if (saved.error) return json({ error: saved.error }, 422);
        return json({ ok: true, updatedAt: saved.updatedAt, designId: id });
      }
      const created = await createDesign(env, userId, { title: body && body.title });
      if (created.error) return json({ error: created.error }, 422);
      const saved = await saveDesign(env, userId, created.id, body);
      if (!saved || saved.error) return json({ error: "storage_failed" }, 503);
      return json({ ok: true, updatedAt: saved.updatedAt, designId: created.id });
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
  }

  // Reset (D46): clear the design the legacy page is looking at. The page resets locally either way,
  // so this only has to report whether the server copy is really gone.
  if (request.method === "DELETE") {
    try {
      const id = await latestId(env, userId);
      if (!id) return json({ ok: true });
      const removed = await deleteDesign(env, userId, id);
      return removed ? json({ ok: true }) : json({ error: "storage_failed" }, 503);
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
  }

  return json({ error: "method_not_allowed" }, 405);
}

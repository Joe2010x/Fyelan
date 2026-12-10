/**
 * The design draft endpoint (`/api/design/session`): save and restore a PromptPlay design.
 *
 * The design used to be page memory only — a refresh lost it, and the "draft saved" line was a claim
 * with nothing behind it. A draft is account data, so it lives in D1 (one per signed-in user) next to
 * the profile, and this endpoint is its only reader and writer (D38).
 *
 * What is stored: the `spec` (the design contract, promptplay/schema.js), the `ledger` (who decided
 * what, promptplay/ledger.js), the FSM `phase`, the conversation `language`, and the `notes` the user
 * left on lines of the generated code (D46). The spec is validated here with the same `validateShape`
 * the generator uses, so a draft that cannot be generated is refused rather than saved — a
 * half-restored session is worse than a fresh one.
 *
 * `GET` is the restore (a design or `null`); `PUT` is the upsert; `DELETE` is the reset. A guest gets
 * 401, a deployment without the D1 binding gets 503, and the page treats both as "no draft" and stays
 * usable. `src/` stays ESM.
 */
import { createAuth } from "./auth.js";
import schema from "../promptplay/schema.js";

// A design is small (a page of JSON); 64 KB is generous and keeps one client from filling the table.
const MAX_BODY_BYTES = 64 * 1024;
const PHASES = new Set(["greet", "wait", "collect", "stall", "confirm", "review", "exit"]);
const MAX_LANGUAGE = 16;
// Code review notes (D46): a small, bounded list anchored to a file + line of the generated listing.
const NOTE_FILES = new Set(["design.json", "manifest.json", "ui.json", "engine.js"]);
const MAX_NOTES = 50;
const MAX_NOTE_CHARS = 500;
const MAX_SNIPPET_CHARS = 200;

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

/**
 * Notes are the user's own words about generated code. They are not part of the design contract, so
 * this endpoint is the only thing that validates them: an allow-listed file, a positive line, bounded
 * text, and a snippet kept for when a later engine update moves the line (drift is accepted, D46).
 */
function cleanNotes(value) {
  if (!Array.isArray(value)) return [];
  const notes = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const file = NOTE_FILES.has(entry.file) ? entry.file : null;
    const line = Number(entry.line);
    const text = typeof entry.text === "string" ? entry.text.trim().slice(0, MAX_NOTE_CHARS) : "";
    if (!file || !Number.isInteger(line) || line < 1 || text === "") continue;
    notes.push({
      file,
      line,
      text,
      snippet: typeof entry.snippet === "string" ? entry.snippet.trim().slice(0, MAX_SNIPPET_CHARS) : "",
    });
    if (notes.length >= MAX_NOTES) break;
  }
  return notes;
}

/** Verify the session (the design page is login-gated, D14); a draft attaches to an account. */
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

/** A stored row → the shape the page expects, tolerant of a row written by an older version. */
function parseRow(row) {
  let spec = null;
  let ledger = null;
  let notes = [];
  try {
    spec = JSON.parse(row.spec);
  } catch {
    return null;
  }
  try {
    ledger = JSON.parse(row.ledger);
  } catch {
    ledger = null;
  }
  try {
    notes = row.notes ? cleanNotes(JSON.parse(row.notes)) : [];
  } catch {
    notes = [];
  }
  if (!spec || typeof spec !== "object" || !schema.validateShape(spec).ok) return null;
  return {
    spec,
    ledger: ledger && typeof ledger === "object" && ledger.fields ? ledger : { fields: {} },
    phase: PHASES.has(row.phase) ? row.phase : "wait",
    language: typeof row.language === "string" ? row.language : null,
    notes,
    parentArtifactId: typeof row.parentArtifactId === "string" ? row.parentArtifactId : null,
    updatedAt: Number(row.updatedAt) || null,
  };
}

/** The cleaned write: a valid spec, a ledger object, a known phase, a short language and safe notes. */
function cleanWrite(body) {
  if (!body || typeof body !== "object") return null;
  const spec = body.spec;
  if (!spec || typeof spec !== "object" || !schema.validateShape(spec).ok) return null;
  const ledger = body.ledger && typeof body.ledger === "object" && typeof body.ledger.fields === "object"
    ? body.ledger
    : { fields: {} };
  return {
    spec,
    ledger,
    phase: PHASES.has(body.phase) ? body.phase : "wait",
    language: typeof body.language === "string" ? body.language.slice(0, MAX_LANGUAGE) : null,
    notes: cleanNotes(body.notes),
  };
}

/** Entry point for `/api/design/session`; `src/index.js` routes it. */
export async function handleDesignSession(request, env) {
  const userId = await currentUserId(env, request);
  if (!userId) return json({ error: "unauthenticated" }, 401);
  // No D1 binding: the page must still work, so this is "no draft" with a reason, not a crash.
  if (!env.DB) return json({ error: "no_database" }, 503);

  if (request.method === "GET") {
    try {
      const row = await env.DB.prepare(
        `SELECT spec, ledger, phase, language, notes, parent_artifact_id AS parentArtifactId,
                updated_at AS updatedAt
         FROM designs WHERE user_id = ?`,
      )
        .bind(userId)
        .first();
      return json({ design: row ? parseRow(row) : null });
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
    const clean = cleanWrite(body);
    if (!clean) return json({ error: "invalid_design" }, 422);

    const now = Date.now();
    try {
      await env.DB.prepare(
        `INSERT INTO designs (id, user_id, spec, ledger, phase, language, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           spec = excluded.spec,
           ledger = excluded.ledger,
           phase = excluded.phase,
           language = excluded.language,
           notes = excluded.notes,
           updated_at = excluded.updated_at`,
      )
        .bind(
          crypto.randomUUID(), userId,
          JSON.stringify(clean.spec), JSON.stringify(clean.ledger),
          clean.phase, clean.language, JSON.stringify(clean.notes), now, now,
        )
        .run();
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
    return json({ ok: true, updatedAt: now });
  }

  // Reset (D46): clear the whole design, including the saved draft. The page resets locally either
  // way, so this only has to report whether the server copy is really gone.
  if (request.method === "DELETE") {
    try {
      await env.DB.prepare("DELETE FROM designs WHERE user_id = ?").bind(userId).run();
    } catch {
      return json({ error: "storage_failed" }, 503);
    }
    return json({ ok: true });
  }

  return json({ error: "method_not_allowed" }, 405);
}

/**
 * Shared draft helpers for the design endpoints (D38 / D54).
 *
 * A design row is the same shape whether it is read by the legacy single-draft endpoint
 * (`/api/design/session`) or by the Studio's project endpoints (`/api/designs`). The validation
 * rules are also the same — a spec must pass `validateShape`, a phase must be known, notes must be
 * an allow-listed file + line + bounded text — so they live here once instead of drifting in two
 * handlers.
 *
 * `src/` stays ESM; the design contract itself is the UMD module `promptplay/schema.js`.
 */
import { createAuth } from "./auth.js";
import schema from "../promptplay/schema.js";

// A design is small (a page of JSON); 64 KB is generous and keeps one client from filling the table.
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_TITLE = 120;
export const MAX_MECHANIC = 40;
export const MAX_PROJECTS = 50;
export const PHASES = new Set(["greet", "wait", "collect", "stall", "confirm", "review", "exit"]);
export const MAX_LANGUAGE = 16;
// Code review notes (D46): a small, bounded list anchored to a file + line of the generated listing.
export const NOTE_FILES = new Set(["design.json", "manifest.json", "ui.json", "engine.js"]);
export const MAX_NOTES = 50;
export const MAX_NOTE_CHARS = 500;
export const MAX_SNIPPET_CHARS = 200;
// The conversation (D55): a bounded transcript, not an archive. User lines are kept verbatim
// (they are the intent), assistant lines are capped; the whole list is capped by bytes. The caps
// keep the *newest* lines (D57): the instruction the user just gave is the one the compiler needs.
export const MAX_TRANSCRIPT = 120;
export const MAX_TRANSCRIPT_CHARS = 4000;
export const MAX_TRANSCRIPT_BYTES = 64000;

export function json(data, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

/** Verify the session (the design pages are login-gated, D14). */
export async function currentUserId(env, request) {
  try {
    const session = typeof env.getSession === "function"
      ? await env.getSession(request.headers)
      : await createAuth(env).api.getSession({ headers: request.headers });
    return session?.user?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Notes are the user's own words about generated code. They are not part of the design contract, so
 * this is the only thing that validates them: an allow-listed file, a positive line, bounded text,
 * and a snippet kept for when a later engine update moves the line (drift is accepted, D46).
 */
export function cleanNotes(value) {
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

/** A project name: trimmed and bounded; null means "fall back to the spec's name". */
export function cleanTitle(value) {
  if (typeof value !== "string") return null;
  const title = value.trim().slice(0, MAX_TITLE);
  return title === "" ? null : title;
}

/**
 * The conversation, bounded (D55): an array of `{ role: "user"|"spark", text }`. Only those two
 * roles survive, empty lines are dropped, text is capped per entry and the whole list is capped by
 * an approximate byte budget — so a long chat cannot fill the row or the generation prompt.
 *
 * The budget keeps the NEWEST lines (D57): walking from the end and reversing back into
 * chronological order means a long conversation drops its oldest small talk instead of the message
 * the user just sent (which is exactly what the old first-wins loop did).
 */
export function cleanTranscript(value) {
  if (!Array.isArray(value)) return [];
  const kept = [];
  let bytes = 0;
  for (let index = value.length - 1; index >= 0; index -= 1) {
    const entry = value[index];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const role = entry.role === "user" ? "user" : entry.role === "spark" ? "spark" : null;
    if (!role) continue;
    const text = typeof entry.text === "string" ? entry.text.trim().slice(0, MAX_TRANSCRIPT_CHARS) : "";
    if (text === "") continue;
    const size = text.length * 2 + 24;
    if (bytes + size > MAX_TRANSCRIPT_BYTES) break;
    bytes += size;
    kept.push({ role, text });
    if (kept.length >= MAX_TRANSCRIPT) break;
  }
  return kept.reverse();
}

/** The mechanic a list can draw an icon for, without loading the whole spec. */
export function mechanicOf(spec) {
  const kind = spec && spec.rules && spec.rules.mechanicKind;
  return typeof kind === "string" && kind !== "" ? kind.slice(0, MAX_MECHANIC) : null;
}

/** A stored row → the shape the page expects, tolerant of a row written by an older version. */
export function parseRow(row) {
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
  let transcript = [];
  try {
    transcript = row.transcript ? cleanTranscript(JSON.parse(row.transcript)) : [];
  } catch {
    transcript = [];
  }
  if (!spec || typeof spec !== "object" || !schema.validateShape(spec).ok) return null;
  return {
    spec,
    ledger: ledger && typeof ledger === "object" && ledger.fields ? ledger : { fields: {} },
    phase: PHASES.has(row.phase) ? row.phase : "wait",
    language: typeof row.language === "string" ? row.language : null,
    notes,
    transcript,
    parentArtifactId: typeof row.parentArtifactId === "string" ? row.parentArtifactId : null,
    updatedAt: Number(row.updatedAt) || null,
  };
}

/** The cleaned write: a valid spec, a ledger object, a known phase, a short language and safe notes. */
export function cleanWrite(body) {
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
    transcript: cleanTranscript(body.transcript),
  };
}

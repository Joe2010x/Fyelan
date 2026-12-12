/**
 * Operational events (M0).
 *
 * The admin overview has to answer three questions: how many people signed in, how many games were
 * built, and were there errors. None of those can be reconstructed after the fact, so sign-up,
 * sign-in, API failures and admin actions are recorded from the day this module lands.
 *
 * Rules, all of them deliberate:
 *   - recording is **best-effort**: it never throws, never changes a response, and is a no-op when
 *     the database is not configured (a deployment without D1 keeps working);
 *   - every field is bounded, so one bad request cannot grow a row without limit;
 *   - no IP address and no email is stored — the user id is enough and less personal;
 *   - the write is handed to `ctx.waitUntil` when a Worker context exists, so a response does not
 *     wait for the log.
 *
 * `src/` stays ESM; tests `require()` this module (Node 26 supports `require()` of ESM, the same
 * way `tests/design-projects.test.js` loads `src/design-projects.js`).
 */

export const RETENTION_DAYS = 90;
const MAX_KIND = 24;
const MAX_ROUTE = 80;
const MAX_CODE = 40;
const MAX_DETAIL = 500;
const MAX_USER = 64;
const DAY_MS = 24 * 60 * 60 * 1000;

function text(value, max) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed.slice(0, max);
}

function intOrNull(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : null;
}

/** A detail blob is JSON text, bounded; a string stays a string (already-formatted detail). */
function detailText(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value.slice(0, MAX_DETAIL) || null;
  try {
    const encoded = JSON.stringify(value);
    return typeof encoded === "string" ? encoded.slice(0, MAX_DETAIL) : null;
  } catch {
    return null;
  }
}

/**
 * A bounded route label: `/api/designs/<id>` → `/api/designs/*`, `/g/<slug>` → `/g/*`.
 * Keeping ids out of the column is what makes "group by route" a useful admin view.
 */
export function routeName(pathname) {
  const parts = String(pathname || "/").split("/").filter(Boolean);
  if (parts.length === 0) return "/";
  const keep = parts[0] === "api" ? 2 : 1;
  const kept = parts.slice(0, keep);
  return `/${kept.join("/")}${parts.length > keep ? "/*" : ""}`;
}

/**
 * Record one event. Returns a promise that resolves to `true` when the row was written, `false`
 * when storage refused it, and `null` when there was nothing to write or no database.
 */
export function recordEvent(env, ctx, event = {}) {
  try {
    if (!env || !env.DB || !event || typeof event !== "object") return Promise.resolve(null);
    const kind = text(event.kind, MAX_KIND);
    if (!kind) return Promise.resolve(null);

    const row = [
      crypto.randomUUID(),
      kind,
      text(event.route, MAX_ROUTE),
      intOrNull(event.status),
      text(event.code, MAX_CODE),
      text(event.userId, MAX_USER),
      detailText(event.detail),
      Date.now(),
    ];

    const write = env.DB.prepare(
      `INSERT INTO site_events (id, kind, route, status, code, user_id, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(...row)
      .run()
      .then(() => true)
      .catch(() => false);

    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(write);
    return write;
  } catch {
    return Promise.resolve(null);
  }
}

/**
 * One place that turns a failed `/api/*` response into an `error` event. A 4xx is a client mistake
 * and is not an incident; a 5xx is. The body is read from a clone, so the caller's response is
 * untouched, and the event carries the endpoint's own error code (`storage_failed`, …).
 */
export function noteResponseError(env, ctx, url, response) {
  try {
    if (!url || !response || !String(url.pathname || "").startsWith("/api/")) return null;
    if (Number(response.status) < 500) return null;

    const route = routeName(url.pathname);
    if (typeof response.clone !== "function") {
      return recordEvent(env, ctx, { kind: "error", route, status: response.status, code: "unreadable" });
    }

    const write = response
      .clone()
      .json()
      .then((body) => (body && typeof body.error === "string" ? body.error : null))
      .catch(() => null)
      .then((code) => recordEvent(env, ctx, { kind: "error", route, status: response.status, code }));

    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(write);
    return write;
  } catch {
    return null;
  }
}

/** Delete events older than the retention window. The daily cron calls this; tests call it too. */
export async function pruneEvents(env, options = {}) {
  try {
    if (!env || !env.DB) return 0;
    const days = Number.isFinite(Number(options.days)) ? Number(options.days) : RETENTION_DAYS;
    const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
    const cutoff = now - Math.max(1, Math.trunc(days)) * DAY_MS;
    const result = await env.DB.prepare("DELETE FROM site_events WHERE created_at < ?").bind(cutoff).run();
    return Number(result && result.meta && result.meta.changes) || 0;
  } catch {
    return 0;
  }
}

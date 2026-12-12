/**
 * The admin API (`/api/admin/*`) — Unit B of `docs/roadmap-admin-games-modes.md`.
 *
 *   GET    /api/admin/overview                  users, sessions, logins, games, errors, runtime health
 *   GET    /api/admin/users?q=&page=            users with counts, newest first
 *   POST   /api/admin/users/<id>/ban            { reason? } — ban and remove the target's sessions
 *   POST   /api/admin/users/<id>/unban          clear the ban
 *   POST   /api/admin/users/<id>/reset-password one temporary password, revoked sessions
 *   DELETE /api/admin/users/<id>                remove the account and everything it owns
 *   GET    /api/admin/events?kind=&limit=       the operational event log
 *
 * Access is `role = 'admin'` in D1, or an email in `ADMIN_EMAILS` (promoted on the first request).
 * The role is read from the database rather than trusted from the session payload, and every action
 * writes one `admin_action` event. A target is 404 when unknown; the caller may not ban or delete
 * themselves. The account operations go through better-auth's admin plugin, so the library keeps
 * owning sessions, password hashes and bans.
 *
 * `src/` stays ESM.
 */
import { createAuth } from "./auth.js";
import { recordEvent } from "./events.js";

const PAGE_SIZE = 25;
const EVENT_LIMIT = 100;
const MAX_REASON = 200;
const MAX_BODY_BYTES = 8 * 1024;
const RUNTIME_TTL_MS = 30_000;
const EVENT_KINDS = new Set(["error", "login", "signup", "admin_action", "publish"]);

let runtimeCache = { at: 0, value: null };

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

function allowList(env) {
  return String(env.ADMIN_EMAILS || "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

/** The better-auth instance, or a test double (`env.authApi`) with the same `api.*` shape. */
function authApi(env) {
  if (env.authApi) return env.authApi;
  if (!env.createAuthApi) env.createAuthApi = createAuth(env);
  return env.createAuthApi;
}

/**
 * The caller as an admin, or a ready refusal. An allow-listed email that is still `user` is promoted
 * here (once) so better-auth's own admin endpoints accept the same request.
 */
async function requireAdmin(env, request) {
  let session = null;
  try {
    session = typeof env.getSession === "function"
      ? await env.getSession(request.headers)
      : await createAuth(env).api.getSession({ headers: request.headers });
  } catch {
    session = null;
  }
  const user = session && session.user;
  if (!user || !user.id) return { error: json({ error: "unauthenticated" }, 401) };

  let row = null;
  try {
    row = await env.DB.prepare('SELECT role, email, banned FROM "user" WHERE id = ?')
      .bind(user.id)
      .first();
  } catch {
    return { error: json({ error: "storage_failed" }, 503) };
  }
  if (!row) return { error: json({ error: "unauthenticated" }, 401) };

  let role = row.role || "user";
  if (role !== "admin" && allowList(env).includes(String(row.email || "").toLowerCase())) {
    try {
      await env.DB.prepare('UPDATE "user" SET role = ? WHERE id = ?').bind("admin", user.id).run();
      role = "admin";
    } catch {
      // Staying `user` is a 403; the promotion is retried on the next request.
    }
  }
  if (role !== "admin") return { error: json({ error: "forbidden" }, 403) };
  return { user: { id: user.id, email: row.email || null, role } };
}

async function countOf(env, sql, ...args) {
  try {
    const row = await env.DB.prepare(sql).bind(...args).first();
    return Number(row && row.n) || 0;
  } catch {
    return 0;
  }
}

/** The runtime's own liveness, cached for 30 s so an idle admin tab cannot flood the VM. */
async function runtimeHealth(env) {
  const base = String(env.PLAY_URL || "").replace(/\/+$/, "");
  if (!base) return null;
  const now = Date.now();
  if (runtimeCache.value && now - runtimeCache.at < RUNTIME_TTL_MS) return runtimeCache.value;

  const fetchImpl = typeof env.fetchImpl === "function" ? env.fetchImpl : fetch;
  let value;
  try {
    const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(3000)
      : undefined;
    const response = await fetchImpl(`${base}/healthz`, { headers: { accept: "application/json" }, signal });
    const body = await response.json().catch(() => null);
    value = {
      ok: Boolean(response.ok) && Boolean(body && body.ok),
      status: response.status,
      rooms: body && Number.isFinite(Number(body.rooms)) ? Number(body.rooms) : null,
      connections: body && Number.isFinite(Number(body.connections)) ? Number(body.connections) : null,
      uptimeMs: body && Number.isFinite(Number(body.uptimeMs)) ? Number(body.uptimeMs) : null,
    };
  } catch (error) {
    value = { ok: false, status: 0, error: String((error && error.message) || error).slice(0, 120) };
  }
  runtimeCache = { at: now, value };
  return value;
}

async function overview(env) {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const [
    totalUsers, new24h, new7d, new30d,
    activeSessions, loginsDay, loginsWeek, errorsDay,
    designs, builds, artifacts, listings, publicGames,
  ] = await Promise.all([
    countOf(env, 'SELECT COUNT(*) AS n FROM "user"'),
    countOf(env, 'SELECT COUNT(*) AS n FROM "user" WHERE createdAt >= ?', now - day),
    countOf(env, 'SELECT COUNT(*) AS n FROM "user" WHERE createdAt >= ?', now - 7 * day),
    countOf(env, 'SELECT COUNT(*) AS n FROM "user" WHERE createdAt >= ?', now - 30 * day),
    countOf(env, "SELECT COUNT(*) AS n FROM session WHERE expiresAt > ?", now),
    countOf(env, "SELECT COUNT(*) AS n FROM site_events WHERE kind = 'login' AND created_at >= ?", now - day),
    countOf(env, "SELECT COUNT(*) AS n FROM site_events WHERE kind = 'login' AND created_at >= ?", now - 7 * day),
    countOf(env, "SELECT COUNT(*) AS n FROM site_events WHERE kind = 'error' AND created_at >= ?", now - day),
    countOf(env, "SELECT COUNT(*) AS n FROM designs"),
    countOf(env, "SELECT COUNT(*) AS n FROM builds"),
    countOf(env, "SELECT COUNT(*) AS n FROM artifacts"),
    countOf(env, "SELECT COUNT(*) AS n FROM game_listings"),
    countOf(env, "SELECT COUNT(*) AS n FROM game_listings WHERE visibility = 'public'"),
  ]);

  let activeUsers = 0;
  try {
    const row = await env.DB.prepare("SELECT COUNT(DISTINCT userId) AS n FROM session WHERE expiresAt > ?")
      .bind(now)
      .first();
    activeUsers = Number(row && row.n) || 0;
  } catch {
    activeUsers = 0;
  }

  let recentErrors = [];
  try {
    const { results } = await env.DB.prepare(
      "SELECT id, route, status, code, created_at AS createdAt FROM site_events WHERE kind = 'error' ORDER BY created_at DESC LIMIT 20",
    ).all();
    recentErrors = (Array.isArray(results) ? results : []).map((row) => ({
      id: row.id,
      route: row.route ?? null,
      status: row.status === null || row.status === undefined ? null : Number(row.status),
      code: row.code ?? null,
      createdAt: Number(row.createdAt) || null,
    }));
  } catch {
    recentErrors = [];
  }

  return json({
    users: { total: totalUsers, new24h, new7d, new30d },
    sessions: { active: activeSessions, users: activeUsers },
    logins: { day: loginsDay, week: loginsWeek },
    games: { designs, builds, artifacts, listings, public: publicGames },
    errors: { day: errorsDay, recent: recentErrors },
    runtime: await runtimeHealth(env),
    generatedAt: now,
  });
}

/** Users with the counts the page shows. The search matches a name or an email, bounded. */
async function listUsersForAdmin(env, url) {
  const q = String(url.searchParams.get("q") || "").trim().slice(0, 80);
  const requested = Number(url.searchParams.get("page"));
  const offset = Number.isFinite(requested) && requested > 0 ? Math.trunc(requested) : 0;
  const limit = PAGE_SIZE + 1;

  const columns = `u.id, u.name, u.email, u.role, u.banned, u.createdAt AS createdAt,
       (SELECT COUNT(*) FROM designs d WHERE d.user_id = u.id) AS designs,
       (SELECT COUNT(*) FROM game_listings l WHERE l.user_id = u.id) AS listings,
       (SELECT COUNT(*) FROM game_listings l WHERE l.user_id = u.id AND l.visibility = 'public') AS publicGames,
       (SELECT MAX(s.createdAt) FROM session s WHERE s.userId = u.id) AS lastSessionAt`;

  const { results } = q
    ? await env.DB.prepare(
      `SELECT ${columns} FROM "user" u
        WHERE u.name LIKE ? OR u.email LIKE ?
        ORDER BY u.createdAt DESC LIMIT ? OFFSET ?`,
    ).bind(`%${q}%`, `%${q}%`, limit, offset).all()
    : await env.DB.prepare(
      `SELECT ${columns} FROM "user" u
        ORDER BY u.createdAt DESC LIMIT ? OFFSET ?`,
    ).bind(limit, offset).all();

  const rows = Array.isArray(results) ? results : [];
  const users = rows.slice(0, PAGE_SIZE).map((row) => ({
    id: row.id,
    name: row.name ?? null,
    email: row.email ?? null,
    role: row.role || "user",
    banned: Boolean(Number(row.banned)),
    createdAt: Number(row.createdAt) || null,
    designs: Number(row.designs) || 0,
    listings: Number(row.listings) || 0,
    publicGames: Number(row.publicGames) || 0,
    lastSessionAt: row.lastSessionAt === null || row.lastSessionAt === undefined ? null : Number(row.lastSessionAt),
  }));

  return json({
    users,
    nextPage: rows.length > PAGE_SIZE ? offset + PAGE_SIZE : null,
  });
}

async function listEvents(env, url) {
  const requestedKind = String(url.searchParams.get("kind") || "");
  const kind = EVENT_KINDS.has(requestedKind) ? requestedKind : null;
  const requestedLimit = Number(url.searchParams.get("limit"));
  const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
    ? Math.min(EVENT_LIMIT, Math.trunc(requestedLimit))
    : 50;

  const sql = kind
    ? `SELECT id, kind, route, status, code, user_id AS userId, detail, created_at AS createdAt
         FROM site_events WHERE kind = ? ORDER BY created_at DESC LIMIT ?`
    : `SELECT id, kind, route, status, code, user_id AS userId, detail, created_at AS createdAt
         FROM site_events ORDER BY created_at DESC LIMIT ?`;
  const { results } = kind
    ? await env.DB.prepare(sql).bind(kind, limit).all()
    : await env.DB.prepare(sql).bind(limit).all();

  return json({
    events: (Array.isArray(results) ? results : []).map((row) => ({
      id: row.id,
      kind: row.kind,
      route: row.route ?? null,
      status: row.status === null || row.status === undefined ? null : Number(row.status),
      code: row.code ?? null,
      userId: row.userId ?? null,
      detail: row.detail ?? null,
      createdAt: Number(row.createdAt) || null,
    })),
  });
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

/** A 32-character hex temporary password; shown once and never stored in the event log. */
function temporaryPassword() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

function audit(env, ctx, admin, code, targetId) {
  recordEvent(env, ctx, {
    kind: "admin_action",
    userId: admin.id,
    code,
    detail: { target: targetId },
  });
}

/** A better-auth refusal keeps its own status (404/400/403); anything else is a 503. */
function failure(error) {
  const status = Number(error && (error.status || error.statusCode)) || 0;
  if (status >= 400 && status < 500) return json({ error: "admin_failed" }, status);
  return json({ error: "admin_failed" }, 503);
}

async function banUser(env, ctx, admin, request, targetId) {
  if (targetId === admin.id) return json({ error: "self_action" }, 422);
  const parsed = await readBody(request);
  if (parsed.error) return parsed.error;
  const reason = typeof parsed.body.reason === "string" ? parsed.body.reason.trim().slice(0, MAX_REASON) : "";
  try {
    await authApi(env).api.banUser({
      body: { userId: targetId, banReason: reason || undefined },
      headers: request.headers,
    });
  } catch (error) {
    return failure(error);
  }
  audit(env, ctx, admin, "ban", targetId);
  return json({ ok: true });
}

async function unbanUser(env, ctx, admin, request, targetId) {
  try {
    await authApi(env).api.unbanUser({ body: { userId: targetId }, headers: request.headers });
  } catch (error) {
    return failure(error);
  }
  audit(env, ctx, admin, "unban", targetId);
  return json({ ok: true });
}

async function resetPassword(env, ctx, admin, request, targetId) {
  const password = temporaryPassword();
  try {
    const api = authApi(env).api;
    await api.setUserPassword({ body: { userId: targetId, newPassword: password }, headers: request.headers });
    await api.revokeUserSessions({ body: { userId: targetId }, headers: request.headers });
  } catch (error) {
    return failure(error);
  }
  audit(env, ctx, admin, "reset_password", targetId);
  // The password is in this response and nowhere else: never in an event, a log or a row.
  return json({ ok: true, password });
}

/**
 * Remove an account and the rows better-auth does not cascade. `designs` also cascades from the
 * user FK, and the explicit deletes cover a deployment where foreign keys are off. Published
 * artifacts of a deleted author are removed too; a fork that pointed at one keeps its own copy of
 * the spec, so it is not lost.
 */
async function removeAccount(env, ctx, admin, request, targetId) {
  if (targetId === admin.id) return json({ error: "self_action" }, 422);
  try {
    await authApi(env).api.removeUser({ body: { userId: targetId }, headers: request.headers });
  } catch (error) {
    return failure(error);
  }
  for (const table of ["game_listings", "game_results", "builds", "artifacts", "site_events", "designs"]) {
    try {
      await env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(targetId).run();
    } catch {
      // A deployment without that table still completes the account deletion.
    }
  }
  audit(env, ctx, admin, "delete", targetId);
  return json({ ok: true });
}

/** `/api/admin` | `/api/admin/<section>` | `/api/admin/users/<id>/<action>`. */
function segments(url) {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", "admin", section?, id?, action?]
  return { section: parts[2] || null, id: parts[3] || null, action: parts[4] || null, extra: parts[5] || null };
}

/** Entry point for `/api/admin/*`; `src/index.js` routes it (with the Worker's `ctx`). */
export async function handleAdmin(request, env, url, ctx = null) {
  if (!env.DB) return json({ error: "no_database" }, 503);
  if (!env.BETTER_AUTH_SECRET || !env.BETTER_AUTH_URL) return json({ error: "auth_not_configured" }, 503);

  const gate = await requireAdmin(env, request);
  if (gate.error) return gate.error;
  const admin = gate.user;

  const { section, id, action, extra } = segments(url);
  if (extra) return json({ error: "not_found" }, 404);

  try {
    if (!id && !action && section === "overview" && request.method === "GET") {
      return await overview(env);
    }
    if (!id && !action && section === "users" && request.method === "GET") {
      return await listUsersForAdmin(env, url);
    }
    if (!id && !action && section === "events" && request.method === "GET") {
      return await listEvents(env, url);
    }
    if (section === "users" && id && action && request.method === "POST") {
      if (action === "ban") return await banUser(env, ctx, admin, request, id);
      if (action === "unban") return await unbanUser(env, ctx, admin, request, id);
      if (action === "reset-password") return await resetPassword(env, ctx, admin, request, id);
    }
    if (section === "users" && id && !action && request.method === "DELETE") {
      return await removeAccount(env, ctx, admin, request, id);
    }
  } catch (error) {
    return failure(error);
  }

  return json({ error: "method_not_allowed" }, 405);
}



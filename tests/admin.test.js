const test = require("node:test");
const assert = require("node:assert/strict");

const { handleAdmin } = require("../src/admin.js");

/**
 * Unit B: the admin API. A tiny in-memory D1 and a fake better-auth `api` stand in for the bindings;
 * the contract under test is access (role or allow-list), the aggregates, the audit trail and the
 * account operations (ban / unban / temporary password / delete).
 */

function fakeDb({ users = [], sessions = [], events = [], designs = [], builds = [], artifacts = [], listings = [], results = [] } = {}) {
  const statementOf = (sql) => String(sql).replace(/\s+/g, " ").trim();

  return {
    users, sessions, events, designs, builds, artifacts, listings, results,
    prepare(sql) {
      const statement = statementOf(sql);
      return {
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() {
          if (/^SELECT role, email, banned FROM "user" WHERE id = \?$/.test(statement)) {
            const user = users.find((entry) => entry.id === this.args[0]);
            return user ? { role: user.role, email: user.email, banned: user.banned ? 1 : 0 } : null;
          }
          if (/^SELECT COUNT\(\*\) AS n FROM "user"$/.test(statement)) return { n: users.length };
          if (/^SELECT COUNT\(\*\) AS n FROM "user" WHERE createdAt >= \?$/.test(statement)) {
            return { n: users.filter((entry) => entry.createdAt >= this.args[0]).length };
          }
          if (/^SELECT COUNT\(\*\) AS n FROM session WHERE expiresAt > \?$/.test(statement)) {
            return { n: sessions.filter((entry) => entry.expiresAt > this.args[0]).length };
          }
          if (/^SELECT COUNT\(DISTINCT userId\) AS n FROM session WHERE expiresAt > \?$/.test(statement)) {
            return { n: new Set(sessions.filter((entry) => entry.expiresAt > this.args[0]).map((entry) => entry.userId)).size };
          }
          if (/FROM site_events WHERE kind = 'login' AND created_at >= \?/.test(statement)) {
            return { n: events.filter((entry) => entry.kind === "login" && entry.createdAt >= this.args[0]).length };
          }
          if (/FROM site_events WHERE kind = 'error' AND created_at >= \?/.test(statement)) {
            return { n: events.filter((entry) => entry.kind === "error" && entry.createdAt >= this.args[0]).length };
          }
          if (/^SELECT COUNT\(\*\) AS n FROM designs$/.test(statement)) return { n: designs.length };
          if (/^SELECT COUNT\(\*\) AS n FROM builds$/.test(statement)) return { n: builds.length };
          if (/^SELECT COUNT\(\*\) AS n FROM artifacts$/.test(statement)) return { n: artifacts.length };
          if (/^SELECT COUNT\(\*\) AS n FROM game_listings$/.test(statement)) return { n: listings.length };
          if (/^SELECT COUNT\(\*\) AS n FROM game_listings WHERE visibility = 'public'$/.test(statement)) {
            return { n: listings.filter((entry) => entry.visibility === "public").length };
          }
          return null;
        },
        async all() {
          if (/FROM "user" u/.test(statement)) {
            let rows = [...users];
            let cursor = 0;
            if (/u\.name LIKE \?/.test(statement)) {
              const needle = String(this.args[0]).replace(/%/g, "").toLowerCase();
              rows = rows.filter((entry) => String(entry.name || "").toLowerCase().includes(needle)
                || String(entry.email || "").toLowerCase().includes(needle));
              cursor = 2;
            }
            if (/u\.createdAt >= \?/.test(statement)) {
              const cutoff = String(this.args[cursor]);
              rows = rows.filter((entry) => String(entry.createdAt) >= cutoff);
            }
            const limit = Number(this.args[this.args.length - 2]);
            const offset = Number(this.args[this.args.length - 1]) || 0;
            const sliced = rows
              .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
              .slice(offset, offset + limit)
              .map((entry) => {
                const mine = sessions.filter((session) => session.userId === entry.id);
                const lastSessionAt = mine.length
                  ? mine.map((session) => session.createdAt).sort().slice(-1)[0]
                  : null;
                return {
                  id: entry.id,
                  name: entry.name,
                  email: entry.email,
                  role: entry.role,
                  banned: entry.banned ? 1 : 0,
                  createdAt: entry.createdAt,
                  designs: designs.filter((design) => design.userId === entry.id).length,
                  listings: listings.filter((listing) => listing.userId === entry.id).length,
                  publicGames: listings.filter((listing) => listing.userId === entry.id && listing.visibility === "public").length,
                  lastSessionAt,
                };
              });
            return { results: sliced };
          }
          if (/FROM session s LEFT JOIN "user" u/.test(statement)) {
            const cutoff = String(this.args[0]);
            const limit = Number(this.args[1]);
            const rows = sessions
              .filter((session) => String(session.expiresAt) > cutoff)
              .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
              .slice(0, limit)
              .map((session) => {
                const owner = users.find((entry) => entry.id === session.userId) || {};
                return {
                  id: session.id,
                  userId: session.userId,
                  createdAt: session.createdAt,
                  expiresAt: session.expiresAt,
                  userAgent: session.userAgent ?? null,
                  name: owner.name ?? null,
                  email: owner.email ?? null,
                };
              });
            return { results: rows };
          }
          if (/FROM builds b LEFT JOIN designs d/.test(statement)) {
            const limit = Number(this.args[0]);
            const rows = [...builds]
              .sort((a, b) => Number(b.createdAt) - Number(a.createdAt))
              .slice(0, limit)
              .map((build) => {
                const design = designs.find((entry) => entry.id === build.designId) || {};
                const owner = users.find((entry) => entry.id === build.userId) || {};
                return {
                  id: build.id,
                  status: build.status ?? null,
                  createdAt: build.createdAt ?? null,
                  designId: build.designId ?? null,
                  designTitle: design.title ?? null,
                  authorName: owner.name ?? null,
                  authorEmail: owner.email ?? null,
                };
              });
            return { results: rows };
          }
          if (/FROM site_events WHERE kind = 'error' ORDER BY created_at DESC LIMIT 20/.test(statement)) {
            const rows = events
              .filter((entry) => entry.kind === "error")
              .sort((a, b) => b.createdAt - a.createdAt)
              .slice(0, 20)
              .map((entry) => ({ id: entry.id, route: entry.route, status: entry.status, code: entry.code, createdAt: entry.createdAt }));
            return { results: rows };
          }
          if (/FROM site_events/.test(statement)) {
            let rows = [...events];
            if (/WHERE kind = \?/.test(statement)) rows = rows.filter((entry) => entry.kind === this.args[0]);
            const limit = Number(this.args[this.args.length - 1]);
            rows = rows
              .sort((a, b) => b.createdAt - a.createdAt)
              .slice(0, Number.isFinite(limit) ? limit : 50)
              .map((entry) => ({
                id: entry.id, kind: entry.kind, route: entry.route ?? null, status: entry.status ?? null,
                code: entry.code ?? null, userId: entry.userId ?? null, detail: entry.detail ?? null,
                createdAt: entry.createdAt,
              }));
            return { results: rows };
          }
          return { results: [] };
        },
        async run() {
          if (/^UPDATE "user" SET role = \? WHERE id = \?$/.test(statement)) {
            const user = users.find((entry) => entry.id === this.args[1]);
            if (user) user.role = this.args[0];
            return { success: true, meta: { changes: user ? 1 : 0 } };
          }
          if (/^INSERT INTO site_events/.test(statement)) {
            const [id, kind, route, status, code, userId, detail, createdAt] = this.args;
            events.push({ id, kind, route, status, code, userId, detail, createdAt });
            return { success: true, meta: { changes: 1 } };
          }
          if (/^DELETE FROM (game_listings|game_results|builds|artifacts|site_events|designs) WHERE user_id = \?$/.test(statement)) {
            const table = statement.match(/^DELETE FROM (\w+)/)[1];
            const list = { game_listings: listings, game_results: results, builds, artifacts, site_events: events, designs }[table];
            const before = list.length;
            for (let index = list.length - 1; index >= 0; index -= 1) {
              if (list[index].userId === this.args[0]) list.splice(index, 1);
            }
            return { success: true, meta: { changes: before - list.length } };
          }
          return { success: true, meta: { changes: 0 } };
        },
      };
    },
  };
}

function envWith(db, overrides = {}) {
  const calls = [];
  const env = {
    DB: db,
    BETTER_AUTH_SECRET: "x".repeat(40),
    BETTER_AUTH_URL: "http://localhost:8787",
    PLAY_URL: "https://play.test",
    ADMIN_EMAILS: "",
    getSession: async () => ({ user: { id: "admin-1" } }),
    authApi: {
      api: {
        async banUser(payload) { calls.push(["banUser", payload]); },
        async unbanUser(payload) { calls.push(["unbanUser", payload]); },
        async setUserPassword(payload) { calls.push(["setUserPassword", payload]); },
        async revokeUserSessions(payload) { calls.push(["revokeUserSessions", payload]); },
        async removeUser(payload) { calls.push(["removeUser", payload]); },
      },
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, rooms: 2, connections: 3, uptimeMs: 4000 }),
    }),
    ...overrides,
  };
  return { env, calls };
}

function call(env, path, method = "GET", body) {
  const url = new URL(`https://fyelan.test${path}`);
  const request = new Request(url, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const ctx = { waitUntil() {} };
  return handleAdmin(request, env, url, ctx);
}

async function bodyJson(response) {
  return JSON.parse(await response.text());
}

function seedUsers() {
  const now = Date.now();
  const at = (offset) => new Date(now - offset).toISOString();
  return [
    { id: "admin-1", name: "Admin", email: "admin@example.com", role: "admin", banned: 0, createdAt: at(100_000) },
    { id: "user-2", name: "Ada", email: "ada@example.com", role: "user", banned: 0, createdAt: at(50_000) },
    { id: "user-3", name: "Boss", email: "boss@example.com", role: "user", banned: 0, createdAt: at(10_000) },
  ];
}

test("only an admin (role or allow-list) gets in", async () => {
  const db = fakeDb({ users: seedUsers() });

  const guest = envWith(db, { getSession: async () => null });
  assert.equal((await call(guest.env, "/api/admin/overview")).status, 401);

  const user = envWith(db, { getSession: async () => ({ user: { id: "user-2" } }) });
  assert.equal((await call(user.env, "/api/admin/overview")).status, 403);

  assert.equal((await call(envWith(db).env, "/api/admin/overview")).status, 200);

  const allowed = envWith(db, {
    getSession: async () => ({ user: { id: "user-3" } }),
    ADMIN_EMAILS: "boss@example.com",
  });
  assert.equal((await call(allowed.env, "/api/admin/overview")).status, 200);
  assert.equal(db.users.find((entry) => entry.id === "user-3").role, "admin", "an allow-listed email is promoted once");
});

test("the overview counts users, sessions, logins, games and errors", async () => {
  const now = Date.now();
  const db = fakeDb({
    users: seedUsers(),
    sessions: [
      { userId: "admin-1", expiresAt: new Date(now + 60_000).toISOString(), createdAt: new Date(now - 1000).toISOString() },
      { userId: "user-2", expiresAt: new Date(now - 60_000).toISOString(), createdAt: new Date(now - 2000).toISOString() },
    ],
    events: [
      { id: "e1", kind: "login", userId: "user-2", createdAt: now - 1000 },
      { id: "e2", kind: "error", route: "/api/x", status: 503, code: "storage_failed", createdAt: now - 2000 },
      { id: "e3", kind: "error", route: "/api/y", status: 500, code: "unhandled", createdAt: now - 500 },
    ],
    designs: [{ userId: "user-2" }],
    builds: [{ userId: "user-2" }],
    artifacts: [{ userId: "user-2" }],
    listings: [{ userId: "user-2", visibility: "public" }, { userId: "user-2", visibility: "private" }],
  });

  const overview = await bodyJson(await call(envWith(db).env, "/api/admin/overview"));
  assert.equal(overview.users.total, 3);
  assert.equal(overview.sessions.active, 1);
  assert.equal(overview.sessions.users, 1);
  assert.equal(overview.logins.day, 1);
  assert.deepEqual(overview.games, { designs: 1, builds: 1, artifacts: 1, listings: 2, public: 1 });
  assert.equal(overview.errors.day, 2);
  assert.equal(overview.errors.recent[0].code, "unhandled");
  assert.deepEqual(overview.runtime, { ok: true, status: 200, rooms: 2, connections: 3, uptimeMs: 4000 });
});

test("the user list searches, counts and pages", async () => {
  const db = fakeDb({
    users: seedUsers(),
    sessions: [{ userId: "user-2", createdAt: new Date(5000).toISOString() }],
    designs: [{ userId: "user-2" }, { userId: "user-2" }],
    listings: [{ userId: "user-2", visibility: "public" }, { userId: "user-2", visibility: "private" }],
  });

  const found = await bodyJson(await call(envWith(db).env, "/api/admin/users?q=ada"));
  assert.equal(found.users.length, 1);
  assert.equal(found.users[0].email, "ada@example.com");
  assert.equal(found.users[0].designs, 2);
  assert.equal(found.users[0].listings, 2);
  assert.equal(found.users[0].publicGames, 1);
  assert.equal(found.users[0].lastSessionAt, 5000);
  assert.equal(found.nextPage, null);

  const all = await bodyJson(await call(envWith(db).env, "/api/admin/users"));
  assert.equal(all.users.length, 3);
  assert.equal(all.users[0].id, "user-3", "newest first");
});

test("the user list can be limited to recent sign-ups", async () => {
  const now = Date.now();
  const db = fakeDb({
    users: [
      { id: "admin-1", name: "Admin", email: "admin@example.com", role: "admin", banned: 0, createdAt: new Date(now - 50 * 86_400_000).toISOString() },
      { id: "new", name: "New", email: "new@example.com", role: "user", banned: 0, createdAt: new Date(now - 1000).toISOString() },
      { id: "old", name: "Old", email: "old@example.com", role: "user", banned: 0, createdAt: new Date(now - 40 * 86_400_000).toISOString() },
    ],
  });

  const recent = await bodyJson(await call(envWith(db).env, "/api/admin/users?days=7"));
  assert.deepEqual(recent.users.map((user) => user.id), ["new"]);

  const all = await bodyJson(await call(envWith(db).env, "/api/admin/users"));
  assert.equal(all.users.length, 3);
});

test("active sessions list who is signed in, with expired rows hidden", async () => {
  const now = Date.now();
  const db = fakeDb({
    users: seedUsers(),
    sessions: [
      {
        id: "s1", userId: "user-2",
        createdAt: new Date(now - 5000).toISOString(),
        expiresAt: new Date(now + 60_000).toISOString(),
        userAgent: "x".repeat(300),
      },
      {
        id: "s2", userId: "admin-1",
        createdAt: new Date(now - 9000).toISOString(),
        expiresAt: new Date(now - 1000).toISOString(),
      },
    ],
  });

  const body = await bodyJson(await call(envWith(db).env, "/api/admin/sessions"));
  assert.equal(body.sessions.length, 1);
  assert.equal(body.sessions[0].userId, "user-2");
  assert.equal(body.sessions[0].email, "ada@example.com");
  assert.equal(body.sessions[0].createdAt, now - 5000);
  assert.equal(body.sessions[0].expiresAt, now + 60_000);
  assert.equal(body.sessions[0].userAgent.length, 160, "the client string is bounded");
});

test("recent builds list their project and author", async () => {
  const db = fakeDb({
    users: seedUsers(),
    designs: [{ id: "design-1", userId: "user-2", title: "Slide" }],
    builds: [{ id: "build-1", userId: "user-2", designId: "design-1", status: "tested", createdAt: 10 }],
  });

  const body = await bodyJson(await call(envWith(db).env, "/api/admin/games"));
  assert.equal(body.games.length, 1);
  assert.equal(body.games[0].designTitle, "Slide");
  assert.equal(body.games[0].authorEmail, "ada@example.com");
  assert.equal(body.games[0].status, "tested");
  assert.equal(body.games[0].createdAt, 10);
});

test("ban records the plugin call and one audit event; a self-ban is refused", async () => {
  const db = fakeDb({ users: seedUsers() });
  const { env, calls } = envWith(db);

  const response = await call(env, "/api/admin/users/user-2/ban", "POST", { reason: "spam" });
  assert.equal(response.status, 200);
  assert.equal(calls[0][0], "banUser");
  assert.equal(calls[0][1].body.userId, "user-2");
  assert.equal(calls[0][1].body.banReason, "spam");

  const audit = db.events.filter((event) => event.kind === "admin_action");
  assert.equal(audit.length, 1);
  assert.equal(audit[0].code, "ban");
  assert.equal(audit[0].userId, "admin-1");
  assert.match(String(audit[0].detail), /user-2/);

  assert.equal((await call(env, "/api/admin/users/admin-1/ban", "POST", {})).status, 422);
});

test("unban clears the ban through the plugin", async () => {
  const db = fakeDb({ users: seedUsers() });
  const { env, calls } = envWith(db);

  assert.equal((await call(env, "/api/admin/users/user-2/unban", "POST")).status, 200);
  assert.equal(calls[0][0], "unbanUser");
  assert.equal(calls[0][1].body.userId, "user-2");
  assert.equal(db.events.find((event) => event.kind === "admin_action").code, "unban");
});

test("a temporary password is returned once and never logged", async () => {
  const db = fakeDb({ users: seedUsers() });
  const { env, calls } = envWith(db);

  const body = await bodyJson(await call(env, "/api/admin/users/user-2/reset-password", "POST"));
  assert.match(body.password, /^[0-9a-f]{32}$/);

  const setCall = calls.find(([name]) => name === "setUserPassword");
  assert.equal(setCall[1].body.userId, "user-2");
  assert.equal(setCall[1].body.newPassword, body.password);
  assert.ok(calls.some(([name]) => name === "revokeUserSessions"), "other sessions are revoked");

  const audit = db.events.find((event) => event.kind === "admin_action");
  assert.equal(audit.code, "reset_password");
  assert.equal(String(audit.detail).includes(body.password), false, "the password is never in the audit trail");
});

test("deleting a user removes the account and its rows, and leaves others alone", async () => {
  const db = fakeDb({
    users: seedUsers(),
    designs: [{ userId: "user-2" }, { userId: "user-3" }],
    listings: [{ userId: "user-2" }, { userId: "user-3" }],
    builds: [{ userId: "user-2" }],
    artifacts: [{ userId: "user-2" }],
    results: [{ userId: "user-2" }],
  });
  const { env, calls } = envWith(db);

  assert.equal((await call(env, "/api/admin/users/user-2", "DELETE")).status, 200);
  assert.ok(calls.some(([name]) => name === "removeUser"));
  assert.equal(db.designs.some((entry) => entry.userId === "user-2"), false);
  assert.equal(db.listings.some((entry) => entry.userId === "user-2"), false);
  assert.equal(db.builds.some((entry) => entry.userId === "user-2"), false);
  assert.equal(db.artifacts.some((entry) => entry.userId === "user-2"), false);
  assert.equal(db.results.some((entry) => entry.userId === "user-2"), false);
  assert.equal(db.designs.some((entry) => entry.userId === "user-3"), true, "another user is untouched");
  assert.equal(db.events.find((event) => event.kind === "admin_action").code, "delete");

  assert.equal((await call(env, "/api/admin/users/admin-1", "DELETE")).status, 422);
});

test("the event log filters by kind and is bounded", async () => {
  const db = fakeDb({
    users: seedUsers(),
    events: [
      { id: "e1", kind: "login", createdAt: 1 },
      { id: "e2", kind: "error", route: "/api/a", status: 500, code: "x", createdAt: 3 },
      { id: "e3", kind: "error", route: "/api/b", status: 503, code: "y", createdAt: 2 },
    ],
  });
  const { env } = envWith(db);

  const errors = await bodyJson(await call(env, "/api/admin/events?kind=error&limit=1"));
  assert.equal(errors.events.length, 1);
  assert.equal(errors.events[0].id, "e2");

  const unknown = await bodyJson(await call(env, "/api/admin/events?kind=nonsense&limit=99"));
  assert.equal(unknown.events.length, 3, "an unknown kind is not a filter");
});

test("a plugin refusal keeps its status, and missing bindings answer 503", async () => {
  const db = fakeDb({ users: seedUsers() });
  const failing = envWith(db, {
    authApi: {
      api: {
        async banUser() {
          const error = new Error("not found");
          error.status = 404;
          throw error;
        },
      },
    },
  });
  assert.equal((await call(failing.env, "/api/admin/users/user-2/ban", "POST", {})).status, 404);

  const withDb = envWith(db).env;
  assert.equal((await call({ ...withDb, DB: null }, "/api/admin/overview")).status, 503);
  assert.equal((await call({ ...withDb, BETTER_AUTH_SECRET: "" }, "/api/admin/overview")).status, 503);
});



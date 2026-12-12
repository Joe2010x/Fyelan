const test = require("node:test");
const assert = require("node:assert/strict");

const { handleGameListings } = require("../src/game-listings.js");

/**
 * Game listings (Unit A): the mutable face of an immutable build. A tiny in-memory D1 stands in for
 * the binding, the same style `tests/design-projects.test.js` uses. The contract under test is
 * visibility, the publish gate (a public listing needs a tested build), ownership and the fact that
 * a rename never changes the public URL.
 */

const USERS = [
  { id: "u-1", name: "Joe", banned: 0 },
  { id: "u-2", name: "Ada", banned: 0 },
  { id: "u-3", name: "Blocked", banned: 1 },
];

function buildOf(overrides = {}) {
  return {
    id: "build-1",
    userId: "u-1",
    status: "tested",
    spec: JSON.stringify({
      meta: { name: "Spec Name", summary: "Spec summary" },
      rules: { mechanicKind: "klotski" },
    }),
    specHash: "hash-1",
    manifest: JSON.stringify({ name: "Manifest Name", summary: "Manifest summary", mechanic: "klotski" }),
    ui: JSON.stringify({ palette: ["red"] }),
    engineSource: "export const manifest = { name: \"Manifest Name\" };",
    testReport: JSON.stringify({ ok: true }),
    generatorVersion: "gen-1",
    designId: null,
    ...overrides,
  };
}

function fakeDb({ builds = [], users = USERS } = {}) {
  const listings = [];
  const artifacts = [];
  const statementOf = (sql) => String(sql).replace(/\s+/g, " ").trim();
  const userOf = (id) => users.find((user) => user.id === id) || {};
  const joined = (row) => {
    const user = userOf(row.userId);
    return {
      id: row.id, slug: row.slug, title: row.title, summary: row.summary, icon: row.icon,
      visibility: row.visibility, buildId: row.buildId, artifactId: row.artifactId,
      userId: row.userId, createdAt: row.createdAt, updatedAt: row.updatedAt,
      publishedAt: row.publishedAt,
      authorName: user.name ?? null,
      authorBanned: user.banned ? 1 : 0,
    };
  };

  return {
    listings,
    artifacts,
    prepare(sql) {
      const statement = statementOf(sql);
      return {
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() {
          if (/^SELECT id, user_id AS userId, status, spec, spec_hash AS specHash/.test(statement)) {
            return builds.find((build) => build.id === this.args[0]) || null;
          }
          if (/^SELECT id, slug, artifact_id AS artifactId, visibility, created_at AS createdAt FROM game_listings WHERE user_id = \? AND build_id = \?/.test(statement)) {
            const row = listings.find((entry) => entry.userId === this.args[0] && entry.buildId === this.args[1]);
            return row
              ? { id: row.id, slug: row.slug, artifactId: row.artifactId, visibility: row.visibility, createdAt: row.createdAt }
              : null;
          }
          if (/^SELECT id, slug FROM game_listings WHERE slug = \?$/.test(statement)) {
            const row = listings.find((entry) => entry.slug === this.args[0]);
            return row ? { id: row.id, slug: row.slug } : null;
          }
          if (/^SELECT COUNT\(\*\) AS n FROM game_listings WHERE user_id = \?$/.test(statement)) {
            return { n: listings.filter((entry) => entry.userId === this.args[0]).length };
          }
          if (/^SELECT COUNT\(\*\) AS n FROM game_listings WHERE user_id = \? AND visibility = 'public'$/.test(statement)) {
            return { n: listings.filter((entry) => entry.userId === this.args[0] && entry.visibility === "public").length };
          }
          if (/FROM game_listings l LEFT JOIN "user" u ON u\.id = l\.user_id WHERE l\.slug = \?$/.test(statement)) {
            const row = listings.find((entry) => entry.slug === this.args[0]);
            return row ? joined(row) : null;
          }
          return null;
        },
        async all() {
          if (/WHERE l\.visibility = 'public' AND COALESCE\(u\.banned, 0\) = 0/.test(statement)) {
            const limit = Number(this.args[0]);
            const offset = Number(this.args[1]) || 0;
            const rows = listings
              .filter((entry) => entry.visibility === "public")
              .map(joined)
              .filter((row) => Number(row.authorBanned) === 0)
              .sort((a, b) => Number(b.publishedAt) - Number(a.publishedAt));
            return { results: rows.slice(offset, offset + limit) };
          }
          if (/FROM game_listings l LEFT JOIN builds b ON b\.id = l\.build_id WHERE l\.user_id = \? ORDER BY l\.updated_at DESC LIMIT \?$/.test(statement)) {
            const rows = listings
              .filter((entry) => entry.userId === this.args[0])
              .sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt))
              .slice(0, Number(this.args[1]))
              .map((entry) => {
                const build = builds.find((candidate) => candidate.id === entry.buildId);
                return { ...entry, designId: build && build.designId ? build.designId : null };
              });
            return { results: rows };
          }
          return { results: [] };
        },
        async run() {
          if (/^INSERT INTO game_listings/.test(statement)) {
            const [id, slug, userId, buildId, artifactId, title, summary, icon, visibility, createdAt, updatedAt, publishedAt] = this.args;
            listings.push({ id, slug, userId, buildId, artifactId, title, summary, icon, visibility, createdAt, updatedAt, publishedAt });
            return { success: true, meta: { changes: 1 } };
          }
          if (/^UPDATE game_listings SET title = \?, summary = \?, icon = \?/.test(statement)) {
            const [title, summary, icon, visibility, artifactId, publishedAt, updatedAt, id, userId] = this.args;
            const row = listings.find((entry) => entry.id === id && entry.userId === userId);
            if (row) Object.assign(row, { title, summary, icon, visibility, artifactId, publishedAt, updatedAt });
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (/^UPDATE game_listings SET title = \?, summary = \?, visibility = \?/.test(statement)) {
            const [title, summary, visibility, artifactId, publishedAt, updatedAt, id, userId] = this.args;
            const row = listings.find((entry) => entry.id === id && entry.userId === userId);
            if (row) Object.assign(row, { title, summary, visibility, artifactId, publishedAt, updatedAt });
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (/^DELETE FROM game_listings WHERE slug = \? AND user_id = \?$/.test(statement)) {
            const index = listings.findIndex((entry) => entry.slug === this.args[0] && entry.userId === this.args[1]);
            if (index === -1) return { success: true, meta: { changes: 0 } };
            listings.splice(index, 1);
            return { success: true, meta: { changes: 1 } };
          }
          if (/^INSERT OR IGNORE INTO artifacts/.test(statement)) {
            const [id, buildId, userId, title, specHash, parentArtifactId, provenance, createdAt] = this.args;
            if (!artifacts.some((entry) => entry.id === id)) {
              artifacts.push({ id, buildId, userId, title, specHash, parentArtifactId, provenance, createdAt });
            }
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
      };
    },
  };
}

function envWith({ db = fakeDb(), userId = "u-1" } = {}) {
  return {
    DB: db,
    getSession: async () => (userId ? { user: { id: userId } } : null),
  };
}

function call(env, path, method = "GET", body) {
  const url = new URL(`https://fyelan.test${path}`);
  const request = new Request(url, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return handleGameListings(request, env, url);
}

async function bodyJson(response) {
  return JSON.parse(await response.text());
}

function seedListing(db, overrides = {}) {
  const index = db.listings.length + 1;
  const now = 1_700_000_000_000 + index * 1000;
  const row = {
    id: `l-${index}`,
    slug: `game-${index}`,
    userId: "u-1",
    buildId: "build-1",
    artifactId: null,
    title: `Game ${index}`,
    summary: null,
    icon: "klotski",
    visibility: "private",
    createdAt: now,
    updatedAt: now,
    publishedAt: null,
    ...overrides,
  };
  db.listings.push(row);
  return row;
}

test("a guest may read the public list; owner routes are refused; no D1 is a 503", async () => {
  const db = fakeDb();
  const guest = envWith({ db, userId: null });

  const list = await call(guest, "/api/games");
  assert.equal(list.status, 200);
  assert.deepEqual(await bodyJson(list), { games: [], nextCursor: null });

  assert.equal((await call(guest, "/api/games", "POST", { buildId: "build-1" })).status, 401);
  assert.equal((await call(guest, "/api/games/mine")).status, 401);
  assert.equal((await call(guest, "/api/games/game-1", "PATCH", { title: "x" })).status, 401);
  assert.equal((await call(guest, "/api/games/game-1", "DELETE")).status, 401);

  assert.equal((await call({ ...guest, DB: null }, "/api/games")).status, 503);
});

test("a private listing starts from the build, with no artifact", async () => {
  const db = fakeDb({ builds: [buildOf()] });
  const response = await call(envWith({ db }), "/api/games", "POST", { buildId: "build-1", title: "My Slide Puzzle" });
  assert.equal(response.status, 200);

  const { game } = await bodyJson(response);
  assert.equal(game.slug, "my-slide-puzzle");
  assert.equal(game.visibility, "private");
  assert.equal(game.title, "My Slide Puzzle");
  assert.equal(game.summary, "Manifest summary");
  assert.equal(game.icon, "klotski");
  assert.equal(game.playUrl, null);
  assert.equal(db.artifacts.length, 0);
  assert.equal(db.listings.length, 1);
});

test("publishing is idempotent per build and freezes a tested artifact", async () => {
  const db = fakeDb({ builds: [buildOf()] });
  const env = envWith({ db });

  const first = await bodyJson(await call(env, "/api/games", "POST", { buildId: "build-1", visibility: "public" }));
  assert.equal(first.game.visibility, "public");
  assert.equal(first.game.playUrl, `/g/${first.game.slug}`);
  assert.equal(db.artifacts.length, 1);
  assert.match(db.artifacts[0].id, /^[a-f0-9]{64}$/);
  assert.equal(db.artifacts[0].buildId, "build-1");

  const second = await bodyJson(await call(env, "/api/games", "POST", {
    buildId: "build-1",
    visibility: "public",
    title: "Renamed",
  }));
  assert.equal(db.listings.length, 1, "the same build updates its listing instead of creating a second one");
  assert.equal(second.game.slug, first.game.slug, "the public URL does not change on a rename");
  assert.equal(second.game.title, "Renamed");
  assert.equal(db.artifacts.length, 1, "the artifact id is derived from (build, author)");
});

test("another user's build is a 404 and an untested build is a 422", async () => {
  const db = fakeDb({
    builds: [buildOf({ id: "build-x", userId: "u-2" }), buildOf({ id: "build-y", status: "failed" })],
  });
  const env = envWith({ db });

  assert.equal((await call(env, "/api/games", "POST", { buildId: "build-x" })).status, 404);

  const untested = await call(env, "/api/games", "POST", { buildId: "build-y", visibility: "public" });
  assert.equal(untested.status, 422);
  assert.equal((await bodyJson(untested)).error, "build_not_tested");

  assert.equal((await call(env, "/api/games", "POST", {})).status, 400);
});

test("the public list hides private rows and banned authors, and pages by cursor", async () => {
  const db = fakeDb();
  seedListing(db, { slug: "joe-game", userId: "u-1", title: "Joe Game", visibility: "public", publishedAt: 1000 });
  seedListing(db, { slug: "ada-game", userId: "u-2", title: "Ada Game", visibility: "public", publishedAt: 2000 });
  seedListing(db, { slug: "blocked-game", userId: "u-3", title: "Blocked Game", visibility: "public", publishedAt: 3000 });
  seedListing(db, { slug: "joe-secret", userId: "u-1", title: "Joe Secret", visibility: "private", publishedAt: 4000 });

  const first = await bodyJson(await call(envWith({ db, userId: null }), "/api/games?limit=1"));
  assert.equal(first.games.length, 1);
  assert.equal(first.games[0].slug, "ada-game", "the blocked author's newer game is hidden");
  assert.equal(first.games[0].author.name, "Ada");
  assert.equal(first.nextCursor, "1");
  assert.equal(first.games[0].buildId, undefined, "the public shape never leaks the owner's build");
  assert.equal(first.games[0].userId, undefined);

  const second = await bodyJson(await call(envWith({ db, userId: null }), "/api/games?limit=2&cursor=1"));
  assert.equal(second.games.length, 1);
  assert.equal(second.games[0].slug, "joe-game");
  assert.equal(second.nextCursor, null);
});

test("reading one listing respects visibility and names the author", async () => {
  const db = fakeDb();
  seedListing(db, { slug: "open-game", userId: "u-2", visibility: "public", publishedAt: 1000 });
  seedListing(db, { slug: "secret-game", userId: "u-1", visibility: "private" });
  seedListing(db, { slug: "blocked-game", userId: "u-3", visibility: "public", publishedAt: 2000 });

  const guest = envWith({ db, userId: null });
  const open = await bodyJson(await call(guest, "/api/games/open-game"));
  assert.equal(open.game.slug, "open-game");
  assert.equal(open.game.author.name, "Ada");
  assert.equal(open.game.visibility, undefined, "a visitor sees the public shape only");

  assert.equal((await call(guest, "/api/games/secret-game")).status, 404);
  assert.equal((await call(guest, "/api/games/blocked-game")).status, 404);
  assert.equal((await call(guest, "/api/games/unknown")).status, 404);
  assert.equal((await call(guest, "/api/games/Not_A_Slug")).status, 404);

  const owner = envWith({ db, userId: "u-1" });
  const secret = await bodyJson(await call(owner, "/api/games/secret-game"));
  assert.equal(secret.game.visibility, "private");
  assert.equal(secret.game.playUrl, null);
});

test("the source is the playable contract only, never the spec", async () => {
  const db = fakeDb({ builds: [buildOf()] });
  seedListing(db, { slug: "open-game", userId: "u-1", visibility: "public", publishedAt: 1000, buildId: "build-1" });
  seedListing(db, { slug: "secret-game", userId: "u-1", visibility: "private", buildId: "build-1" });

  const guest = envWith({ db, userId: null });
  const open = await bodyJson(await call(guest, "/api/games/open-game/source"));
  assert.equal(open.source.engineSource, "export const manifest = { name: \"Manifest Name\" };");
  assert.deepEqual(open.source.manifest, { name: "Manifest Name", summary: "Manifest summary", mechanic: "klotski" });
  assert.equal(open.source.spec, undefined);
  assert.equal("spec" in open, false);

  assert.equal((await call(guest, "/api/games/secret-game/source")).status, 404);
  const owner = envWith({ db, userId: "u-1" });
  const secret = await bodyJson(await call(owner, "/api/games/secret-game/source"));
  assert.equal(secret.source.buildId, "build-1");
});

test("a patch renames and republishes without changing the slug", async () => {
  const db = fakeDb({ builds: [buildOf()] });
  const env = envWith({ db });
  seedListing(db, { slug: "stable-slug", userId: "u-1", buildId: "build-1", visibility: "private", title: "Old" });

  const patched = await bodyJson(await call(env, "/api/games/stable-slug", "PATCH", {
    title: "New Name",
    visibility: "public",
  }));
  assert.equal(patched.game.slug, "stable-slug");
  assert.equal(patched.game.title, "New Name");
  assert.equal(patched.game.visibility, "public");
  assert.match(patched.game.artifactId, /^[a-f0-9]{64}$/);
  assert.equal(db.artifacts.length, 1);

  assert.equal((await call(env, "/api/games/stable-slug", "PATCH", { title: "   " })).status, 422);
  assert.equal((await call(env, "/api/games/stable-slug", "PATCH", { visibility: "secret" })).status, 422);

  const other = envWith({ db, userId: "u-2" });
  assert.equal((await call(other, "/api/games/stable-slug", "PATCH", { title: "Hijack" })).status, 404);
  assert.equal((await call(other, "/api/games/stable-slug", "DELETE")).status, 404);
});

test("unpublishing removes the listing but keeps the build and the artifact", async () => {
  const db = fakeDb({ builds: [buildOf()] });
  db.artifacts.push({ id: "art-1", buildId: "build-1", userId: "u-1" });
  seedListing(db, {
    slug: "doomed", userId: "u-1", buildId: "build-1",
    visibility: "public", artifactId: "art-1", publishedAt: 1000,
  });

  const env = envWith({ db });
  const removed = await call(env, "/api/games/doomed", "DELETE");
  assert.equal(removed.status, 200);
  assert.deepEqual(await bodyJson(removed), { ok: true });
  assert.equal(db.listings.length, 0);
  assert.equal(db.artifacts.length, 1, "the frozen artifact stays for a fork or a lineage read");
  assert.equal(db.artifacts[0].id, "art-1");
  assert.equal((await call(env, "/api/games/doomed", "DELETE")).status, 404);
});

test("slugs collide safely and a non-Latin title falls back to the build id", async () => {
  const db = fakeDb({
    builds: [buildOf({ id: "build-a" }), buildOf({ id: "build-b" }), buildOf({ id: "build-c" })],
  });
  const env = envWith({ db });

  const a = await bodyJson(await call(env, "/api/games", "POST", { buildId: "build-a", title: "Same Title" }));
  const b = await bodyJson(await call(env, "/api/games", "POST", { buildId: "build-b", title: "Same Title" }));
  assert.equal(a.game.slug, "same-title");
  assert.equal(b.game.slug, "same-title-2");

  const c = await bodyJson(await call(env, "/api/games", "POST", { buildId: "build-c", title: "方块游戏" }));
  assert.match(c.game.slug, /^game-buildc/);
});

test("the public cap is enforced, but keeping a game private is not", async () => {
  const db = fakeDb({ builds: [buildOf({ id: "build-new" })] });
  for (let index = 0; index < 20; index += 1) {
    seedListing(db, { userId: "u-1", visibility: "public", publishedAt: 1000 + index });
  }
  const env = envWith({ db });

  const refused = await call(env, "/api/games", "POST", { buildId: "build-new", visibility: "public" });
  assert.equal(refused.status, 422);
  assert.equal((await bodyJson(refused)).error, "too_many_public");

  const parked = await call(env, "/api/games", "POST", { buildId: "build-new", visibility: "private" });
  assert.equal(parked.status, 200);
  assert.equal((await bodyJson(parked)).game.visibility, "private");
  assert.equal(db.listings.length, 21);
});

test("the owner's list includes private rows, newest first, with a link only when public", async () => {
  const db = fakeDb({ builds: [buildOf({ id: "build-1", designId: "design-1" })] });
  seedListing(db, { slug: "older", userId: "u-1", visibility: "public", publishedAt: 1000, updatedAt: 1000 });
  seedListing(db, { slug: "newer", userId: "u-1", visibility: "private", updatedAt: 2000 });

  const mine = await bodyJson(await call(envWith({ db }), "/api/games/mine"));
  assert.deepEqual(mine.games.map((game) => game.slug), ["newer", "older"]);
  assert.equal(mine.games[0].playUrl, null);
  assert.equal(mine.games[1].playUrl, "/g/older");
  assert.equal(mine.games[0].designId, "design-1", "the profile can match a listing to its Studio project");

  const other = await bodyJson(await call(envWith({ db, userId: "u-2" }), "/api/games/mine"));
  assert.deepEqual(other.games, []);
});

test("a blocked title never reaches a listing", async () => {
  const db = fakeDb({ builds: [buildOf()] });
  const env = envWith({ db });

  const refused = await call(env, "/api/games", "POST", { buildId: "build-1", title: "Casino night" });
  assert.equal(refused.status, 422);
  const body = await bodyJson(refused);
  assert.equal(body.error, "blocked_text");
  assert.equal(body.category, "gambling");
  assert.equal(db.listings.length, 0);
});





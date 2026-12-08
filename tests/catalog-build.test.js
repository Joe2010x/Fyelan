const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { checksumOf, discoverBrowserGames, buildCatalogue, writeBrowserCatalogue } = require("../scripts/games/catalog-build.js");
const catalog = require("../scripts/games/catalog.js");

const GAMES_DIR = path.join(__dirname, "..", "scripts", "games");

test("the generator discovers the built-in browser games from their engines", () => {
  const games = discoverBrowserGames(GAMES_DIR);
  const ids = games.map((game) => game.id);
  assert.ok(ids.includes("dino"), "dino is discovered from its engine");
  assert.ok(ids.includes("gomoku"), "gomoku is discovered from its engine");
  // mastermind is a room game: it has no browser engine file, so it is not discovered here.
  assert.ok(!ids.includes("mastermind"), "a room game is not discovered from an engine");
});

test("a generated entry matches the hand-authored catalogue entry (no regression)", () => {
  const generated = discoverBrowserGames(GAMES_DIR);
  const handAuthored = catalog.games.filter((game) => game.host === "browser");
  // The generator adds a checksum the hand-authored entry does not carry; compare everything else.
  for (const game of generated) {
    const want = handAuthored.find((entry) => entry.id === game.id);
    assert.ok(want, `${game.id}: has a hand-authored entry to compare against`);
    const { checksum, ...data } = game;
    void checksum;
    assert.deepEqual(data, want, `${game.id}: generated entry matches the catalogue`);
  }
  assert.equal(generated.length, handAuthored.length, "every browser game is generated, and no extra");
});

test("the manifest the generator carries cannot drift from the engine's", () => {
  const generated = discoverBrowserGames(GAMES_DIR);
  for (const game of generated) {
    const engine = require(path.join(GAMES_DIR, game.id, `${game.id}.js`));
    assert.deepEqual(game.manifest, engine.manifest, `${game.id}: manifest matches the engine`);
  }
});

test("the checksum is a stable sha256 of the engine file", () => {
  const dinoFile = path.join(GAMES_DIR, "dino", "dino.js");
  const a = checksumOf(dinoFile);
  const b = checksumOf(dinoFile);
  assert.equal(a, b, "the same file checksums the same");
  assert.match(a, /^[0-9a-f]{64}$/, "a sha256 hex digest");
  const gomokuFile = path.join(GAMES_DIR, "gomoku", "gomoku.js");
  assert.notEqual(a, checksumOf(gomokuFile), "different engines checksum differently");
});

test("a package dropped into the tree is discovered without touching the catalogue (6b)", () => {
  // A fake browser game package: a directory with an engine that exports a `browser` manifest. No
  // edit to the catalogue — the generator discovers it. This is the 6b success criterion: a second
  // game loads without a code change. The i18n *text* is a translation concern (scripts/i18n.js),
  // not the catalogue, so the catalogue itself needs no edit.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "catalog-build-"));
  try {
    const pkgDir = path.join(tmp, "ping");
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, "ping.js"),
      `(function (root, factory) {
        const api = factory();
        if (typeof module !== "undefined" && module.exports) module.exports = api;
        if (root) root.FyelanPing = api;
      })(typeof globalThis !== "undefined" ? globalThis : this, function () {
        return {
          manifest: {
            id: "ping",
            host: "browser",
            runtime: "browser-1",
            name: "Ping",
            summary: "A smoke-test game.",
            author: { type: "builtin", id: "test" },
            players: { min: 1, max: 1 },
            mode: "solo",
          },
          createState: () => ({ phase: "ready" }),
          isFinished: () => false,
          summary: () => ({}),
          mount: () => ({}),
        };
      });`,
      "utf8",
    );

    const games = discoverBrowserGames(tmp);
    const ping = games.find((game) => game.id === "ping");
    assert.ok(ping, "the dropped package is discovered without any catalogue edit");
    assert.equal(ping.href, "/ping", "href is derived by the catalogue's convention");
    assert.equal(ping.i18n.title, "play.ping.title", "i18n keys are derived by the convention");
    assert.match(ping.checksum, /^[0-9a-f]{64}$/, "the dropped package carries a checksum");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildCatalogue merges the room-game seed with the discovered browser games", () => {
  // The hand-authored catalogue's room games are the seed; the generator adds the browser games.
  const roomGames = catalog.games.filter((game) => game.host === "room");
  const generated = buildCatalogue(GAMES_DIR, { roomGames });
  assert.equal(generated.length, catalog.games.length, "the generated catalogue has the same games");
  for (const game of generated) {
    const want = catalog.games.find((entry) => entry.id === game.id);
    assert.ok(want, `${game.id}: the catalogue has a matching entry`);
    if (game.host === "browser") {
      const { checksum, ...data } = game;
      void checksum;
      assert.deepEqual(data, want, `${game.id}: generated browser entry matches the catalogue`);
    }
  }
  assert.ok(generated.find((game) => game.id === "mastermind"), "the room game survives the merge");
});

test("the committed generated catalogue (what /play loads) matches the hand-authored one (no regression)", () => {
  // scripts/games/catalog.generated.js is the file play/index.html loads; guard the committed file
  // against the hand-authored scripts/games/catalog.js so the live page cannot silently drift.
  const generated = require("../scripts/games/catalog.generated.js");
  assert.equal(generated.games.length, catalog.games.length, "the generated catalogue has the same games");
  for (const game of generated.games) {
    const want = catalog.games.find((entry) => entry.id === game.id);
    assert.ok(want, `${game.id}: the hand-authored catalogue has a matching entry`);
    // The generated entry adds a checksum the hand-authored entry does not carry; compare the rest.
    const { checksum, ...data } = game;
    void checksum;
    if (game.host === "browser") {
      assert.deepEqual(data, want, `${game.id}: generated catalogue entry matches the hand-authored one`);
    }
  }
  // The API the hub and account pages read behaves the same.
  assert.equal(generated.listGames().length, catalog.listGames().length, "listGames agrees");
  assert.ok(generated.getGame("dino"), "getGame finds a game");
  assert.equal(generated.getGame("nope"), null, "getGame returns null for an unknown game");
});

test("the committed generated catalogue is exactly what the build produces (no build drift, 3-min)", () => {
  // The deploy-time build (scripts/build-catalogue.js) must produce the committed
  // scripts/games/catalog.generated.js byte-for-byte: if a package changed but the committed file
  // was not re-built (or was hand-edited), this fails. It is the CI drift gate the workflow runs
  // (npm run build:catalogue + git diff --exit-code) as a node test too, so the "deploy-time,
  // immutable" guarantee holds wherever the suite runs. docs/promptplay-platform.md §12, 6b / 3-min.
  const roomGames = catalog.games.filter((game) => game.host === "room");
  const built = writeBrowserCatalogue(GAMES_DIR, { roomGames });
  const committed = fs.readFileSync(path.join(GAMES_DIR, "catalog.generated.js"), "utf8");
  assert.equal(built, committed, "a fresh build matches the committed catalogue — no drift");
});
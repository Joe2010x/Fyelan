const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const catalog = require("../scripts/games/catalog.js");

const root = path.join(__dirname, "..");
const REQUIRED_ENGINE_EXPORTS = ["createState", "start", "jump", "step", "isFinished", "score", "summary", "mount"];

test("the catalogue lists the built-in games with the fields the hub renders", () => {
  const games = catalog.listGames();
  const ids = games.map((game) => game.id);
  assert.ok(ids.includes("mastermind"));
  assert.ok(ids.includes("dino"));

  for (const game of games) {
    assert.equal(typeof game.id, "string");
    assert.ok(["room", "browser"].includes(game.host), `${game.id}: host`);
    assert.ok(game.href.startsWith("/"), `${game.id}: href is a site path`);
    for (const key of ["title", "lead", "cta", "tag"]) {
      assert.match(game.i18n[key], /^play\./, `${game.id}: i18n.${key}`);
    }
  }
});

test("a browser game ships a pure engine that matches the catalogue manifest", () => {
  for (const game of catalog.listGames()) {
    if (game.host !== "browser") continue;

    const enginePath = path.join(root, "scripts", "games", game.id, `${game.id}.js`);
    assert.ok(fs.existsSync(enginePath), `${game.id}: engine exists at ${enginePath}`);
    const engine = require(enginePath);

    for (const name of REQUIRED_ENGINE_EXPORTS) {
      assert.equal(typeof engine[name], "function", `${game.id}: engine exports ${name}()`);
    }
    assert.deepEqual(engine.manifest, game.manifest, `${game.id}: catalogue and engine manifests must not drift`);
    assert.equal(engine.manifest.host, "browser");

    const page = path.join(root, game.id, "index.html");
    assert.ok(fs.existsSync(page), `${game.id}: page exists at ${page}`);
  }
});

test("getGame finds by id and returns null for an unknown one", () => {
  assert.equal(catalog.getGame("dino").id, "dino");
  assert.equal(catalog.getGame("nope"), null);
});

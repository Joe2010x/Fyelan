/**
 * The deploy-time catalogue generator (6b, first increment).
 *
 * The client catalogue (scripts/games/catalog.js) is a hand-authored menu: adding a built-in
 * browser game means editing it (docs/promptplay-platform.md §12, 6b). This generator makes the
 * catalogue a *build* of the packages under scripts/games/<id>/, so adding a browser game is
 * dropping a package — an engine that exports a `manifest`, plus a page — not a shared-code edit.
 * That is the 6b success criterion, "a second game loads without a code change".
 *
 * It reads each engine's `manifest` (the single source of truth; game-catalog.test.js already
 * guards that the catalogue's manifest cannot drift from it) and derives the two presentation
 * fields the engine does not carry — `href` and the `i18n` keys — by the conventions the catalogue
 * already follows (`/<id>`, `play.<id>.{title,lead,cta,tag}`). A `checksum` (sha256 of the engine
 * file) rides along so a later drift between a committed catalogue and its engine is detectable,
 * the same way the workflow test guards the two `ws` versions.
 *
 * Node-only (it reads the filesystem), so it is a build tool, not a browser module — the catalogue
 * it produces is the data the browser loads. Pure and require-able by `node --test`: a given tree
 * yields the same catalogue every build (the checksum is recomputed from bytes, never cached).
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

/** sha256 of a file's bytes, hex — the package checksum. Recomputed per call, so it reflects the file as it is now. */
function checksumOf(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/**
 * One catalogue entry from a browser game's engine. The manifest is taken as-is (the engine is the
 * source of truth); `href` and the `i18n` keys are derived by the catalogue's own conventions so a
 * package is self-describing. The `checksum` is not part of the manifest — it is added here for
 * drift detection.
 */
function entryFromEngine(engine, { file }) {
  const manifest = engine.manifest;
  return {
    id: manifest.id,
    host: manifest.host,
    runtime: manifest.runtime,
    href: manifest.host === "room" ? "/r" : `/${manifest.id}`,
    manifest,
    i18n: {
      title: `play.${manifest.id}.title`,
      lead: `play.${manifest.id}.lead`,
      cta: `play.${manifest.id}.cta`,
      tag: `play.${manifest.id}.tag`,
    },
    checksum: checksumOf(file),
  };
}

/**
 * Discover the built-in browser games: every `scripts/games/<id>/<id>.js` that exports a `browser`
 * manifest. Room games (a server game such as mastermind, with no browser engine) are not
 * discoverable here — they are supplied to buildCatalogue as a seed.
 */
function discoverBrowserGames(gamesDir) {
  const games = [];
  for (const id of fs.readdirSync(gamesDir).sort()) {
    const dir = path.join(gamesDir, id);
    if (!fs.statSync(dir).isDirectory()) continue;
    const file = path.join(dir, `${id}.js`);
    if (!fs.existsSync(file)) continue;
    const engine = require(file); // the UMD wrapper sets module.exports to the engine's api
    if (!engine || !engine.manifest || typeof engine.manifest.id !== "string") continue;
    if (engine.manifest.host !== "browser") continue; // only browser games carry an engine file
    games.push(entryFromEngine(engine, { file }));
  }
  return games;
}

/**
 * The full catalogue: room-game seeds (mastermind — no engine to discover) followed by the
 * discovered browser games by id. This reproduces the hand-authored order (mastermind, dino,
 * gomoku). Room entries are passed through unchanged (they carry no engine, so no checksum).
 */
function buildCatalogue(gamesDir, { roomGames = [] } = {}) {
  return [...roomGames, ...discoverBrowserGames(gamesDir)];
}

module.exports = { checksumOf, entryFromEngine, discoverBrowserGames, buildCatalogue };
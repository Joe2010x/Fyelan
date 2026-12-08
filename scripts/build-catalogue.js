/**
 * The deploy-time catalogue build (6b): regenerate scripts/games/catalog.generated.js from the
 * packages under scripts/games/<id>/ plus the hand-authored room-game seeds (mastermind has no
 * browser engine, so it is a seed). The generated file is what /play loads — it is a static asset
 * (deploy-time, immutable), so re-run this build after dropping a package and commit the result;
 * never edit the generated file by hand. The hand-authored scripts/games/catalog.js is the fixture
 * tests/catalog-build.test.js guards the generated file against, and the browser's fallback.
 *
 * docs/promptplay-platform.md §12, 6b.
 */
const path = require("node:path");
const { writeBrowserCatalogue } = require("./games/catalog-build.js");
const catalog = require("./games/catalog.js");

const gamesDir = path.join(__dirname, "games");
// Room games (a server game like mastermind, no browser engine) are the seed; browser games are
// discovered from the directory by writeBrowserCatalogue.
const roomGames = catalog.games.filter((game) => game.host === "room");

const out = path.join(gamesDir, "catalog.generated.js");
writeBrowserCatalogue(gamesDir, { roomGames, out });
/**
 * Loads game packages from `games/<id>/` and refuses anything the runtime cannot run.
 *
 * A package is `manifest.json` + `engine.js` (+ optional `ui.json`), see
 * docs/promptplay-platform.md §4. Validation happens here and not in the transport, so a broken
 * package fails at load time with a readable message instead of misbehaving mid-match.
 */
const { readdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");

/** Bump only when the engine contract changes (manifest `runtime` field). */
const RUNTIME_API = 1;

const GAMES_DIR = join(__dirname, "..", "games");

/** Everything the room needs to drive a match. */
const REQUIRED_ENGINE_EXPORTS = [
  "createState",
  "applyMove",
  "enlist",
  "retire",
  "tick",
  "view",
  "isFinished",
  "summary",
];

function invalid(message) {
  const error = new Error(message);
  error.code = "invalid_game_package";
  return error;
}

function isPositiveInt(value) {
  return Number.isInteger(value) && value > 0;
}

function isNonNegativeNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Shapes the manifest is allowed to have. Throws `invalid_game_package` on the first problem so
 * the message points at one thing to fix.
 */
function validateManifest(manifest, source = "manifest") {
  if (!manifest || typeof manifest !== "object") throw invalid(`${source}: not an object`);

  if (typeof manifest.id !== "string" || manifest.id.length === 0) {
    throw invalid(`${source}: "id" must be a non-empty string`);
  }
  if (manifest.runtime !== RUNTIME_API) {
    throw invalid(
      `${source}: asks for runtime ${JSON.stringify(manifest.runtime)}, this server speaks ${RUNTIME_API}`,
    );
  }
  if (typeof manifest.name !== "string" || manifest.name.length === 0) {
    throw invalid(`${source}: "name" must be a non-empty string`);
  }
  if (typeof manifest.summary !== "string") {
    throw invalid(`${source}: "summary" must be a string`);
  }

  const players = manifest.players ?? {};
  if (!isPositiveInt(players.min)) throw invalid(`${source}: players.min must be an integer >= 1`);
  if (!isPositiveInt(players.max)) throw invalid(`${source}: players.max must be an integer >= 1`);
  if (players.max < players.min) throw invalid(`${source}: players.max must be >= players.min`);

  // Limits are shared by every game; `maxAttempts` is Mastermind-specific, so it is optional here.
  const limits = manifest.limits ?? {};
  if (limits.maxAttempts !== undefined && !isPositiveInt(limits.maxAttempts)) {
    throw invalid(`${source}: limits.maxAttempts must be an integer >= 1`);
  }
  if (!isNonNegativeNumber(limits.matchSeconds) || limits.matchSeconds === 0) {
    throw invalid(`${source}: limits.matchSeconds must be > 0`);
  }
  if (!isNonNegativeNumber(limits.rematchSeconds)) {
    throw invalid(`${source}: limits.rematchSeconds must be >= 0`);
  }

  // `slots` / `colors` describe the Mastermind board; a game that does not use them omits them,
  // but if present they must still be sane. This is what lets `games/gomoku` load unchanged (D3).
  const config = manifest.config ?? {};
  if (config.slots !== undefined && !isPositiveInt(config.slots)) {
    throw invalid(`${source}: config.slots must be an integer >= 1`);
  }
  if (config.colors !== undefined && (!isPositiveInt(config.colors) || config.colors < 2)) {
    throw invalid(`${source}: config.colors must be an integer >= 2`);
  }
  if (config.allowRepeats !== undefined && typeof config.allowRepeats !== "boolean") {
    throw invalid(`${source}: config.allowRepeats must be a boolean`);
  }
  if (
    config.allowRepeats === false &&
    isPositiveInt(config.slots) &&
    isPositiveInt(config.colors) &&
    config.colors < config.slots
  ) {
    throw invalid(`${source}: config.colors must be >= config.slots when repeats are not allowed`);
  }

  return manifest;
}

function readManifest(id, gamesDir) {
  const path = join(gamesDir, id, "manifest.json");
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    throw invalid(`no manifest at ${path}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (cause) {
    throw invalid(`${path}: ${cause.message}`);
  }
  return validateManifest(manifest, `games/${id}/manifest.json`);
}

/** Load one package by id. Throws `invalid_game_package` when it cannot be run. */
function loadGame(id, gamesDir = GAMES_DIR) {
  const manifest = readManifest(id, gamesDir);

  if (manifest.id !== id) {
    throw invalid(`games/${id}/manifest.json: "id" is ${JSON.stringify(manifest.id)}, expected ${JSON.stringify(id)}`);
  }

  let engine;
  try {
    engine = require(join(gamesDir, id, "engine.js"));
  } catch (cause) {
    throw invalid(`games/${id}/engine.js: ${cause.message}`);
  }
  for (const name of REQUIRED_ENGINE_EXPORTS) {
    if (typeof engine[name] !== "function") {
      throw invalid(`games/${id}/engine.js does not export ${name}()`);
    }
  }

  let ui = null;
  if (typeof manifest.ui === "string") {
    try {
      ui = JSON.parse(readFileSync(join(gamesDir, id, manifest.ui), "utf8"));
    } catch (cause) {
      throw invalid(`games/${id}/${manifest.ui}: ${cause.message}`);
    }
  }

  return { id, manifest, engine, ui };
}

/** Ids of every directory that looks like a package, sorted. */
function listGameIds(gamesDir = GAMES_DIR) {
  return readdirSync(gamesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** Load every package, skipping the broken ones with a warning instead of crashing the server. */
function loadCatalogue(gamesDir = GAMES_DIR) {
  const games = [];
  const broken = [];
  for (const id of listGameIds(gamesDir)) {
    try {
      games.push(loadGame(id, gamesDir));
    } catch (error) {
      broken.push({ id, message: error.message });
    }
  }
  return { games, broken };
}

module.exports = {
  RUNTIME_API,
  GAMES_DIR,
  REQUIRED_ENGINE_EXPORTS,
  validateManifest,
  loadGame,
  listGameIds,
  loadCatalogue,
};

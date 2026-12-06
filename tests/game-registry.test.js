const test = require("node:test");
const assert = require("node:assert/strict");

const registry = require("../game/registry.js");
const manifest = require("../games/mastermind/manifest.json");

function withManifest(patch) {
  return { ...manifest, ...patch };
}

test("the bundled mastermind package loads with a complete engine", () => {
  const game = registry.loadGame("mastermind");

  assert.equal(game.id, "mastermind");
  assert.equal(game.manifest.runtime, registry.RUNTIME_API);
  assert.equal(game.manifest.config.slots, 4);
  assert.equal(game.manifest.config.colors, 6);
  for (const name of registry.REQUIRED_ENGINE_EXPORTS) {
    assert.equal(typeof game.engine[name], "function", `engine.${name} is missing`);
  }
});

test("a package asking for an unknown runtime is refused instead of half-run", () => {
  assert.throws(
    () => registry.validateManifest(withManifest({ runtime: registry.RUNTIME_API + 1 })),
    /runtime 2, this server speaks 1/,
  );
  assert.throws(() => registry.validateManifest(withManifest({ runtime: undefined })), /runtime/);
});

test("a manifest without an id, a name, limits or config is refused", () => {
  assert.throws(() => registry.validateManifest(withManifest({ id: "" })), /"id"/);
  assert.throws(() => registry.validateManifest(withManifest({ name: 12 })), /"name"/);
  assert.throws(() => registry.validateManifest(withManifest({ limits: {} })), /maxAttempts/);
  assert.throws(() => registry.validateManifest(withManifest({ limits: { maxAttempts: 1 } })), /matchSeconds/);
  assert.throws(() => registry.validateManifest(withManifest({ config: {} })), /slots/);
  assert.throws(() => registry.validateManifest(withManifest({ config: { slots: 4, colors: 1 } })), /colors/);
});

test("a no-repeat configuration with fewer colours than slots is refused up front", () => {
  assert.throws(
    () => registry.validateManifest(withManifest({ config: { slots: 4, colors: 3, allowRepeats: false } })),
    /config.colors must be >= config.slots/,
  );
});

test("player counts must be sane", () => {
  assert.throws(() => registry.validateManifest(withManifest({ players: { min: 0, max: 4 } })), /players.min/);
  assert.throws(() => registry.validateManifest(withManifest({ players: { min: 3, max: 2 } })), /players.max/);
});

test("the ui description matches the palette the engine uses", () => {
  const game = registry.loadGame("mastermind");

  assert.ok(game.ui, "ui.json should be loaded");
  assert.equal(game.ui.palette.length, game.manifest.config.colors);
  assert.equal(game.ui.slots, game.manifest.config.slots);
  for (const [index, swatch] of game.ui.palette.entries()) {
    assert.equal(swatch.id, index);
    assert.match(swatch.color, /^#[0-9a-f]{6}$/i);
  }
});

test("a missing package fails with a readable message", () => {
  assert.throws(() => registry.loadGame("does-not-exist"), /no manifest at/);
});

test("the catalogue lists mastermind and nothing broken", () => {
  assert.ok(registry.listGameIds().includes("mastermind"));

  const { games, broken } = registry.loadCatalogue();
  assert.deepEqual(broken, []);
  assert.ok(games.some((game) => game.id === "mastermind"));
});

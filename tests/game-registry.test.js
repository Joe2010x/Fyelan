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

test("the bundled gomoku package loads with a turn-based engine and no colour slots", () => {
  const game = registry.loadGame("gomoku");

  assert.equal(game.id, "gomoku");
  assert.equal(game.manifest.runtime, registry.RUNTIME_API);
  assert.equal(game.manifest.config.shape, "square-15");
  assert.equal(game.manifest.config.win, 5);
  assert.equal(game.manifest.config.slots, undefined, "gomoku has no colour slots");
  assert.equal(game.manifest.players.min, 2);
  assert.equal(game.manifest.players.max, 4, "gomoku seats up to four players");
  for (const name of registry.REQUIRED_ENGINE_EXPORTS) {
    assert.equal(typeof game.engine[name], "function", `gomoku engine.${name} is missing`);
  }
});

test("a package asking for an unknown runtime is refused instead of half-run", () => {
  assert.throws(
    () => registry.validateManifest(withManifest({ runtime: registry.RUNTIME_API + 1 })),
    /runtime 2, this server speaks 1/,
  );
  assert.throws(() => registry.validateManifest(withManifest({ runtime: undefined })), /runtime/);
});

test("a manifest without an id, a name or the shared limits is refused", () => {
  assert.throws(() => registry.validateManifest(withManifest({ id: "" })), /"id"/);
  assert.throws(() => registry.validateManifest(withManifest({ name: 12 })), /"name"/);
  assert.throws(() => registry.validateManifest(withManifest({ limits: {} })), /matchSeconds/);
  assert.throws(() => registry.validateManifest(withManifest({ limits: { maxAttempts: 1 } })), /matchSeconds/);
  assert.throws(() => registry.validateManifest(withManifest({ config: { slots: 4, colors: 1 } })), /colors/);
  // `slots`/`colors` are Mastermind-shaped, not required of every game, so an empty config is fine.
  assert.doesNotThrow(() => registry.validateManifest(withManifest({ config: {} })));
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
  assert.ok(games.some((game) => game.id === "gomoku"));
});

/** HSL of a `#rrggbb` colour: hue in degrees, lightness 0–1. */
function hexToHsl(hex) {
  const value = hex.replace("#", "");
  const red = parseInt(value.slice(0, 2), 16) / 255;
  const green = parseInt(value.slice(2, 4), 16) / 255;
  const blue = parseInt(value.slice(4, 6), 16) / 255;

  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  const delta = max - min;
  if (delta === 0) return { h: 0, l: lightness };

  let hue;
  if (max === red) hue = ((green - blue) / delta) % 6;
  else if (max === green) hue = (blue - red) / delta + 2;
  else hue = (red - green) / delta + 4;

  return { h: (hue * 60 + 360) % 360, l: lightness };
}

test("palette colours are far enough apart to tell apart on a 22 px swatch", () => {
  const { ui } = registry.loadGame("mastermind");
  const colours = ui.palette.map((swatch) => ({ ...swatch, ...hexToHsl(swatch.color) }));

  // The first version had red, orange and amber within 24° and 18° of each other, and players
  // could not tell the balls apart. Every pair must now differ by a real hue gap or a real
  // lightness gap — one of the two, not a few degrees and nothing else.
  for (let a = 0; a < colours.length; a += 1) {
    for (let b = a + 1; b < colours.length; b += 1) {
      const separation = Math.abs(colours[a].h - colours[b].h);
      const hueGap = Math.min(separation, 360 - separation);
      const lightGap = Math.abs(colours[a].l - colours[b].l) * 100;

      assert.ok(
        hueGap >= 30 || lightGap >= 20,
        `${colours[a].label} and ${colours[b].label} are too similar ` +
          `(${Math.round(hueGap)}° hue apart, ${Math.round(lightGap)}% lightness apart)`,
      );
    }
  }
});


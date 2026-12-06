const test = require("node:test");
const assert = require("node:assert/strict");

const dino = require("../scripts/games/dino/dino.js");
const { CONFIG } = dino;

/** Deterministic rng so a whole run is reproducible (rules inject randomness, D6). */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const rng = () => 0.5;

test("the manifest declares a solo, browser-hosted game (the fallback tier)", () => {
  assert.equal(dino.manifest.id, "dino");
  assert.equal(dino.manifest.host, "browser");
  assert.equal(dino.manifest.runtime, "browser-1");
  assert.equal(dino.manifest.mode, "solo");
  assert.deepEqual(dino.manifest.players, { min: 1, max: 1 });
  assert.equal(dino.RUNTIME_API, "browser-1");
});

test("a fresh state is ready, grounded on the floor, and scores nothing", () => {
  const state = dino.createState();
  assert.equal(state.phase, "ready");
  assert.equal(state.player.grounded, true);
  assert.equal(state.player.y, CONFIG.groundY - CONFIG.playerH);
  assert.equal(dino.score(state), 0);
  assert.equal(dino.isFinished(state), false);
});

test("any jump input starts the run and hops; a second mid-air jump is ignored", () => {
  const hopped = dino.jump(dino.createState());
  assert.equal(hopped.phase, "running");
  assert.equal(hopped.player.grounded, false);
  assert.ok(hopped.player.vy < 0, "hop goes up");

  const again = dino.jump(hopped);
  assert.equal(again.player.vy, hopped.player.vy, "no double jump");
  assert.equal(again.player.grounded, false);
});

test("gravity brings the dino back to the floor", () => {
  let state = { ...dino.createState(), nextSpawn: 1e9 };
  state = dino.jump(state);
  for (let i = 0; i < 40; i += 1) state = dino.step(state, 0.05, rng);
  assert.equal(state.player.grounded, true);
  assert.equal(state.player.y, CONFIG.groundY - CONFIG.playerH);
  assert.equal(state.player.vy, 0);
});

test("step refuses to run without an rng", () => {
  const state = dino.start(dino.createState());
  assert.throws(() => dino.step(state, 0.016), TypeError);
});

test("speed rises with elapsed time and is capped", () => {
  assert.equal(dino.speedFor(0), CONFIG.speedMin);
  assert.ok(dino.speedFor(10) > dino.speedFor(0));
  assert.equal(dino.speedFor(1e6), CONFIG.speedMax);
});

test("obstacles scroll left and passing one adds points", () => {
  const w = 20;
  const h = 40;
  let state = dino.start(dino.createState());
  state = {
    ...state,
    obstacles: [{ x: CONFIG.playerX - w - 1, y: CONFIG.groundY - h, w, h, passed: false }],
  };
  const before = state.score;
  state = dino.step(state, 0.001, rng);
  assert.equal(state.cleared, 1, "the obstacle is counted as cleared");
  assert.ok(state.score - before >= CONFIG.clearedBonus, "clearing grants the bonus");
  assert.equal(dino.isFinished(state), false);
});

test("hitting an obstacle ends the run and freezes the score", () => {
  const h = 40;
  let state = dino.start(dino.createState());
  state = {
    ...state,
    obstacles: [{ x: CONFIG.playerX + 10, y: CONFIG.groundY - h, w: 20, h, passed: false }],
  };
  state = dino.step(state, 0.001, rng);
  assert.equal(state.phase, "over");
  assert.equal(dino.isFinished(state), true);

  const frozen = state.score;
  const again = dino.step(state, 0.05, rng);
  assert.equal(again.score, frozen, "a finished run does not change");
  assert.equal(again.phase, "over");
});

test("rectsCollide is a plain AABB test with an inset", () => {
  const a = { x: 0, y: 0, w: 10, h: 10 };
  assert.equal(dino.rectsCollide(a, { x: 5, y: 5, w: 10, h: 10 }), true);
  assert.equal(dino.rectsCollide(a, { x: 20, y: 0, w: 10, h: 10 }), false);
});

test("a run is reproducible from a seeded rng", () => {
  function run(seed) {
    let state = dino.start(dino.createState());
    const random = seeded(seed);
    for (let i = 0; i < 300; i += 1) state = dino.step(state, 1 / 60, random);
    return state;
  }

  const a = run(42);
  const b = run(42);
  assert.equal(a.score, b.score);
  assert.equal(a.phase, b.phase);
  assert.equal(a.obstacles.length, b.obstacles.length);
});

test("summary reports this round's score", () => {
  let state = dino.start(dino.createState());
  state = dino.step(state, 0.05, rng);
  const summary = dino.summary(state);
  assert.equal(summary.gameId, "dino");
  assert.equal(summary.score, dino.score(state));
  assert.ok(summary.durationMs >= 0);
});

test("music data is well-formed and hz() maps MIDI to concert pitch", () => {
  assert.equal(Math.round(dino.hz(69)), 440, "A4 = 440 Hz");
  assert.equal(dino.MUSIC.bass.length, dino.MUSIC.lead.length);
  assert.equal(dino.MUSIC.lead.length, dino.MUSIC.hat.length);
  assert.ok(dino.MUSIC.step > 0);
});

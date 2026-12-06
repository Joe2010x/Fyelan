const test = require("node:test");
const assert = require("node:assert/strict");

const engine = require("../games/mastermind/engine.js");
const manifest = require("../games/mastermind/manifest.json");
const { createRng } = require("../game/rng.js");

const NOW = 1_700_000_000_000;

/** A manifest with a few fields replaced, for the "not allowed here" cases. */
function variant({ config = {}, limits = {} } = {}) {
  return {
    ...manifest,
    config: { ...manifest.config, ...config },
    limits: { ...manifest.limits, ...limits },
  };
}

function newState({ players = ["p1"], seed = 1, now = NOW, secret, gameManifest = manifest } = {}) {
  return engine.createState({
    manifest: gameManifest,
    playerIds: players,
    rng: createRng(seed),
    now,
    secret,
  });
}

test("a guess that matches the code scores four exact hits", () => {
  assert.deepEqual(engine.score([0, 1, 2, 3], [0, 1, 2, 3]), { exact: 4, misplaced: 0 });
});

test("a guess sharing no colours scores nothing", () => {
  assert.deepEqual(engine.score([0, 0, 0, 0], [5, 4, 3, 2]), { exact: 0, misplaced: 0 });
});

test("repeated colours are counted once per secret slot, never twice", () => {
  // [1,1,2,3] vs [1,2,1,1]: slot 0 is exact; the remaining secret is [1,2,3] and the remaining
  // guess is [2,1,1], so exactly two colours can be matched once each.
  assert.deepEqual(engine.score([1, 1, 2, 3], [1, 2, 1, 1]), { exact: 1, misplaced: 2 });
});

test("extra copies in the guess do not inflate the score", () => {
  assert.deepEqual(engine.score([1, 2, 3, 4], [1, 1, 1, 1]), { exact: 1, misplaced: 0 });
});

test("extra copies in the secret are not reusable by one guess colour", () => {
  assert.deepEqual(engine.score([1, 1, 1, 1], [1, 2, 2, 2]), { exact: 1, misplaced: 0 });
});

test("a fresh match starts playing with a full attempt budget", () => {
  const state = newState({ secret: [0, 1, 2, 3] });
  assert.equal(state.phase, "playing");
  assert.equal(state.version, 1);
  assert.equal(state.startedAt, NOW);
  assert.equal(state.deadlineAt, NOW + manifest.limits.matchSeconds * 1000);
  assert.deepEqual(state.secret, [0, 1, 2, 3]);
  assert.equal(state.players.p1.attempts.length, 0);
});

test("createState insists on an injected clock and randomness", () => {
  assert.throws(
    () => engine.createState({ manifest, playerIds: ["p1"], rng: createRng(1) }),
    /numeric `now`/,
  );
  assert.throws(
    () => engine.createState({ manifest, playerIds: ["p1"], now: NOW }),
    /`rng` function/,
  );
});

test("a supplied secret is validated instead of trusted", () => {
  assert.throws(() => newState({ secret: [0, 1, 2] }), /4 slots/);
  assert.throws(() => newState({ secret: [0, 1, 2, 6] }), /0\.\.5/);
  assert.throws(
    () => newState({ secret: [0, 0, 1, 2], gameManifest: variant({ config: { allowRepeats: false } }) }),
    /repeated colours/,
  );
});

test("generated secrets stay inside the palette", () => {
  const state = newState({ players: [], seed: 99 });
  assert.equal(state.secret.length, manifest.config.slots);
  for (const colour of state.secret) {
    assert.ok(Number.isInteger(colour) && colour >= 0 && colour < manifest.config.colors);
  }
});

test("a no-repeat configuration draws distinct colours", () => {
  const state = newState({ players: [], seed: 5, gameManifest: variant({ config: { allowRepeats: false } }) });
  assert.equal(new Set(state.secret).size, manifest.config.slots);
});

test("the same seed produces the same code", () => {
  const first = newState({ players: [], seed: 123 });
  const second = newState({ players: [], seed: 123 });
  assert.deepEqual(first.secret, second.secret);
});

test("guesses are rejected when the shape or the palette is wrong", () => {
  const state = newState();
  const codes = (move) => engine.applyMove(state, { playerId: "p1", move, now: NOW }).error.code;

  assert.equal(codes([0, 1, 2]), "wrong_length");
  assert.equal(codes([0, 1, 2, 3, 4]), "wrong_length");
  assert.equal(codes(0), "not_an_array");
  assert.equal(codes([0, 1, 2, 6]), "bad_colour");
  assert.equal(codes([0, 1, 2, -1]), "bad_colour");
  assert.equal(codes([0, 1, 2, 1.5]), "bad_colour");
});

test("repeated colours are refused when the configuration forbids them", () => {
  const state = newState({ gameManifest: variant({ config: { allowRepeats: false } }) });
  const result = engine.applyMove(state, { playerId: "p1", move: [1, 1, 2, 3], now: NOW });
  assert.equal(result.error.code, "repeats_not_allowed");
});

test("only players in the match may guess", () => {
  const state = newState();
  const result = engine.applyMove(state, { playerId: "intruder", move: [0, 1, 2, 3], now: NOW });
  assert.equal(result.error.code, "unknown_player");
});

test("applyMove never mutates the state it was given", () => {
  const state = newState({ secret: [0, 1, 2, 3] });
  const before = JSON.stringify(state);

  engine.applyMove(state, { playerId: "p1", move: [0, 1, 2, 4], now: NOW + 1000 });

  assert.equal(JSON.stringify(state), before);
  assert.equal(state.version, 1);
  assert.equal(state.players.p1.attempts.length, 0);
});

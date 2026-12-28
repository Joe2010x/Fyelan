const test = require("node:test");
const assert = require("node:assert/strict");

const engine = require("../scripts/games/snake/snake.js");
const { createRng } = require("../game/rng.js");

const CONFIG = engine.CONFIG;

/** Step with the frame clamp in mind: run fixed frames until `seconds` have elapsed. */
function advance(state, seconds, rng) {
  let next = state;
  let left = seconds;
  while (left > 1e-9) {
    const dt = Math.min(left, CONFIG.maxDt);
    next = engine.step(next, dt, rng);
    left -= dt;
  }
  return next;
}

/** A hand-built running state: the snake coiled horizontally near the middle, food at a fixed cell. */
function running(extra = {}) {
  const state = engine.createState({ difficulty: "medium" });
  const y = Math.floor(CONFIG.size / 2);
  const snake = [
    { x: 3, y },
    { x: 4, y },
    { x: 5, y },
  ];
  return { ...state, phase: "running", snake, direction: { x: 1, y: 0 }, food: { x: 10, y }, ...extra };
}

/** The same board at the hard cadence (0.1 s per move) for tests that step a short interval. */
function runningHard(extra = {}) {
  const state = running(extra);
  return {
    ...state,
    difficulty: "hard",
    moveInterval: CONFIG.intervals.hard,
    ...extra,
  };
}

test("the manifest declares a solo, browser-hosted game (the fallback tier)", () => {
  assert.equal(engine.manifest.id, "snake");
  assert.equal(engine.manifest.host, "browser");
  assert.equal(engine.manifest.runtime, "browser-1");
  assert.equal(engine.manifest.mode, "solo");
  assert.deepEqual(engine.manifest.players, { min: 1, max: 1 });
  assert.equal(engine.RUNTIME_API, "browser-1");
});

test("a fresh state is ready with a three-segment snake heading right and no food yet", () => {
  const state = engine.createState({ difficulty: "medium" });
  assert.equal(state.phase, "ready");
  assert.equal(state.snake.length, 3);
  assert.deepEqual(state.direction, { x: 1, y: 0 });
  assert.equal(state.food, null);
  assert.equal(state.foodsEaten, 0);
  assert.equal(engine.score(state), 0);
  assert.equal(engine.isFinished(state), false);
});

test("each difficulty has its own move interval", () => {
  const easy = engine.createState({ difficulty: "easy" });
  const medium = engine.createState({ difficulty: "medium" });
  const hard = engine.createState({ difficulty: "hard" });
  assert.ok(easy.moveInterval > medium.moveInterval);
  assert.ok(medium.moveInterval > hard.moveInterval);
  assert.equal(engine.createState({ difficulty: "nope" }).difficulty, "medium");
});

test("start places the first food on an empty cell, deterministically for a seed", () => {
  const a = engine.start(engine.createState({ difficulty: "medium", seed: 7 }), createRng(7));
  const b = engine.start(engine.createState({ difficulty: "medium", seed: 7 }), createRng(7));
  assert.deepEqual(a.food, b.food, "same seed, same food");
  assert.equal(a.phase, "running");
  assert.ok(
    !a.snake.some((part) => part.x === a.food.x && part.y === a.food.y),
    "food never lands on the snake",
  );
});

test("start refuses to run without an rng", () => {
  assert.throws(() => engine.start(engine.createState({ difficulty: "medium" })), TypeError);
});

test("the snake advances one cell per move interval and keeps its length", () => {
  const state = runningHard();
  const before = state.snake.slice();
  const next = advance(state, CONFIG.intervals.hard + 0.01, createRng(1));
  assert.equal(next.snake.length, before.length);
  assert.deepEqual(next.snake.at(-1), { x: before.at(-1).x + 1, y: before.at(-1).y });
  assert.equal(next.version, state.version + 1, "a step that moved the snake bumps the version");
});

test("a short frame does not move the snake", () => {
  const state = runningHard();
  const next = engine.step(state, 0.001, createRng(1));
  assert.deepEqual(next.snake, state.snake);
  assert.equal(next.version, state.version);
});

test("eating food grows the snake by one and scores a point", () => {
  const y = Math.floor(CONFIG.size / 2);
  const state = runningHard({ food: { x: 6, y } });
  const next = advance(state, CONFIG.intervals.hard + 0.01, createRng(1));
  assert.equal(next.snake.length, 4);
  assert.equal(next.foodsEaten, 1);
  assert.equal(engine.score(next), 1);
  assert.ok(
    !next.snake.some((part) => part.x === next.food.x && part.y === next.food.y),
    "the next food lands on an empty cell",
  );
});

test("hitting the wall ends the run", () => {
  const state = runningHard({
    snake: [
      { x: CONFIG.size - 2, y: 5 },
      { x: CONFIG.size - 1, y: 5 },
    ],
  });
  const next = advance(state, CONFIG.intervals.hard + 0.01, createRng(1));
  assert.equal(next.phase, "over");
  assert.equal(next.finishedReason, "wall");
  assert.equal(engine.isFinished(next), true);
});

test("hitting itself ends the run", () => {
  // The head is at (6,5) moving down; (6,6) is the second segment, so the next step bites the body.
  const state = runningHard({
    snake: [
      { x: 5, y: 5 },
      { x: 5, y: 6 },
      { x: 6, y: 6 },
      { x: 6, y: 5 },
    ],
    direction: { x: 0, y: 1 },
    food: { x: 15, y: 15 },
  });
  const next = advance(state, CONFIG.intervals.hard + 0.01, createRng(1));
  assert.equal(next.phase, "over");
  assert.equal(next.finishedReason, "self");
});

test("the run also ends when the clock runs out", () => {
  const state = runningHard({ elapsed: CONFIG.maxSeconds - 0.01 });
  const next = engine.step(state, 0.02, createRng(1));
  assert.equal(next.phase, "over");
  assert.equal(next.finishedReason, "deadline");
});

test("turning back on itself is ignored, other turns are accepted", () => {
  const state = running();
  const back = engine.turn(state, { x: -1, y: 0 });
  assert.deepEqual(back.direction, { x: 1, y: 0 }, "a 180° turn is refused");
  const up = engine.turn(state, { x: 0, y: -1 });
  assert.deepEqual(up.direction, { x: 0, y: -1 }, "a 90° turn is accepted");
  const same = engine.turn(state, { x: 1, y: 0 });
  assert.deepEqual(same.direction, { x: 1, y: 0 });
});

test("a finished run does not move", () => {
  const state = { ...running(), phase: "over", finishedReason: "wall" };
  const next = engine.step(state, 1, createRng(1));
  assert.equal(next, state);
});

test("summary reports the score, length and finish reason", () => {
  const y = Math.floor(CONFIG.size / 2);
  const state = running({ food: { x: 6, y } });
  const next = advance(state, CONFIG.intervals.medium + 0.01, createRng(1));
  const summary = engine.summary(next);
  assert.equal(summary.gameId, "snake");
  assert.equal(summary.score, 1);
  assert.equal(summary.length, 4);
  assert.equal(summary.foodsEaten, 1);
});

test("a whole run is reproducible from a seeded rng", () => {
  function run(seed) {
    const rng = createRng(seed);
    let state = engine.start(engine.createState({ difficulty: "medium", seed }), rng);
    for (let i = 0; i < 400; i += 1) state = engine.step(state, 1 / 20, rng);
    return state;
  }
  const a = run(42);
  const b = run(42);
  assert.deepEqual(a.snake, b.snake);
  assert.equal(a.phase, b.phase);
  assert.equal(a.foodsEaten, b.foodsEaten);
});

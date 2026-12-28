const test = require("node:test");
const assert = require("node:assert/strict");

const engine = require("../scripts/games/2048/2048.js");
const { createRng } = require("../game/rng.js");

/** A hand-built board so a rule case reads like the grid a player sees. */
function withBoard(rows, extra = {}) {
  const state = engine.createState({ seed: 1 });
  assert.equal(rows.length, state.size, "a hand-built board is square and matches CONFIG.size");
  return { ...state, board: rows.flat(), phase: "playing", ...extra };
}

test("the manifest declares a solo, browser-hosted game (the fallback tier)", () => {
  assert.equal(engine.manifest.id, "2048");
  assert.equal(engine.manifest.host, "browser");
  assert.equal(engine.manifest.runtime, "browser-1");
  assert.equal(engine.manifest.mode, "solo");
  assert.deepEqual(engine.manifest.players, { min: 1, max: 1 });
  assert.equal(engine.RUNTIME_API, "browser-1");
});

test("a fresh state is ready, empty, and starts with two tiles", () => {
  const state = engine.createState({ seed: 1 });
  assert.equal(state.phase, "ready");
  assert.equal(state.size, 4);
  assert.equal(state.board.length, 16);
  const tiles = state.board.filter((value) => value !== 0);
  assert.equal(tiles.length, 2);
  assert.ok(tiles.every((value) => value === 2 || value === 4));
  assert.equal(engine.score(state), 0);
  assert.equal(engine.isFinished(state), false);
  const started = engine.start(state);
  assert.equal(started.phase, "playing");
});

test("two equal tiles merge once and the score grows by the merged value", () => {
  const state = withBoard([
    [2, 2, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const result = engine.move(state, "left", createRng(1));
  assert.deepEqual(result.board.slice(0, 4), [4, 0, 0, 0]);
  assert.equal(result.score, 4);
  assert.equal(result.moved, true);
  assert.equal(state.board[1], 2, "the input is untouched");
});

test("a row of four equal tiles merges into two, not one", () => {
  const state = withBoard([
    [2, 2, 2, 2],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const moved = engine.move(state, "left", createRng(1));
  assert.deepEqual(moved.board.slice(0, 4), [4, 4, 0, 0]);
  assert.equal(moved.score, 8);
});

test("merges happen before a tile can merge again in the same move", () => {
  const state = withBoard([
    [2, 2, 4, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const moved = engine.move(state, "left", createRng(1));
  assert.deepEqual(moved.board.slice(0, 4), [4, 4, 0, 0], "the new 4 does not fuse with the 4");
});

test("a move that changes nothing reports no movement and does not spawn", () => {
  const state = withBoard([
    [2, 4, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const same = engine.move(state, "left", createRng(1));
  assert.equal(same.moved, false);
  assert.equal(same.board.filter((value) => value !== 0).length, 2, "no tile was added");
  assert.equal(same.board[0], 2);
});

test("every direction moves tiles the same way", () => {
  const horizontal = [
    [2, 2, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];
  const vertical = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 2, 0],
    [0, 0, 2, 0],
  ];
  const left = engine.move(withBoard(horizontal), "left", () => 0.5);
  assert.equal(left.board[0], 4);

  const right = engine.move(withBoard(horizontal), "right", () => 0.5);
  assert.equal(right.board[3], 4);
  assert.equal(right.score, 4);

  const up = engine.move(withBoard(vertical), "up", () => 0.5);
  assert.equal(up.board[2], 4);

  const down = engine.move(withBoard(vertical), "down", () => 0.5);
  assert.equal(down.board[14], 4);
});

test("a real move spawns exactly one new tile, deterministically for a seed", () => {
  const state = withBoard([
    [0, 0, 0, 2],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const a = engine.move(state, "left", createRng(7));
  const b = engine.move(state, "left", createRng(7));
  assert.deepEqual(a.board, b.board, "same seed, same spawn");
  assert.equal(a.board[0], 2, "the original tile slid to the leading edge");
  assert.equal(a.board.filter((value) => value !== 0).length, 2, "the original 2 plus one new tile");

  const other = engine.move(state, "left", createRng(99));
  assert.equal(other.board.filter((value) => value !== 0).length, 2);
});

test("reaching 2048 finishes the run as a win and freezes the board", () => {
  const state = withBoard([
    [1024, 1024, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const won = engine.move(state, "left", createRng(1));
  assert.equal(won.board[0], 2048);
  assert.equal(won.phase, "over");
  assert.equal(won.won, true);
  assert.equal(engine.isFinished(won), true);
  assert.equal(engine.score(won), 2048);

  const after = engine.move(won, "down", createRng(1));
  assert.equal(after.board[0], 2048, "a finished run does not move");
  assert.equal(after.phase, "over");
});

test("a full board with no equal neighbours is game over", () => {
  const full = [
    [2, 4, 8, 16],
    [32, 64, 128, 256],
    [2, 4, 8, 16],
    [32, 64, 128, 256],
  ];
  const state = withBoard(full);
  assert.equal(engine.hasMove(state), false, "no direction changes anything");
  for (const direction of ["left", "right", "up", "down"]) {
    const result = engine.move(state, direction, createRng(1));
    assert.equal(result.moved, false, `${direction} does nothing`);
  }
  assert.equal(engine.isFinished({ ...state, phase: "over" }), true);
});

test("a full board with a merge still has a move", () => {
  const full = [
    [2, 2, 8, 16],
    [32, 64, 128, 256],
    [2, 4, 8, 16],
    [32, 64, 128, 256],
  ];
  const state = withBoard(full);
  assert.equal(engine.hasMove(state), true);
});

test("summary reports the run's score and best tile", () => {
  const state = withBoard([
    [1024, 1024, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ]);
  const won = engine.move(state, "left", createRng(1));
  const summary = engine.summary(won);
  assert.equal(summary.gameId, "2048");
  assert.equal(summary.score, 2048);
  assert.equal(summary.best, 2048);
  assert.equal(summary.won, true);
});

test("the same seed produces the same opening", () => {
  const a = engine.createState({ seed: 123 });
  const b = engine.createState({ seed: 123 });
  assert.deepEqual(a.board, b.board);
});

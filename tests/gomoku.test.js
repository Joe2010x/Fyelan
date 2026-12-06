const test = require("node:test");
const assert = require("node:assert/strict");

const engine = require("../scripts/games/gomoku/gomoku.js");
const { createRng } = require("../game/rng.js");

const { HUMAN, AI, EMPTY } = engine;

/** A fresh state with specific stones placed, for the rule cases. */
function withBoard(cells, extra = {}) {
  const size = extra.size || 15;
  const win = extra.win || 5;
  const state = engine.createState({ size, win, difficulty: extra.difficulty || "hard" });
  const board = new Array(size * size).fill(EMPTY);
  for (const [r, c, color] of cells) board[r * size + c] = color;
  return { ...state, board, phase: "playing", ...extra, board };
}

const at = (r, c, size = 15) => r * size + c;

test("a fresh state is ready, empty, and the human moves first", () => {
  const state = engine.createState({ difficulty: "medium" });
  assert.equal(state.phase, "ready");
  assert.equal(state.turn, HUMAN);
  assert.equal(state.size, 15);
  assert.equal(state.win, 5);
  assert.equal(state.board.length, 225);
  assert.ok(state.board.every((cell) => cell === EMPTY));
  assert.equal(engine.start(state).phase, "playing");
});

test("place rejects the wrong turn, an occupied cell, and out-of-range indices", () => {
  const state = { ...engine.start(engine.createState({})), board: new Array(225).fill(EMPTY) };
  state.board[at(7, 7)] = AI; // occupied by the AI

  assert.equal(engine.place(state, at(7, 7)).board[at(7, 7)], AI, "occupied cell is untouched");
  assert.equal(engine.place(state, -1), state, "negative index is a no-op");
  assert.equal(engine.place(state, 999), state, "out-of-range index is a no-op");
  assert.equal(engine.place(state, 1.5), state, "non-integer index is a no-op");

  const afterHuman = engine.place(state, at(0, 0));
  assert.equal(afterHuman.board[at(0, 0)], HUMAN);
  assert.equal(afterHuman.turn, AI);
  assert.equal(engine.place(afterHuman, at(0, 1)), afterHuman, "not the human's turn any more");
});

test("place does not mutate its input", () => {
  const state = engine.start(engine.createState({}));
  const before = JSON.stringify(state.board);
  engine.place(state, at(7, 7));
  assert.equal(JSON.stringify(state.board), before);
});

test("a five in every direction is detected", () => {
  const dirs = {
    horizontal: [[7, 3], [7, 4], [7, 5], [7, 6], [7, 7]],
    vertical: [[3, 7], [4, 7], [5, 7], [6, 7], [7, 7]],
    diagonalDown: [[3, 3], [4, 4], [5, 5], [6, 6], [7, 7]],
    diagonalUp: [[7, 3], [6, 4], [5, 5], [4, 6], [3, 7]],
  };
  for (const [name, cells] of Object.entries(dirs)) {
    const board = new Array(225).fill(EMPTY);
    for (const [r, c] of cells) board[at(r, c)] = HUMAN;
    const found = engine.findWinner(board, 15, 5);
    assert.ok(found, `${name}: expected a win`);
    assert.equal(found.winner, HUMAN, name);
    assert.ok(found.line.length >= 5, name);
  }
});

test("four in a row is not a win, and an overline of six is", () => {
  const four = new Array(225).fill(EMPTY);
  for (let c = 3; c < 7; c += 1) four[at(7, c)] = AI;
  assert.equal(engine.findWinner(four, 15, 5), null);

  const six = new Array(225).fill(EMPTY);
  for (let c = 3; c < 9; c += 1) six[at(7, c)] = AI;
  assert.equal(engine.findWinner(six, 15, 5).winner, AI);
});

test("a run never wraps around a board edge", () => {
  const board = new Array(225).fill(EMPTY);
  // Four at the end of row 0 (cols 11-14) plus one at the start of row 1 (col 0).
  for (let c = 11; c < 15; c += 1) board[at(0, c)] = HUMAN;
  board[at(1, 0)] = HUMAN;
  assert.equal(engine.findWinner(board, 15, 5), null, "the run must not bend across the edge");
});

test("place reports a win and records the winning line", () => {
  const state = withBoard([
    [7, 3, HUMAN], [7, 4, HUMAN], [7, 5, HUMAN], [7, 6, HUMAN],
  ], { phase: "playing", turn: HUMAN });
  const next = engine.place(state, at(7, 7));
  assert.equal(next.phase, "over");
  assert.equal(next.winner, HUMAN);
  assert.equal(next.finishedReason, "five");
  assert.equal(engine.isFinished(next), true);
  assert.ok(engine.winnerLine(next).length >= 5);
});

test("a full board with no five is a draw", () => {
  const state = withBoard([
    [0, 0, HUMAN], [0, 1, AI], [0, 2, HUMAN],
    [1, 0, HUMAN], [1, 1, AI], [1, 2, AI],
    [2, 0, AI], [2, 2, HUMAN],
  ], { size: 3, win: 3, phase: "playing", turn: HUMAN, moves: 8 });
  const next = engine.place(state, at(2, 1, 3));
  assert.equal(next.phase, "over");
  assert.equal(next.winner, EMPTY);
  assert.equal(next.finishedReason, "draw");
});

test("the AI always takes an immediate win", () => {
  // Four AI stones in a row with both ends open; either end completes.
  for (const difficulty of ["easy", "medium", "hard"]) {
    const state = withBoard([
      [5, 5, AI], [5, 6, AI], [5, 7, AI], [5, 8, AI],
      [7, 7, HUMAN],
    ], { difficulty, phase: "playing", turn: AI, moves: 5 });
    const move = engine.chooseMove(state, difficulty, createRng(1));
    assert.ok(move === at(5, 4) || move === at(5, 9), `${difficulty} should win at an open end, got ${move}`);
    assert.equal(state.board[move], EMPTY, `${difficulty}: never plays an occupied cell`);
  }
});

test("medium and hard block an immediate human five", () => {
  const humanFour = [
    [7, 5, HUMAN], [7, 6, HUMAN], [7, 7, HUMAN], [7, 8, HUMAN],
    [3, 3, AI],
  ];
  for (const difficulty of ["medium", "hard"]) {
    const state = withBoard(humanFour, { difficulty, phase: "playing", turn: AI, moves: 5 });
    const move = engine.chooseMove(state, difficulty, createRng(3));
    assert.ok(move === at(7, 4) || move === at(7, 9), `${difficulty} should block, got ${move}`);
  }
});

test("the AI only ever plays an empty, in-range cell", () => {
  const state = withBoard([
    [7, 7, HUMAN], [7, 8, AI], [8, 7, AI], [6, 7, HUMAN], [7, 6, AI], [8, 8, HUMAN],
  ], { phase: "playing", turn: AI, moves: 6 });
  for (let seed = 1; seed <= 20; seed += 1) {
    const move = engine.chooseMove(state, "hard", createRng(seed));
    assert.ok(Number.isInteger(move) && move >= 0 && move < 225, `seed ${seed}: valid index`);
    assert.equal(state.board[move], EMPTY, `seed ${seed}: empty cell`);
  }
});

test("easy is deterministic for a given seed but varies across seeds", () => {
  const state = withBoard([
    [7, 7, HUMAN], [7, 8, AI], [6, 7, HUMAN], [8, 8, AI],
  ], { difficulty: "easy", phase: "playing", turn: AI, moves: 4 });

  const a = engine.chooseMove(state, "easy", createRng(42));
  const b = engine.chooseMove(state, "easy", createRng(42));
  assert.equal(a, b, "same seed gives the same move");

  const seen = new Set();
  for (let seed = 1; seed <= 30; seed += 1) seen.add(engine.chooseMove(state, "easy", createRng(seed)));
  assert.ok(seen.size > 1, "different seeds explore different moves");
});

test("aiTurn is a no-op unless it is the AI's turn", () => {
  const state = withBoard([[7, 7, HUMAN]], { phase: "playing", turn: HUMAN, moves: 1 });
  assert.equal(engine.aiTurn(state, createRng(1)), state);

  const aiState = { ...state, turn: AI };
  const after = engine.aiTurn(aiState, createRng(1));
  assert.equal(after.board.filter((c) => c === AI).length, 1);
  assert.equal(after.turn, HUMAN);
  assert.equal(after.moves, 2);
});

test("bestMove suggests a legal empty cell for the human, without mutating the board", () => {
  const state = withBoard([[7, 7, HUMAN], [7, 8, AI], [8, 8, AI]], {
    phase: "playing",
    turn: HUMAN,
    moves: 3,
  });
  const before = JSON.stringify(state.board);
  const move = engine.bestMove(state, createRng(7));
  assert.ok(Number.isInteger(move) && move >= 0 && move < 225);
  assert.equal(state.board[move], EMPTY);
  assert.equal(JSON.stringify(state.board), before, "hint must not change the board");
  assert.equal(engine.bestMove({ ...state, turn: AI }, createRng(7)), -1, "no hint when it is not the human's turn");
});

test("summary reports the result cleanly", () => {
  const finished = withBoard([
    [7, 3, HUMAN], [7, 4, HUMAN], [7, 5, HUMAN], [7, 6, HUMAN],
  ], { phase: "playing", turn: HUMAN, moves: 4 });
  const next = engine.place(finished, at(7, 7));
  const summary = engine.summary(next);
  assert.equal(summary.gameId, "gomoku");
  assert.equal(summary.winner, HUMAN);
  assert.equal(summary.humanWon, true);
  assert.equal(summary.draw, false);
  assert.equal(summary.moves, 5);
  assert.ok(Array.isArray(summary.winLine));
});

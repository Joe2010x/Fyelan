const test = require("node:test");
const assert = require("node:assert/strict");

const engine = require("../games/connect4/engine.js");
const manifest = require("../games/connect4/manifest.json");
const registry = require("../game/registry.js");
const room = require("../game/room.js");
const { createRng } = require("../game/rng.js");

const NOW = 1_700_000_000_000;
const ROWS = engine.ROWS;
const COLS = engine.COLS;
const idx = (r, c) => r * COLS + c;

function fresh(playerIds = ["p1", "p2"], now = NOW) {
  return engine.createState({ manifest, playerIds, now });
}

/** Drop a stone straight into a column, resolving the landing row. */
function drop(state, playerId, column, now) {
  return engine.applyMove(state, { playerId, move: column, now });
}

let tick = 0;

test("the manifest is a two-to-four player room game with a complete engine", () => {
  const game = registry.loadGame("connect4");

  assert.equal(game.id, "connect4");
  assert.equal(game.manifest.runtime, registry.RUNTIME_API);
  assert.equal(game.manifest.players.min, 2);
  assert.equal(game.manifest.players.max, 4);
  for (const name of registry.REQUIRED_ENGINE_EXPORTS) {
    assert.equal(typeof game.engine[name], "function", `engine.${name} is missing`);
  }
  assert.ok(registry.listGameIds().includes("connect4"));
});

test("a fresh match seats the first two players as red and yellow, and red moves first", () => {
  const state = fresh();
  assert.equal(state.phase, "playing");
  assert.equal(state.rows, 6);
  assert.equal(state.cols, 7);
  assert.equal(state.seats.p1, engine.RED);
  assert.equal(state.seats.p2, engine.YELLOW);
  assert.equal(state.turn, engine.RED);
  assert.equal(state.board.length, 42);
  assert.ok(state.board.every((cell) => cell === engine.EMPTY));
  assert.equal(state.deadlineAt, NOW + manifest.limits.matchSeconds * 1000);
});

test("a move drops to the lowest empty cell of the column and alternates turns", () => {
  let state = fresh();

  let res = drop(state, "p1", 3, NOW + 1);
  assert.equal(res.error, undefined);
  state = res.state;
  assert.equal(state.board[idx(ROWS - 1, 3)], engine.RED);
  assert.equal(state.turn, engine.YELLOW);

  res = drop(state, "p2", 3, NOW + 2);
  state = res.state;
  assert.equal(state.board[idx(ROWS - 2, 3)], engine.YELLOW);
  assert.equal(state.turn, engine.RED);
});

test("illegal columns, turns and players are refused with named errors", () => {
  const state = fresh();

  assert.equal(drop(state, "p2", 3, NOW + 1).error.code, "not_your_turn");
  assert.equal(drop(state, "p1", -1, NOW + 1).error.code, "bad_move");
  assert.equal(drop(state, "p1", COLS, NOW + 1).error.code, "bad_move");
  assert.equal(drop(state, "p1", "3", NOW + 1).error.code, "bad_move");
  assert.equal(drop(state, "p1", 3.5, NOW + 1).error.code, "bad_move");
  assert.equal(drop(state, "nobody", 3, NOW + 1).error.code, "unknown_player");
});

test("a full column is refused", () => {
  let state = fresh();
  // Fill column 0 with alternating turns.
  for (let i = 0; i < ROWS; i += 1) {
    const who = i % 2 === 0 ? "p1" : "p2";
    state = drop(state, who, 0, NOW + i + 1).state;
  }
  const res = drop(state, "p1", 0, NOW + 99);
  assert.equal(res.error.code, "column_full");
});

test("connecting four in a row wins, and the summary names the winner", () => {
  let state = fresh();
  const now = () => NOW + ++tick;

  // Red: columns 0,1,2,3 → a horizontal four on the bottom row.
  state = drop(state, "p1", 0, now()).state;
  state = drop(state, "p2", 0, now()).state;
  state = drop(state, "p1", 1, now()).state;
  state = drop(state, "p2", 1, now()).state;
  state = drop(state, "p1", 2, now()).state;
  state = drop(state, "p2", 2, now()).state;
  const win = drop(state, "p1", 3, now());
  state = win.state;
  assert.equal(engine.isFinished(state), true);
  assert.equal(engine.view(state, "p1").phase, "finished");
  const finished = win.events.find((event) => event.type === "match_finished");
  assert.equal(finished.winner, "p1", "red wins from the bottom row");
  assert.equal(engine.summary(state).winner, "p1");
  assert.ok(state.winLine && state.winLine.length >= 4, "the winning line is recorded");
  assert.ok(engine.view(state, "p1").winLine.length >= 4);
});

test("a vertical four wins", () => {
  let state = fresh();
  const now = () => NOW + ++tick;
  state = drop(state, "p1", 2, now()).state;
  state = drop(state, "p2", 0, now()).state;
  state = drop(state, "p1", 2, now()).state;
  state = drop(state, "p2", 1, now()).state;
  state = drop(state, "p1", 2, now()).state;
  state = drop(state, "p2", 0, now()).state;
  state = drop(state, "p1", 2, now()).state;
  assert.equal(engine.summary(state).winner, "p1");
  assert.equal(state.winLine.length, 4);
});

test("a diagonal four wins", () => {
  let state = fresh();
  const now = () => NOW + ++tick;
  // Red builds (5,0),(4,1),(3,2),(2,3); yellow's discs in columns 1, 2, 3, 4 and 6 are the
  // supports (and never make a line of their own).
  const redColumns = [0, 1, 1, 2, 2, 2, 3, 3, 3];
  const yellowColumns = [6, 4, 2, 6, 6, 4, 3, 1, 1];
  for (let i = 0; i < 8; i += 1) {
    state = drop(state, "p1", redColumns[i], now()).state;
    state = drop(state, "p2", yellowColumns[i], now()).state;
    assert.equal(engine.isFinished(state), false, `red ${i} did not win yet`);
  }
  // Red's 9th stone: the last of the diagonal.
  state = drop(state, "p1", redColumns[8], now()).state;
  assert.equal(engine.isFinished(state), true);
  assert.equal(engine.summary(state).winner, "p1");
  assert.equal(state.finishReason, "line");
  const diag = state.winLine.slice().sort((a, b) => a - b);
  assert.deepEqual(diag, [17, 23, 29, 35], "the winning line is the (2,3),(3,2),(4,1),(5,0) diagonal");
});

test("view() shows each viewer their own colour and the whole board", () => {
  const state = fresh();
  const viewP1 = engine.view(state, "p1");
  const viewP2 = engine.view(state, "p2");
  assert.equal(viewP1.yourColor, engine.RED);
  assert.equal(viewP2.yourColor, engine.YELLOW);
  assert.equal(engine.view(state, "nobody").yourColor, 0, "a spectator has no colour");
  assert.equal(viewP1.board.length, 42);
  assert.equal(viewP1.rows, 6);
  assert.equal(viewP1.cols, 7);
});

test("enlisting a late arrival is a no-op (seats are fixed at match start)", () => {
  const state = fresh();
  const result = engine.enlist(state, "late");
  assert.equal(result.state, state);
  assert.equal(result.state.seats.late, undefined);
});

test("retiring one of two players ends the match as abandoned", () => {
  const state = fresh();
  const result = engine.retire(state, "p1", NOW + 1000);
  assert.equal(result.state.phase, "finished");
  assert.equal(result.state.finishReason, "abandoned");
  assert.equal(engine.summary(result.state).winner, null);
  assert.equal(result.events.at(-1).type, "match_finished");
});

test("the deadline is enforced by tick, not by wall-clock reads inside the rules", () => {
  const state = fresh();
  const early = engine.tick(state, NOW + 1000);
  assert.equal(early.state, state);
  const late = engine.tick(state, state.deadlineAt);
  assert.equal(late.state.phase, "finished");
  assert.equal(late.state.finishReason, "deadline");
  assert.equal(late.events[0].type, "match_finished");

  const afterDeadline = drop(late.state, "p1", 3, state.deadlineAt);
  assert.equal(afterDeadline.error.code, "match_finished");
});

test("three players seat as red, yellow and blue in order, and play rotates between all three", () => {
  const state = fresh(["a", "b", "c"]);
  assert.equal(state.seats.a, engine.RED);
  assert.equal(state.seats.b, engine.YELLOW);
  assert.equal(state.seats.c, engine.BLUE);
  assert.equal(state.order.length, 3);

  let next = drop(state, "a", 0, NOW + 1).state;
  assert.equal(next.turn, engine.YELLOW);
  next = drop(next, "b", 1, NOW + 2).state;
  assert.equal(next.turn, engine.BLUE);
  next = drop(next, "c", 2, NOW + 3).state;
  assert.equal(next.turn, engine.RED);
});

test("isDraw spots a full board with no line and rejects a board with an empty cell", () => {
  // A full 6×7 board of reds and yellows with no run of four in any direction.
  const full = "244242242444242422242224442444424444442444".split("").map(Number);
  assert.equal(engine.isDraw({ rows: 6, cols: 7, win: 4, board: full }), true);
  const almost = full.slice();
  almost[0] = 0;
  assert.equal(engine.isDraw({ rows: 6, cols: 7, win: 4, board: almost }), false);
  const lined = new Array(42).fill(1);
  assert.equal(engine.isDraw({ rows: 6, cols: 7, win: 4, board: lined }), false, "a four is a win, not a draw");
});

test("the room wrapper can drive a connect4 match end to end", () => {
  const game = registry.loadGame("connect4");
  let r = room.createRoom({ game, code: "C4ABC", now: NOW });
  const a = room.join(r, { game, name: "ann", connectionId: "c1", now: NOW, rng: createRng(11) });
  r = a.room;
  const b = room.join(r, { game, name: "bob", connectionId: "c2", now: NOW, rng: createRng(12) });
  r = b.room;

  r = room.tick(r, game, NOW + 5, createRng(13)).room;
  assert.equal(r.match.state.gameId, "connect4");

  let now = NOW + 10;
  const plays = [
    [a.player.id, 0],
    [b.player.id, 0],
    [a.player.id, 1],
    [b.player.id, 1],
    [a.player.id, 2],
    [b.player.id, 2],
    [a.player.id, 3],
  ];
  for (const [playerId, column] of plays) {
    const res = room.submitMove(r, { game, playerId, move: column, now: (now += 1) });
    assert.equal(res.error, undefined, `unexpected error: ${JSON.stringify(res.error)}`);
    r = res.room;
  }
  assert.equal(r.match.state.phase, "finished");
  const snap = room.snapshot(r, { game, viewerId: a.player.id });
  assert.equal(snap.match.winnerColor, engine.RED, "red (the first seat) won");
  assert.equal(snap.match.yourColor, engine.RED);
  assert.equal(r.history.length, 1, "the finished match is kept in room history");
  assert.equal(r.players.find((p) => p.id === a.player.id).wins, 1, "the winner's room record is bumped");
});

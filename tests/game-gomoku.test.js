const test = require("node:test");
const assert = require("node:assert/strict");

const engine = require("../games/gomoku/engine.js");
const manifest = require("../games/gomoku/manifest.json");
const registry = require("../game/registry.js");
const room = require("../game/room.js");
const { createRng } = require("../game/rng.js");

const NOW = 1_700_000_000_000;
const idx = (r, c, size = 15) => r * size + c;

function fresh(playerIds = ["p1", "p2"], now = NOW) {
  return engine.createState({ manifest, playerIds, now });
}

test("a fresh match seats black and white and black moves first", () => {
  const state = fresh();
  assert.equal(state.turn, engine.BLACK);
  assert.equal(state.seats.p1, engine.BLACK);
  assert.equal(state.seats.p2, engine.WHITE);
  assert.equal(state.board.length, 225);
  assert.equal(state.phase, "playing");
  assert.equal(state.deadlineAt, NOW + manifest.limits.matchSeconds * 1000);
});

test("moves alternate and illegal input is refused", () => {
  let state = fresh();

  // White may not move first.
  let res = engine.applyMove(state, { playerId: "p2", move: idx(7, 7), now: NOW + 1 });
  assert.equal(res.error.code, "not_your_turn");

  res = engine.applyMove(state, { playerId: "p1", move: idx(7, 7), now: NOW + 1 });
  state = res.state;
  assert.equal(state.turn, engine.WHITE);
  assert.equal(state.board[idx(7, 7)], engine.BLACK);

  // Occupied cell, out of range, and a non-player.
  res = engine.applyMove(state, { playerId: "p2", move: idx(7, 7), now: NOW + 2 });
  assert.equal(res.error.code, "cell_taken");
  res = engine.applyMove(state, { playerId: "p2", move: 999, now: NOW + 2 });
  assert.equal(res.error.code, "bad_move");
  res = engine.applyMove(state, { playerId: "nobody", move: idx(0, 0), now: NOW + 2 });
  assert.equal(res.error.code, "unknown_player");

  // A valid white move, given as `{ r, c }`.
  res = engine.applyMove(state, { playerId: "p2", move: { r: 7, c: 8 }, now: NOW + 3 });
  state = res.state;
  assert.equal(state.board[idx(7, 8)], engine.WHITE);
  assert.equal(state.turn, engine.BLACK);
});

test("five in a row wins and the summary names the winner", () => {
  let state = fresh();
  const black = [idx(7, 3), idx(7, 4), idx(7, 5), idx(7, 6)];
  const white = [idx(0, 0), idx(0, 1), idx(0, 2), idx(0, 3)];
  let now = NOW;

  for (let i = 0; i < 4; i += 1) {
    state = engine.applyMove(state, { playerId: "p1", move: black[i], now: (now += 1) }).state;
    state = engine.applyMove(state, { playerId: "p2", move: white[i], now: (now += 1) }).state;
  }

  const win = engine.applyMove(state, { playerId: "p1", move: idx(7, 7), now: (now += 1) });
  state = win.state;
  assert.equal(engine.isFinished(state), true);
  const finished = win.events.find((event) => event.type === "match_finished");
  assert.equal(finished.winner, "p1");

  const summary = engine.summary(state);
  assert.equal(summary.winner, "p1");
  assert.ok(state.winLine && state.winLine.length >= 5, "the winning line is recorded on the state");
  assert.ok(engine.view(state, "p1").winLine.length >= 5, "and it is visible on the board");
  // The room reads summary.players[].attempts, so it must always be an array.
  assert.ok(summary.players.every((player) => Array.isArray(player.attempts)));
});

test("each viewer sees their own colour and the whole board", () => {
  const state = fresh();
  assert.equal(engine.view(state, "p1").yourColor, engine.BLACK);
  assert.equal(engine.view(state, "p2").yourColor, engine.WHITE);
  assert.equal(engine.view(state, "p1").board.length, 225);
});

test("the deadline finishes the match with no winner", () => {
  let state = fresh();
  state = engine.applyMove(state, { playerId: "p1", move: idx(7, 7), now: NOW + 1 }).state;

  const result = engine.tick(state, NOW + manifest.limits.matchSeconds * 1000 + 1);
  assert.equal(engine.isFinished(result.state), true);
  assert.equal(result.events[0].reason, "deadline");
  assert.equal(engine.summary(result.state).winner, null);
});

test("retiring a player ends the match as abandoned", () => {
  const state = fresh();
  const result = engine.retire(state, "p2", NOW + 5);
  assert.equal(engine.isFinished(result.state), true);
  assert.equal(engine.summary(result.state).finishReason, "abandoned");
});

test("a gomoku match runs through the room and records the winner", () => {
  const game = registry.loadGame("gomoku");
  let r = room.createRoom({ game, code: "GM123", now: NOW });

  const a = room.join(r, { game, name: "ann", connectionId: "c1", now: NOW, rng: createRng(11) });
  r = a.room;
  const b = room.join(r, { game, name: "bob", connectionId: "c2", now: NOW, rng: createRng(12) });
  r = b.room;

  // The scheduler starts a match once both players are online.
  r = room.tick(r, game, NOW + 5, createRng(13)).room;
  assert.ok(r.match, "a match starts with two players");

  const black = a.player.id;
  const white = b.player.id;
  assert.equal(room.snapshot(r, { game, viewerId: black }).match.yourColor, engine.BLACK);
  assert.equal(room.snapshot(r, { game, viewerId: white }).match.yourColor, engine.WHITE);

  let now = NOW + 20;
  r = room.submitMove(r, { game, playerId: black, move: idx(7, 3), now: (now += 1) }).room;

  // Black may not move twice in a row.
  const err = room.submitMove(r, { game, playerId: black, move: idx(7, 4), now: (now += 1) });
  assert.equal(err.error.code, "not_your_turn");

  const wins = [idx(7, 4), idx(7, 5), idx(7, 6), idx(7, 7)];
  const replies = [idx(0, 0), idx(0, 1), idx(0, 2), idx(0, 3)];
  for (let i = 0; i < wins.length; i += 1) {
    r = room.submitMove(r, { game, playerId: white, move: replies[i], now: (now += 1) }).room;
    r = room.submitMove(r, { game, playerId: black, move: wins[i], now: (now += 1) }).room;
  }

  assert.equal(engine.isFinished(r.match.state), true);
  assert.equal(r.history.length, 1, "the finished match is kept in room history");
  assert.equal(r.players.find((p) => p.id === black).wins, 1, "the winner's room record is bumped");
});

test("four players take the four colours and the turn cycles in seat order", () => {
  const state = fresh(["p1", "p2", "p3", "p4"]);
  assert.equal(state.order.length, 4, "four seats");
  assert.deepEqual(
    ["p1", "p2", "p3", "p4"].map((id) => state.seats[id]),
    [engine.BLACK, engine.WHITE, engine.RED, engine.BLUE],
  );

  let current = state;
  let now = NOW;
  const moves = [idx(0, 0), idx(0, 1), idx(0, 2), idx(0, 3), idx(1, 0)];
  const players = ["p1", "p2", "p3", "p4", "p1"];
  for (let i = 0; i < moves.length; i += 1) {
    const res = engine.applyMove(current, { playerId: players[i], move: moves[i], now: (now += 1) });
    current = res.state;
    assert.equal(current.board[moves[i]], state.seats[players[i]], `${players[i]} stone colour`);
  }
  assert.equal(current.turn, engine.WHITE, "the turn is back on white");
  assert.equal(engine.view(current, "p3").yourColor, engine.RED);
  assert.equal(engine.view(current, "nobody").yourColor, 0, "a spectator has no colour");
});

test("a fifth player is not seated, and colours stop at blue", () => {
  const state = fresh(["p1", "p2", "p3", "p4", "p5"]);
  assert.equal(state.order.length, engine.COLORS.length);
  assert.equal(state.seats.p5, undefined);
  const res = engine.applyMove(state, { playerId: "p5", move: idx(7, 7), now: NOW + 1 });
  assert.equal(res.error.code, "unknown_player");
});

test("a cell outside the board shape can never be played", () => {
  const state = engine.createState({
    manifest: { ...manifest, config: { shape: "diamond-19", win: 5 } },
    playerIds: ["p1", "p2"],
    now: NOW,
  });
  assert.equal(state.board[0], engine.BLOCKED, "a corner of the diamond's square is a hole");
  const res = engine.applyMove(state, { playerId: "p1", move: 0, now: NOW + 1 });
  assert.equal(res.error.code, "bad_move");
  assert.match(res.error.message, /outside the board shape/);
});

test("the match reads its shape and win length from the manifest config", () => {
  const configurable = { ...manifest, config: { shape: "diamond-19", win: 4 } };
  const state = engine.createState({ manifest: configurable, playerIds: ["p1", "p2"], now: NOW });
  const shape = engine.shapeFor(configurable.config);

  assert.equal(state.shape, "diamond-19");
  assert.equal(state.rows, shape.rows);
  assert.equal(state.cols, shape.cols);
  assert.equal(state.board.length, shape.rows * shape.cols);
  assert.equal(state.playable, shape.cells);
  assert.equal(state.win, 4);
  assert.equal(
    state.board.filter((cell) => cell === engine.BLOCKED).length,
    shape.rows * shape.cols - shape.cells,
  );

  const seen = engine.view(state, "p1");
  assert.equal(seen.shape, "diamond-19");
  assert.equal(seen.rows, shape.rows);
  assert.equal(seen.cols, shape.cols);
  assert.equal(seen.win, 4);
  assert.equal(seen.playable, shape.cells);
});

test("four in a row wins when the room plays with win four", () => {
  const configurable = { ...manifest, config: { shape: "square-15", win: 4 } };
  let state = engine.createState({ manifest: configurable, playerIds: ["p1", "p2"], now: NOW });
  let now = NOW;

  for (const [playerId, move] of [
    ["p1", idx(7, 3)],
    ["p2", idx(0, 0)],
    ["p1", idx(7, 4)],
    ["p2", idx(0, 1)],
    ["p1", idx(7, 5)],
    ["p2", idx(0, 2)],
  ]) {
    state = engine.applyMove(state, { playerId, move, now: (now += 1) }).state;
  }

  const win = engine.applyMove(state, { playerId: "p1", move: idx(7, 6), now: (now += 1) });
  assert.equal(engine.isFinished(win.state), true);
  assert.equal(engine.summary(win.state).winner, "p1");
  assert.equal(win.state.finishReason, "line");
  assert.equal(win.state.winLine.length, 4, "the line is exactly the four stones");
});


test("the board is full when every playable cell is taken, holes excluded", () => {
  // A one-row board with a hole in it: three playable cells, four cells in total.
  let state = {
    ...fresh(),
    shape: "test-strip",
    rows: 1,
    cols: 4,
    board: [engine.EMPTY, engine.EMPTY, engine.BLOCKED, engine.EMPTY],
    playable: 3,
    win: 4,
  };
  let now = NOW;

  for (const [playerId, move] of [
    ["p1", 0],
    ["p2", 1],
    ["p1", 3],
  ]) {
    state = engine.applyMove(state, { playerId, move, now: (now += 1) }).state;
  }

  assert.equal(engine.isFinished(state), true, "the third stone fills the playable cells");
  assert.equal(state.finishReason, "draw");
  assert.equal(state.winnerColor, 0);
  assert.equal(engine.summary(state).winner, null);
  assert.equal(state.winLine, null, "a line never crosses a hole");
});

test("retiring one of four players keeps the match alive and skips the empty seat", () => {
  let state = fresh(["p1", "p2", "p3", "p4"]);
  state = engine.applyMove(state, { playerId: "p1", move: idx(7, 7), now: NOW + 1 }).state;
  assert.equal(state.turn, engine.WHITE);

  const retired = engine.retire(state, "p2", NOW + 2);
  assert.equal(engine.isFinished(retired.state), false, "three players can still finish a round");
  assert.equal(retired.state.seats.p2, undefined);
  assert.equal(retired.state.turn, engine.RED, "the turn passes over the empty seat");
  assert.deepEqual(
    retired.events.map((event) => event.type),
    ["seat_retired"],
  );

  // With only one seat left the match is abandoned, exactly as before.
  const abandoned = engine.retire(fresh(), "p2", NOW + 3);
  assert.equal(engine.isFinished(abandoned.state), true);
  assert.equal(abandoned.state.finishReason, "abandoned");
});

test("the engine offers shapes and win lengths, and normalises a settings patch", () => {
  const offered = engine.options();
  assert.ok(offered.shapes.length >= 20, "twenty or more shapes to choose from");
  assert.ok(offered.shapes.length <= 30, "but not a hundred either");
  assert.ok(
    offered.shapes.every((shape) => shape.rows <= 23 && shape.cols <= 23),
    "every board fits a 23x23 grid",
  );
  assert.deepEqual(offered.wins, engine.WIN_OPTIONS);
  assert.deepEqual(offered.defaults, { shape: engine.shapeFor({}).id, win: 5 });

  assert.deepEqual(engine.normaliseConfig({ shape: "square-15", win: 5 }, { win: 6 }), {
    config: { shape: "square-15", win: 6 },
  });
  assert.deepEqual(engine.normaliseConfig({ shape: "square-15", win: 5 }, { shape: "diamond-19" }), {
    config: { shape: "diamond-19", win: 5 },
  });
  assert.deepEqual(engine.normaliseConfig({ shape: "square-15", win: 5 }, {}), {
    config: { shape: "square-15", win: 5 },
  });

  assert.equal(
    engine.normaliseConfig({ shape: "square-15", win: 5 }, { shape: "nope" }).error.code,
    "bad_settings",
  );
  assert.equal(
    engine.normaliseConfig({ shape: "square-15", win: 5 }, { win: 9 }).error.code,
    "bad_settings",
  );
  assert.equal(
    engine.normaliseConfig({ shape: "square-15", win: 5 }, { colour: "red" }).error.code,
    "bad_settings",
  );
  assert.equal(
    engine.normaliseConfig({ shape: "square-15", win: 5 }, "bigger").error.code,
    "bad_settings",
  );
});


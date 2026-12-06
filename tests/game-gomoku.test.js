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

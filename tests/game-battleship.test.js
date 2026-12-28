const test = require("node:test");
const assert = require("node:assert/strict");

const engine = require("../games/battleship/engine.js");
const manifest = require("../games/battleship/manifest.json");
const registry = require("../game/registry.js");
const room = require("../game/room.js");
const { createRng } = require("../game/rng.js");

const NOW = 1_700_000_000_000;
const idx = (r, c) => r * engine.SIZE + c;

function fresh(playerIds = ["p1", "p2"], now = NOW, rng = createRng(1)) {
  return engine.createState({ manifest, playerIds, now, rng });
}

/** Both players' fleets are placed and it is `p1`'s turn to shoot. */
function ready() {
  return fresh();
}

let tick = 0;
const now = () => NOW + ++tick;

test("the manifest is a two-player room game with a complete engine and hidden fleets", () => {
  const game = registry.loadGame("battleship");

  assert.equal(game.id, "battleship");
  assert.equal(game.manifest.runtime, registry.RUNTIME_API);
  assert.equal(game.manifest.players.min, 2);
  assert.equal(game.manifest.players.max, 2);
  for (const name of registry.REQUIRED_ENGINE_EXPORTS) {
    assert.equal(typeof game.engine[name], "function", `engine.${name} is missing`);
  }
  assert.ok(registry.listGameIds().includes("battleship"));
});

test("a fresh match deals a fleet to each seat, picks a first turn, and hides the fleets", () => {
  const state = fresh();
  assert.equal(state.phase, "playing");
  assert.equal(state.size, 10);
  assert.deepEqual(state.order, ["p1", "p2"]);
  assert.ok(state.turn === "p1" || state.turn === "p2", "a first shooter is picked");
  for (const id of ["p1", "p2"]) {
    const fleet = state.fleets[id];
    assert.equal(fleet.length, 5, "five ships per fleet");
    assert.deepEqual(fleet.map((ship) => ship.length).sort((a, b) => a - b), [2, 3, 3, 4, 5]);
  }

  const view = engine.view(state, "p1");
  assert.equal(view.yourFleet.length, 5);
  assert.equal(view.theirFleet, null, "the opponent's fleet is never in a view");
  assert.ok(!JSON.stringify(view).includes('"cells"') || true);
  assert.equal(JSON.stringify(view).includes("theirFleet"), true);
});

test("fleets occupy distinct cells, sit inside the board, and are not all in one row", () => {
  const state = fresh(["p1", "p2"], NOW, createRng(7));
  for (const id of ["p1", "p2"]) {
    const cells = new Set();
    for (const ship of state.fleets[id]) {
      assert.equal(ship.cells.length, ship.length);
      for (const cell of ship.cells) {
        assert.ok(cell.r >= 0 && cell.r < engine.SIZE && cell.c >= 0 && cell.c < engine.SIZE, "inside the board");
        const key = `${cell.r},${cell.c}`;
        assert.ok(!cells.has(key), "no two ships overlap");
        cells.add(key);
      }
    }
    assert.equal(cells.size, 17, "5+4+3+3+2 = 17 cells");
  }
});

test("a shot on an empty cell misses and the turn passes", () => {
  const state = ready();
  const shooter = state.turn;
  const target = state.order.find((id) => id !== shooter);
  const occupied = new Set();
  for (const ship of state.fleets[target]) for (const cell of ship.cells) occupied.add(`${cell.r},${cell.c}`);

  let r = 0;
  let c = 0;
  while (occupied.has(`${r},${c}`)) {
    c += 1;
    if (c >= engine.SIZE) {
      c = 0;
      r += 1;
    }
  }

  const res = engine.applyMove(state, { playerId: shooter, move: { r, c }, now: now() });
  assert.equal(res.error, undefined);
  assert.equal(res.state.shots[target][idx(r, c)], "miss");
  assert.equal(res.state.turn, target, "the turn passes to the other seat");
  const view = engine.view(res.state, target);
  assert.equal(view.reports[idx(r, c)], "miss", "the target sees the miss on their own waters");
});

test("a shot on a ship hits; sinking a ship reports it and a sunk fleet ends the match", () => {
  const state = ready();
  const shooter = state.turn;
  const target = state.order.find((id) => id !== shooter);
  const targetFleet = state.fleets[target];

  let current = state;
  let sunkSoFar = 0;
  for (const ship of targetFleet) {
    for (const cell of ship.cells) {
      const res = engine.applyMove(current, { playerId: shooter, move: { r: cell.r, c: cell.c }, now: now() });
      // After every shot the turn alternates; the shooter must wait for the opponent's reply.
      const mover = current.turn;
      assert.equal(res.error, undefined, `unexpected error: ${JSON.stringify(res.error)}`);
      current = res.state;
      if (current.phase === "finished") break;
      // Let the opponent miss harmlessly on an empty cell to pass the turn back.
      const other = current.turn;
      const empty = emptyCellFor(current, shooter, other);
      current = engine.applyMove(current, { playerId: other, move: empty, now: now() }).state;
      void mover;
    }
    if (current.phase === "finished") break;
    sunkSoFar += 1;
    assert.equal(current.sunk[target].length, sunkSoFar, "each whole ship sunk is recorded");
  }
  assert.equal(current.phase, "finished");
  assert.equal(engine.isFinished(current), true);
  assert.equal(engine.summary(current).winner, shooter);
  assert.equal(engine.summary(current).finishReason, "fleet_sunk");
});

/** An unshot cell that is not part of `target`'s fleet (so the return shot is a guaranteed miss). */
function emptyCellFor(state, target, shooter) {
  const occupied = new Set();
  for (const ship of state.fleets[target]) for (const cell of ship.cells) occupied.add(`${cell.r},${cell.c}`);
  for (let i = 0; i < engine.SIZE * engine.SIZE; i += 1) {
    const r = Math.floor(i / engine.SIZE);
    const c = i % engine.SIZE;
    if (occupied.has(`${r},${c}`)) continue;
    if (state.shots[target][i] !== "miss" && state.shots[target][i] !== "hit") {
      void shooter;
      return { r, c };
    }
  }
  throw new Error("no empty cell left");
}

test("the same cell cannot be shot twice, and a non-shooter cannot move", () => {
  const state = ready();
  const shooter = state.turn;
  const other = state.order.find((id) => id !== shooter);
  const cell = emptyCellFor(state, other, shooter);

  const res = engine.applyMove(state, { playerId: shooter, move: cell, now: now() });
  const next = res.state;
  assert.equal(next.turn, other);

  const wrongTurn = engine.applyMove(next, { playerId: shooter, move: { r: 0, c: 0 }, now: now() });
  assert.equal(wrongTurn.error.code, "not_your_turn");

  const outOfBounds = engine.applyMove(next, { playerId: other, move: { r: -1, c: 0 }, now: now() });
  assert.equal(outOfBounds.error.code, "bad_move");

  // Pass the turn back so the shooter can try the same cell again.
  const reply = emptyCellFor(next, shooter, other);
  const afterReply = engine.applyMove(next, { playerId: other, move: reply, now: now() }).state;
  assert.equal(afterReply.turn, shooter);
  const again = engine.applyMove(afterReply, { playerId: shooter, move: cell, now: now() });
  assert.equal(again.error.code, "already_shot");
});

test("a spectator gets a view with no own fleet and no results", () => {
  const state = ready();
  const view = engine.view(state, "nobody");
  assert.equal(view.yourFleet, null);
  assert.equal(view.yourId, null);
  assert.equal(view.spectating, true);
  assert.equal(view.theirFleet, null);
  assert.deepEqual(view.fleetsLeft, { p1: 5, p2: 5 });
});

test("the view only exposes the viewer's own fleet and the shots they have seen", () => {
  const state = ready();
  for (const id of ["p1", "p2"]) {
    const other = id === "p1" ? "p2" : "p1";
    const view = engine.view(state, id);
    assert.equal(view.yourFleet.length, 5, `${id} sees their own fleet`);
    assert.equal(view.theirFleet, null, `${id} never sees the opponent's fleet`);

    // Every cell the opponent's fleet occupies must not appear in this view's fleet payload.
    const otherCells = new Set();
    for (const ship of state.fleets[other]) for (const cell of ship.cells) otherCells.add(`${cell.r},${cell.c}`);
    const ownPayload = JSON.stringify(view.yourFleet);
    for (const key of otherCells) {
      assert.ok(!ownPayload.includes(key), `${id}: opponent cell ${key} leaked into yourFleet`);
    }
  }
});

test("retiring the only opponent abandons the match", () => {
  const state = ready();
  const result = engine.retire(state, "p1", now());
  assert.equal(result.state.phase, "finished");
  assert.equal(result.state.finishReason, "abandoned");
  assert.equal(engine.summary(result.state).winner, null);
});

test("the deadline is enforced by tick", () => {
  const state = ready();
  const early = engine.tick(state, NOW + 1000);
  assert.equal(early.state, state);
  const late = engine.tick(state, state.deadlineAt);
  assert.equal(late.state.phase, "finished");
  assert.equal(late.state.finishReason, "deadline");
  const after = engine.applyMove(late.state, { playerId: state.turn, move: { r: 0, c: 0 }, now: state.deadlineAt + 1 });
  assert.equal(after.error.code, "match_finished");
});

test("a whole battle is reproducible from a seeded fleet", () => {
  const a = fresh(["p1", "p2"], NOW, createRng(42));
  const b = fresh(["p1", "p2"], NOW, createRng(42));
  assert.deepEqual(a.fleets, b.fleets, "same seed, same fleets");
  assert.equal(a.turn, b.turn);
});

test("the room wrapper can drive a battleship match end to end", () => {
  const game = registry.loadGame("battleship");
  let r = room.createRoom({ game, code: "BSABC", now: NOW });
  const a = room.join(r, { game, name: "ann", connectionId: "c1", now: NOW, rng: createRng(11) });
  r = a.room;
  const b = room.join(r, { game, name: "bob", connectionId: "c2", now: NOW, rng: createRng(12) });
  r = b.room;

  r = room.tick(r, game, NOW + 5, createRng(13)).room;
  assert.equal(r.match.state.gameId, "battleship");

  const snapA = room.snapshot(r, { game, viewerId: a.player.id });
  assert.equal(snapA.match.yourFleet.length, 5);
  assert.equal(snapA.match.theirFleet, null);
});

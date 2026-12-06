const test = require("node:test");
const assert = require("node:assert/strict");

const scoreboard = require("../scripts/scoreboard.js");

function memoryStorage(seed = {}) {
  const data = new Map(Object.entries(seed));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

test("a fresh scoreboard zeroes every player with an unknown win rate", () => {
  const board = scoreboard.create([{ id: "you", name: "You" }, { id: "ai", name: "AI" }]);
  assert.equal(board.matches, 0);
  assert.deepEqual(board.players.map((p) => p.id), ["you", "ai"]);
  assert.ok(board.players.every((p) => p.wins === 0 && p.played === 0 && p.winRate === null));
});

test("record bumps played for everyone and wins only for the winner", () => {
  let board = scoreboard.create([{ id: "you" }, { id: "ai" }]);
  board = scoreboard.record(board, { playerIds: ["you", "ai"], winnerId: "you" });
  board = scoreboard.record(board, { playerIds: ["you", "ai"], winnerId: "ai" });
  board = scoreboard.record(board, { playerIds: ["you", "ai"], winnerId: null });

  assert.equal(board.matches, 3);
  assert.deepEqual(scoreboard.entry(board, "you"), { id: "you", name: "you", wins: 1, played: 3, winRate: 1 / 3 });
  assert.deepEqual(scoreboard.entry(board, "ai"), { id: "ai", name: "ai", wins: 1, played: 3, winRate: 1 / 3 });
});

test("record does not mutate its input", () => {
  const board = scoreboard.create([{ id: "you" }, { id: "ai" }]);
  const before = JSON.stringify(board);
  scoreboard.record(board, { playerIds: ["you", "ai"], winnerId: "you" });
  assert.equal(JSON.stringify(board), before);
});

test("record can add a player it has not seen before", () => {
  let board = scoreboard.create([{ id: "you" }]);
  board = scoreboard.record(board, { playerIds: ["you", "ai"], winnerId: "ai", names: { ai: "AI" } });
  assert.equal(scoreboard.entry(board, "ai").name, "AI");
  assert.equal(scoreboard.entry(board, "ai").wins, 1);
});

test("fromRows normalises room board rows (playerId) into the standard", () => {
  const rows = [
    { playerId: "p1", name: "ann", wins: 2, played: 3, winRate: 2 / 3 },
    { playerId: "p2", name: "bob", wins: 1, played: 3 }, // missing winRate is derived
  ];
  const players = scoreboard.fromRows(rows);
  assert.deepEqual(players[0], { id: "p1", name: "ann", wins: 2, played: 3, winRate: 2 / 3 });
  assert.equal(players[1].winRate, 1 / 3);
});

test("fromRoomBoard reads matches and players defensively", () => {
  const board = scoreboard.fromRoomBoard({ matches: 4, players: [{ playerId: "p1", name: "ann", wins: 4, played: 4 }] });
  assert.equal(board.matches, 4);
  assert.equal(board.players[0].id, "p1");
  assert.equal(board.players[0].winRate, 1);

  // Junk rows are dropped; a missing body is an empty board, never a crash.
  assert.deepEqual(scoreboard.fromRoomBoard(null), { matches: 0, players: [] });
  assert.equal(scoreboard.fromRoomBoard({ players: [null, "x", { wins: 1 }] }).players.length, 0);
});

test("sorted ranks by wins, then win rate, then games played", () => {
  const board = {
    matches: 0,
    players: [
      { id: "a", name: "a", wins: 1, played: 5, winRate: 0.2 },
      { id: "b", name: "b", wins: 3, played: 5, winRate: 0.6 },
      { id: "c", name: "c", wins: 3, played: 4, winRate: 0.75 },
    ],
  };
  assert.deepEqual(scoreboard.sorted(board).map((p) => p.id), ["c", "b", "a"]);
});

test("load and save round-trip through storage, and bad data is ignored", () => {
  const storage = memoryStorage();
  const key = scoreboard.storageKey("gomoku");
  let board = scoreboard.create([{ id: "you" }, { id: "ai" }]);
  board = scoreboard.record(board, { playerIds: ["you", "ai"], winnerId: "you" });
  scoreboard.save(storage, key, board);

  const loaded = scoreboard.load(storage, key);
  assert.equal(loaded.matches, 1);
  assert.equal(scoreboard.entry(loaded, "you").wins, 1);

  assert.equal(scoreboard.load(memoryStorage({ [key]: "not json" }), key), null);
  assert.equal(scoreboard.load(memoryStorage({ [key]: "{}" }), key), null);
});

test("a win rate renders as a whole percentage, and unknown as a dash", () => {
  assert.equal(scoreboard.formatRate(1), "100%");
  assert.equal(scoreboard.formatRate(2 / 3), "67%");
  assert.equal(scoreboard.formatRate(null), "—");
  assert.equal(scoreboard.formatRate("0.5"), "—");
});

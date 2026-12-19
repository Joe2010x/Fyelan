const test = require("node:test");
const assert = require("node:assert/strict");

const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const { createStore, normalisePath } = require("../game/store.js");

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "fyelan-store-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function tempDb(t) {
  return join(tempDir(t), "nested", "fyelan.db");
}

const ROOM_STATE = {
  code: "ABCDE",
  gameId: "mastermind",
  players: [{ id: "ABCDEp1", name: "ann", wins: 1 }],
  match: null,
  history: [],
  version: 3,
};

function finishedMatch(id, winnerId, overrides = {}) {
  return {
    id,
    roomCode: "ABCDE",
    gameId: "mastermind",
    index: Number(id.split("-")[1]),
    startedAt: 1000,
    finishedAt: 2000,
    winnerId,
    finishReason: winnerId ? "win" : "max_attempts",
    secret: [1, 2, 3, 4],
    ...overrides,
  };
}

const PLAYERS = [
  { id: "ABCDEp1", name: "ann", userId: "user-ann", attempts: 3, solvedAt: 1900 },
  { id: "ABCDEp2", name: "bob", userId: null, attempts: 10, solvedAt: null },
];

test("a database path is normalised from a file url or a bare path", () => {
  assert.equal(normalisePath(undefined), ":memory:");
  assert.equal(normalisePath(""), ":memory:");
  assert.equal(normalisePath(":memory:"), ":memory:");
  assert.equal(normalisePath("file:/data/fyelan.db"), "/data/fyelan.db");
  assert.equal(normalisePath("file:///data/fyelan.db"), "/data/fyelan.db");
  assert.equal(normalisePath("/data/fyelan.db"), "/data/fyelan.db");
});

test("migrations run once and stay put", (t) => {
  const path = tempDb(t);

  const first = createStore({ url: path });
  assert.ok(first.path.endsWith("fyelan.db"));
  first.close();

  // A second boot on the same file must not try to re-create anything.
  const second = createStore({ url: path });
  const versions = second.listRooms(); // exercise the connection
  assert.deepEqual(versions, []);
  second.close();
});

test("the store creates its directory, so a fresh volume just works", (t) => {
  const path = join(tempDir(t), "deep", "deeper", "fyelan.db");
  const store = createStore({ url: path });
  assert.equal(store.path, path);
  store.close();
});

test("a room round-trips through the database unchanged", (t) => {
  const store = createStore({ url: tempDb(t) });
  store.saveRoom("ABCDE", "mastermind", ROOM_STATE, 1234);

  const loaded = store.loadRoom("ABCDE");
  assert.deepEqual(loaded.state, ROOM_STATE);
  assert.equal(loaded.gameId, "mastermind");
  assert.equal(loaded.createdAt, 1234);

  // Saving again updates instead of failing on the primary key.
  store.saveRoom("ABCDE", "mastermind", { ...ROOM_STATE, version: 9 }, 5678);
  assert.equal(store.loadRoom("ABCDE").state.version, 9);

  assert.equal(store.listRooms().length, 1);
  store.deleteRoom("ABCDE");
  assert.equal(store.loadRoom("ABCDE"), null);
  assert.deepEqual(store.listRooms(), []);
  store.close();
});

test("rooms survive a restart: a second connection sees the same state", (t) => {
  const path = tempDb(t);

  const before = createStore({ url: path });
  before.saveRoom("ABCDE", "mastermind", ROOM_STATE, 1234);
  before.close();

  const after = createStore({ url: path });
  assert.deepEqual(after.loadRoom("ABCDE").state, ROOM_STATE);
  after.close();
});

test("recording a match is idempotent and countable", (t) => {
  const store = createStore({ url: tempDb(t) });

  store.recordMatch(finishedMatch("ABCDE-1", "ABCDEp1"), PLAYERS, 2000);
  store.recordMatch(finishedMatch("ABCDE-1", "ABCDEp1"), PLAYERS, 2000); // replayed event

  const board = store.roomLeaderboard("ABCDE");
  assert.equal(board.length, 2, "two distinct players, one match, no duplicates");

  const ann = board.find((row) => row.playerId === "ABCDEp1");
  assert.equal(ann.wins, 1);
  assert.equal(ann.played, 1);
  assert.equal(ann.winRate, 1);

  const bob = board.find((row) => row.playerId === "ABCDEp2");
  assert.equal(bob.wins, 0);
  assert.equal(bob.played, 1);
  store.close();
});

test("the room board ranks by wins and can hide one-off records", (t) => {
  const store = createStore({ url: tempDb(t) });

  store.recordMatch(finishedMatch("ABCDE-1", "ABCDEp1"), PLAYERS, 2000);
  store.recordMatch(finishedMatch("ABCDE-2", "ABCDEp2"), PLAYERS, 3000);
  store.recordMatch(finishedMatch("ABCDE-3", "ABCDEp1"), PLAYERS, 4000);

  const board = store.roomLeaderboard("ABCDE");
  assert.deepEqual(
    board.map((row) => [row.playerId, row.wins, row.played]),
    [
      ["ABCDEp1", 2, 3],
      ["ABCDEp2", 1, 3],
    ],
  );

  const frequent = store.roomLeaderboard("ABCDE", { minMatches: 4 });
  assert.deepEqual(frequent, [], "a minimum keeps 1-for-1 records off the board");
  store.close();
});

test("a player who never solved anything is still recorded as having played", (t) => {
  const store = createStore({ url: tempDb(t) });
  store.recordMatch(finishedMatch("ABCDE-1", null), PLAYERS, 2000);

  const board = store.roomLeaderboard("ABCDE");
  assert.equal(board.length, 2);
  assert.ok(board.every((row) => row.wins === 0));
  store.close();
});

test("a broken migration fails loudly instead of half-applying", (t) => {
  const dir = tempDir(t);
  const migrations = join(dir, "migrations");
  mkdirSync(migrations);
  writeFileSync(join(migrations, "0001_broken.sql"), "CREATE TABLE ok (id INTEGER); CREATE TABLE (;");

  assert.throws(() => createStore({ url: join(dir, "fyelan.db"), migrationsDir: migrations }), /migration 0001_broken\.sql failed/);
});

test("a finished match keeps the signed-in player's account id", (t) => {
  const path = tempDb(t);
  const store = createStore({ url: path });
  store.recordMatch(finishedMatch("ABCDE-1", "ABCDEp1"), PLAYERS, 2000);

  const db = new DatabaseSync(path);
  // Closed in the body, not in t.after: the temp dir's cleanup hook is registered first and runs
  // first, and on Windows it cannot delete files while these handles are still open.
  try {
    const rows = db.prepare("SELECT player_id, user_id FROM match_players ORDER BY position").all();
    assert.deepEqual(
      rows.map((row) => [row.player_id, row.user_id]),
      [["ABCDEp1", "user-ann"], ["ABCDEp2", null]],
      "M1-5: a signed-in player is attributable, a guest stays NULL",
    );
  } finally {
    db.close();
    store.close();
  }
});

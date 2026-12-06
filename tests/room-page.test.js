const test = require("node:test");
const assert = require("node:assert/strict");

const room = require("../scripts/room.js");

function memoryStorage(seed = {}) {
  const data = new Map(Object.entries(seed));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

test("a room code is read from the shared link and nowhere else", () => {
  assert.equal(room.parseRoomCode("/r/AB12c"), "AB12c");
  assert.equal(room.parseRoomCode("/r/AB12c/"), "AB12c");
  assert.equal(room.parseRoomCode("/r/"), null);
  assert.equal(room.parseRoomCode("/r/tooolong"), null);
  assert.equal(room.parseRoomCode("/privacy"), null);
  assert.equal(room.parseRoomCode("/"), null);
  assert.equal(room.parseRoomCode(undefined), null);
});

test("the socket url follows playUrl and falls back to the page origin", () => {
  assert.equal(
    room.socketUrl("https://play.fyelan.com", "AB12c", "https://fyelan.com"),
    "wss://play.fyelan.com/r/AB12c",
  );
  assert.equal(
    room.socketUrl("https://play.fyelan.com/", "AB12c", "https://fyelan.com"),
    "wss://play.fyelan.com/r/AB12c",
  );
  assert.equal(room.socketUrl(null, "AB12c", "http://localhost:8787"), "ws://localhost:8787/r/AB12c");
  assert.equal(room.socketUrl("", "AB12c", "http://localhost:8787"), "ws://localhost:8787/r/AB12c");
});

test("the api url falls back to the page origin too", () => {
  assert.equal(room.apiUrl(null, "/catalogue", "https://fyelan.com"), "https://fyelan.com/catalogue");
  assert.equal(room.apiUrl("https://play.test", "/rooms", "https://fyelan.com"), "https://play.test/rooms");
});

test("identity is kept per room so two rooms do not clash", () => {
  const storage = memoryStorage();
  room.saveIdentity(storage, "AB12c", { playerId: "AB12cp1", token: "t1", name: "ann" });
  room.saveIdentity(storage, "ZZZZZ", { playerId: "ZZZZZp1", token: "t2", name: "ann" });

  assert.deepEqual(room.readIdentity(storage, "AB12c"), {
    playerId: "AB12cp1",
    token: "t1",
    name: "ann",
  });
  assert.equal(room.readIdentity(storage, "ZZZZZ").token, "t2");
  assert.equal(room.readIdentity(storage, "00000"), null);

  room.forgetIdentity(storage, "AB12c");
  assert.equal(room.readIdentity(storage, "AB12c"), null);
});

test("a corrupt or half-written identity is ignored instead of crashing the page", () => {
  assert.equal(room.readIdentity(memoryStorage({ "fyelan:room:AB12c": "not json" }), "AB12c"), null);
  assert.equal(room.readIdentity(memoryStorage({ "fyelan:room:AB12c": "{}" }), "AB12c"), null);
  assert.equal(
    room.readIdentity(memoryStorage({ "fyelan:room:AB12c": '{"playerId":"x"}' }), "AB12c"),
    null,
  );
});

test("a guess is only submitted when every slot is filled", () => {
  assert.equal(room.guessReady([0, 1, 2, 3], 4), true);
  assert.equal(room.guessReady([0, 1, 2], 4), false);
  assert.equal(room.guessReady([], 4), false);
  assert.equal(room.guessReady([0, 1, 2, 3.5], 4), false);
  assert.equal(room.guessReady(null, 4), false);
});

test("frames are folded into client state", () => {
  let state = room.initialState();
  assert.equal(state.snapshot, null);

  state = room.applyFrame(state, { t: "ready", connectionId: "c1" });
  assert.equal(state.connected, true);
  assert.equal(state.connectionId, "c1");

  const snapshot = { code: "AB12c", phase: "playing", players: [], match: null };
  state = room.applyFrame(state, {
    t: "welcome",
    player: { id: "AB12cp1", name: "ann", token: "secret-token" },
    snapshot,
  });
  assert.equal(state.snapshot, snapshot);
  assert.deepEqual(state.identity, { playerId: "AB12cp1", token: "secret-token", name: "ann" });

  state = room.applyFrame(state, { t: "state", version: 4, snapshot: { ...snapshot, phase: "finished" } });
  assert.equal(state.snapshot.phase, "finished");

  state = room.applyFrame(state, { t: "error", code: "rate_limited", message: "slow down" });
  assert.deepEqual(state.error, { code: "rate_limited", message: "slow down" });

  state = room.applyFrame(state, { t: "state", version: 5, snapshot });
  assert.equal(state.error, null, "a fresh state clears the last error");

  state = room.applyFrame(state, { t: "nonsense" });
  assert.equal(state.snapshot, snapshot, "unknown frames are ignored");
});

test("the board projection reads the viewer's own attempts", () => {
  const snapshot = {
    players: [{ id: "p1", name: "ann" }, { id: "p2", name: "bob" }],
    match: {
      players: [
        { id: "p1", attemptsLeft: 7, attempts: [{ colors: [0, 1, 2, 3], exact: 1, misplaced: 2 }] },
        { id: "p2", attemptsLeft: 10, attempts: [] },
      ],
    },
  };

  assert.equal(room.attemptsLeft(snapshot, "p1"), 7);
  assert.equal(room.attemptsLeft(snapshot, "p2"), 10);
  assert.equal(room.attemptsLeft(snapshot, "nobody"), null);
  assert.equal(room.playerBoard(snapshot, "nobody"), null);
  assert.equal(room.playerBoard({ players: [], match: null }, "p1"), null);
});

test("the result banner names the winner or explains why nobody won", () => {
  const players = [{ id: "p1", name: "ann" }];
  const finished = (match) => ({ phase: "finished", players, match });

  assert.deepEqual(room.describeFinish(finished({ winner: "p1", finishReason: "win" })), {
    key: "room.win",
    name: "ann",
  });
  assert.equal(room.describeFinish(finished({ winner: null, finishReason: "deadline" })).key, "room.lostDeadline");
  assert.equal(
    room.describeFinish(finished({ winner: null, finishReason: "abandoned" })).key,
    "room.lostAbandoned",
  );
  assert.equal(
    room.describeFinish(finished({ winner: null, finishReason: "max_attempts" })).key,
    "room.lostAttempts",
  );
  assert.equal(room.describeFinish({ phase: "playing", players, match: {} }), null);
  assert.equal(room.describeFinish(null), null);
});

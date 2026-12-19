const test = require("node:test");
const assert = require("node:assert/strict");

const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { WebSocket } = require("ws");

const { createGameServer, BOARD_ROW_LIMIT } = require("../game/server.js");
const { createStore } = require("../game/store.js");
const registry = require("../game/registry.js");

const ORIGIN = "https://fyelan.test";
const GAME = registry.loadGame("mastermind");

function tempDb() {
  return join(mkdtempSync(join(tmpdir(), "fyelan-persist-")), "fyelan.db");
}

/**
 * Removes a test database directory. Called after `server.close()` (which closes the store):
 * on Windows an open SQLite handle makes `rmSync` throw EPERM and the leaked handle then keeps
 * the test process alive, so the directory has to go last, once every store has let go of it.
 */
function removeTempDb(dbPath) {
  try {
    rmSync(dirname(dbPath), { recursive: true, force: true });
  } catch {
    // a temp dir we cannot remove is not worth failing the test
  }
}

/** Boots a server against a real database file, exactly like the container does. */
async function boot(t, dbPath) {
  const store = createStore({ url: dbPath });
  const server = createGameServer({
    games: [GAME],
    allowedOrigins: [ORIGIN],
    tickMs: 20,
    store,
  });
  const { port, url } = await server.listen(0, "127.0.0.1");
  t.after(async () => {
    await server.close();
    removeTempDb(dbPath);
  });
  return { server, store, port, url, wsUrl: url.replace("http://", "ws://") };
}

/** A minimal room client: collects frames and lets a test wait for the one it needs. */
function connect(wsUrl, code) {
  const socket = new WebSocket(`${wsUrl}/r/${code}`, { origin: ORIGIN });
  const frames = [];
  socket.on("message", (raw) => frames.push(JSON.parse(raw.toString("utf8"))));
  return {
    socket,
    frames,
    async wait(predicate, label = "a frame") {
      for (let attempt = 0; attempt < 250; attempt += 1) {
        const found = frames.find(predicate);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`timed out waiting for ${label}; frames: ${JSON.stringify(frames)}`);
    },
    send: (message) => socket.send(JSON.stringify(message)),
    close: () => socket.close(),
  };
}

test("a room with players survives a restart", async (t) => {
  const db = tempDb();

  const first = await boot(t, db);
  const { code } = first.server.newRoom("mastermind");

  const ann = connect(first.wsUrl, code);
  await ann.wait((frame) => frame.t === "ready", "ready");
  ann.send({ t: "join", name: "ann" });
  await ann.wait((frame) => frame.t === "welcome", "welcome");
  await ann.wait(
    (frame) => frame.t === "state" && frame.snapshot.phase === "playing",
    "the first match to start",
  );
  ann.close();

  await first.server.close();

  // A brand new process, same file: this is what `docker compose up` after a restart does.
  const second = await boot(t, db);
  const restored = second.server.rooms.get(code);
  assert.ok(restored, `room ${code} should have been restored`);
  assert.equal(restored.room.players.length, 1);
  assert.equal(restored.room.players[0].name, "ann");
  assert.equal(restored.room.matchIndex, 1);
  assert.equal(second.store.loadRoom(code).gameId, "mastermind");
});

test("a finished match is written down and shows on the room board", async (t) => {
  const db = tempDb();
  const { server, store, url, wsUrl } = await boot(t, db);

  const { code } = server.newRoom("mastermind");
  const ann = connect(wsUrl, code);
  await ann.wait((frame) => frame.t === "ready");
  ann.send({ t: "join", name: "ann" });
  const welcome = await ann.wait((frame) => frame.t === "welcome");
  const playerId = welcome.player.id;

  await ann.wait((frame) => frame.t === "state" && frame.snapshot.phase === "playing");

  // White box: the server holds the room, so the test can read the code and win on purpose.
  const secret = server.rooms.get(code).room.match.state.secret;
  ann.send({ t: "guess", move: secret });

  const finished = await ann.wait(
    (frame) => frame.t === "state" && frame.snapshot.phase === "finished",
    "the match to finish",
  );
  assert.equal(finished.snapshot.match.winner, playerId);

  const board = store.roomLeaderboard(code);
  assert.equal(board.length, 1);
  assert.equal(board[0].playerId, playerId);
  assert.equal(board[0].wins, 1);
  assert.equal(board[0].played, 1);

  // The same board over HTTP, which is what the room page reads (it never sees the store).
  const response = await fetch(`${url}/rooms/${code}/board`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    code,
    matches: 1,
    players: [{ playerId, name: "ann", wins: 1, played: 1, winRate: 1 }],
  });
  ann.close();
});

test("the board route honours minMatches and caps its rows", async (t) => {
  const db = tempDb();
  const { server, store, url } = await boot(t, db);
  const { code } = server.newRoom("mastermind");

  // Seeded straight into the store on purpose: the route only reads, so what it has to prove is
  // the query string and the cap, not the play loop the test above already covers.
  const crowd = Array.from({ length: BOARD_ROW_LIMIT + 10 }, (unused, index) => ({
    id: `${code}p${index}`,
    name: `p${index}`,
    attempts: 4,
    solvedAt: null,
  }));
  store.recordMatch(
    {
      id: `${code}-1`,
      roomCode: code,
      gameId: "mastermind",
      index: 1,
      startedAt: 1000,
      finishedAt: 2000,
      winnerId: crowd[0].id,
      finishReason: "win",
      secret: [0, 1, 2, 3],
    },
    crowd,
    2000,
  );

  const normal = await fetch(`${url}/rooms/${code}/board`);
  assert.equal(normal.status, 200);
  const body = await normal.json();
  assert.equal(body.code, code);
  assert.equal(body.matches, 1);
  assert.equal(body.players.length, BOARD_ROW_LIMIT, "rows are capped, however many players there were");
  assert.equal(body.players[0].playerId, crowd[0].id, "the winner is first");
  assert.equal(body.players[0].wins, 1);

  // Everyone has played exactly once, so a minimum of two hides the whole board.
  const strict = await fetch(`${url}/rooms/${code}/board?minMatches=2`);
  assert.equal(strict.status, 200);
  const filtered = await strict.json();
  assert.equal(filtered.matches, 1, "the match count is the room's history, not the filtered rows");
  assert.deepEqual(filtered.players, []);
});

test("a room that is reaped is removed from the database too", async (t) => {
  const db = tempDb();
  const { server, store } = await boot(t, db);

  const { code } = server.newRoom("mastermind");
  // Put the room in the database without a socket, then let the TTL reaper find it expired.
  store.saveRoom(code, "mastermind", { ...server.rooms.get(code).room, idleSince: 0 }, Date.now());
  assert.ok(store.loadRoom(code));

  server.rooms.get(code).room.idleSince = 0;
  await new Promise((resolve) => setTimeout(resolve, 150));

  assert.equal(server.rooms.get(code), undefined, "the room should be gone from memory");
  assert.equal(store.loadRoom(code), null, "and gone from the database");
});

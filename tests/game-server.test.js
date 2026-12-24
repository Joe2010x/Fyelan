const test = require("node:test");
const assert = require("node:assert/strict");

const net = require("node:net");

const { WebSocket } = require("ws");

const {
  createGameServer,
  MAX_FRAME_BYTES,
  CLOSE_SUPERSEDED,
  MOVES_PER_WINDOW,
} = require("../game/server.js");
const registry = require("../game/registry.js");

const ORIGIN = "https://fyelan.test";

async function start(t, options = {}) {
  const server = createGameServer({
    games: [registry.loadGame("mastermind")],
    allowedOrigins: [ORIGIN],
    tickMs: 20,
    heartbeatMs: 60_000,
    ...options,
  });
  const { port, url } = await server.listen(0, "127.0.0.1");
  t.after(async () => {
    await server.close();
  });
  return { server, url, wsUrl: url.replace("http://", "ws://"), port };
}

/** A tiny client: queues frames and lets a test await the next one it cares about. */
function client(url, { origin = ORIGIN, headers } = {}) {
  const socket = new WebSocket(url, origin === null ? {} : { origin, ...(headers ? { headers } : {}) });
  const inbox = [];
  const waiters = [];

  socket.on("message", (raw) => {
    const message = JSON.parse(raw.toString("utf8"));
    const index = waiters.findIndex((waiter) => waiter.match(message));
    if (index === -1) {
      inbox.push(message);
      return;
    }
    const [waiter] = waiters.splice(index, 1);
    waiter.resolve(message);
  });

  const closed = new Promise((resolve) => {
    socket.on("close", (code, reason) => resolve({ code, reason: reason.toString() }));
  });
  const failed = new Promise((resolve) => {
    socket.on("error", (error) => resolve(error));
  });

  return {
    socket,
    closed,
    failed,
    send(message) {
      socket.send(typeof message === "string" ? message : JSON.stringify(message));
    },
    next(match, timeout = 4000) {
      const predicate =
        typeof match === "string" ? (message) => message.t === match : match;
      const found = inbox.findIndex(predicate);
      if (found !== -1) return Promise.resolve(inbox.splice(found, 1)[0]);

      return new Promise((resolve, reject) => {
        const waiter = { match: predicate, resolve };
        waiters.push(waiter);
        const timer = setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index !== -1) waiters.splice(index, 1);
          reject(new Error(`timed out waiting for a frame; inbox=${JSON.stringify(inbox)}`));
        }, timeout);
        timer.unref?.();
      });
    },
    close() {
      socket.close();
    },
  };
}

async function newRoomCode(url, gameId) {
  const response = await fetch(`${url}/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(gameId ? { gameId } : {}),
  });
  assert.equal(response.status, 201);
  return (await response.json()).code;
}

/** The raw creation response, for the guard tests that assert a refusal. */
function postRoom(url, headers = {}) {
  return fetch(`${url}/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: "{}",
  });
}

async function joined(t, wsUrl, code, name) {
  const player = client(`${wsUrl}/r/${code}`);
  await player.next("ready");
  player.send({ t: "join", name });
  const welcome = await player.next("welcome");
  return { ...player, welcome, playerId: welcome.player.id, token: welcome.player.token };
}

test("the http surface answers, creates rooms and reports them", async (t) => {
  const { url } = await start(t);

  const health = await fetch(`${url}/healthz`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const created = await fetch(`${url}/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: "{}",
  });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("access-control-allow-origin"), ORIGIN);
  const { code } = await created.json();
  assert.match(code, /^[0-9A-Za-z]{5}$/);

  const info = await fetch(`${url}/rooms/${code}`);
  assert.equal(info.status, 200);
  const snapshot = await info.json();
  assert.equal(snapshot.code, code);
  assert.equal(snapshot.phase, "waiting");
  assert.equal(snapshot.match, null);
  assert.deepEqual(snapshot.players, []);

  assert.equal((await fetch(`${url}/rooms/00000`)).status, 404);
  assert.equal((await fetch(`${url}/nope`)).status, 404);
});

test("the room board answers with an empty list and 404s for a room that does not exist", async (t) => {
  const { url } = await start(t);

  const code = await newRoomCode(url);
  const board = await fetch(`${url}/rooms/${code}/board`);
  assert.equal(board.status, 200);
  // No DATABASE_URL means nothing has been written down, which is an empty board, not an error.
  assert.deepEqual(await board.json(), { code, matches: 0, players: [] });

  // A filter nobody meant is the default filter; a query string must never be able to 500.
  for (const query of ["?minMatches=nonsense", "?minMatches=0", "?minMatches=", "?minMatches=-3"]) {
    const filtered = await fetch(`${url}/rooms/${code}/board${query}`);
    assert.equal(filtered.status, 200, `${query} should fall back to the default`);
    assert.equal((await filtered.json()).matches, 0);
  }

  assert.equal((await fetch(`${url}/rooms/00000/board`)).status, 404, "unknown room");
  assert.equal((await fetch(`${url}/rooms/${code}/board/extra`)).status, 404, "nothing else lives there");

  // Read-only route: a bad request must still leave the process serving everyone else (P29).
  const health = await fetch(`${url}/healthz`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);
});

test("the catalogue exposes the ui description the room page renders from", async (t) => {
  const { url } = await start(t);

  const response = await fetch(`${url}/catalogue`);
  assert.equal(response.status, 200);

  const { games } = await response.json();
  const mastermind = games.find((game) => game.id === "mastermind");
  assert.ok(mastermind, "mastermind should be in the catalogue");
  assert.equal(mastermind.config.slots, 4);
  assert.equal(mastermind.ui.palette.length, mastermind.config.colors);
  assert.equal(mastermind.ui.slots, mastermind.config.slots);
  assert.equal(mastermind.ui.feedback.exact.color, "#111111");
});

test("the catalogue carries the choices a host may pick from, and null for games without any", async (t) => {
  const { url } = await start(t, { games: registry.loadCatalogue().games });

  const { games } = await (await fetch(`${url}/catalogue`)).json();
  const mastermind = games.find((game) => game.id === "mastermind");
  const gomoku = games.find((game) => game.id === "gomoku");

  assert.equal(mastermind.options, null, "mastermind has nothing to configure");
  assert.equal(gomoku.options.defaults.shape, "square-15");
  assert.deepEqual(gomoku.options.wins, [4, 5, 6]);
  assert.ok(gomoku.options.shapes.length >= 20, "every masked board shape is offered");
  assert.ok(gomoku.options.shapes.some((shape) => shape.id === "square-15" && shape.rows === 15));
  assert.ok(gomoku.ui.red && gomoku.ui.blue, "the page colours four seats");
});

test("a host changes the settings between matches and the next board follows", async (t) => {
  const gomoku = registry.loadGame("gomoku");
  const { url, wsUrl } = await start(t, { games: [gomoku] });
  const code = await newRoomCode(url, "gomoku");

  // One player is not enough for gomoku, so the room sits between matches and the host may edit.
  const ann = await joined(t, wsUrl, code, "ann");
  ann.send({ t: "settings", config: { shape: "diamond-19", win: 4 } });
  const changed = await ann.next(
    (message) =>
      message.t === "state" &&
      (message.events || []).some((event) => event.type === "settings_changed"),
  );
  assert.deepEqual(changed.snapshot.config, { shape: "diamond-19", win: 4 });

  const bob = await joined(t, wsUrl, code, "bob");
  const playing = await bob.next(
    (message) => message.t === "state" && message.snapshot.match?.phase === "playing",
  );
  const match = playing.snapshot.match;
  assert.equal(match.shape, "diamond-19");
  assert.equal(match.win, 4);
  assert.equal(match.board.length, match.rows * match.cols, "the board is a flat rectangle");
  assert.equal(
    match.board.filter((cell) => cell === -1).length,
    match.rows * match.cols - match.playable,
    "the holes in the diamond arrive as blocked cells",
  );

  // Settings stay put under a running match, and only the host may send them.
  bob.send({ t: "settings", config: { win: 6 } });
  assert.equal((await bob.next("error")).code, "not_host");
  ann.send({ t: "settings", config: { win: 6 } });
  assert.equal((await ann.next("error")).code, "match_running");
  ann.send({ t: "rematch" });
  assert.equal((await ann.next("error")).code, "match_running");
});

test("the host deals the next match at once with a rematch frame", async (t) => {
  const { url, wsUrl, server } = await start(t);
  const code = await newRoomCode(url);

  const ann = await joined(t, wsUrl, code, "ann");
  const bob = await joined(t, wsUrl, code, "bob");
  await ann.next((message) => message.t === "state" && message.snapshot.phase === "playing");

  // White box: the page never sees the secret, but the test may, so the win is real.
  const secret = server.rooms.get(code).room.match.state.secret;
  ann.send({ t: "guess", move: secret });
  bob.send({ t: "guess", move: secret });
  await ann.next(
    (message) =>
      message.t === "state" && (message.events || []).some((e) => e.type === "match_finished"),
  );

  bob.send({ t: "rematch" });
  assert.equal((await bob.next("error")).code, "not_host");

  ann.send({ t: "rematch" });
  const restarted = await ann.next(
    (message) => message.t === "state" && message.snapshot.matchIndex === 2,
  );
  assert.equal(restarted.snapshot.phase, "playing");
  assert.equal(restarted.snapshot.nextMatchAt, null, "the pause is off, not merely shortened");
  assert.ok((restarted.events || []).some((event) => event.type === "match_started"));
  await bob.next((message) => message.t === "state" && message.snapshot.matchIndex === 2);
});

test("a finished match is announced to every socket, which is what refreshes the board", async (t) => {
  const { url, wsUrl, server } = await start(t);
  const code = await newRoomCode(url);

  const ann = await joined(t, wsUrl, code, "ann");
  const bob = await joined(t, wsUrl, code, "bob");

  const isPlaying = (message) => message.t === "state" && message.snapshot.phase === "playing";
  await ann.next(isPlaying);
  await bob.next(isPlaying);

  // White box: the page never sees the secret, but the test may, so the win is real, not faked.
  const secret = server.rooms.get(code).room.match.state.secret;
  const finishedOn = (message) =>
    message.t === "state" &&
    (message.events || []).some((event) => event.type === "match_finished");

  // Ann solves first, but the round does NOT end: Bob can still beat her on attempt count.
  ann.send({ t: "guess", move: secret });
  await ann.next(
    (message) =>
      message.t === "state" &&
      message.snapshot.phase === "playing" &&
      (message.events || []).some((event) => event.type === "attempt"),
  );

  // Bob solves too — now everyone is done and the round settles. Both used one attempt, so the
  // tie goes to whoever solved first, which is Ann.
  bob.send({ t: "guess", move: secret });

  const forAnn = await ann.next(finishedOn);
  const forBob = await bob.next(finishedOn);
  assert.equal(forAnn.snapshot.phase, "finished");
  assert.equal(forBob.snapshot.phase, "finished");
  assert.deepEqual(
    forAnn.events.filter((event) => event.type === "match_finished").map((event) => event.winner),
    [ann.playerId],
    "the fewest-attempt winner (tie broken by the earliest solve) is named",
  );

  // The board the page will fetch once it sees that event.
  const board = await fetch(`${url}/rooms/${code}/board`);
  assert.equal(board.status, 200);
  assert.equal((await board.json()).matches, 0, "without a database the history is not recorded");
});

test("two players join and both see the same room", async (t) => {
  const { url, wsUrl } = await start(t);
  const code = await newRoomCode(url);

  const ann = await joined(t, wsUrl, code, "ann");
  const bob = await joined(t, wsUrl, code, "bob");

  assert.equal(ann.welcome.player.name, "ann");
  assert.match(ann.token, /^[0-9a-f]{32}$/);

  const room = await bob.next((message) => message.t === "state" && message.snapshot.players.length === 2);
  assert.deepEqual(
    room.snapshot.players.map((player) => player.name).sort(),
    ["ann", "bob"],
  );
  assert.equal(room.snapshot.hostId, ann.playerId, "the first player hosts");
  assert.equal(room.snapshot.you.name, "bob");
  assert.equal(room.snapshot.you.token, undefined, "tokens never leave the server");
});

test("the scheduler starts a match and both clients receive the same version", async (t) => {
  const { url, wsUrl } = await start(t);
  const code = await newRoomCode(url);

  const ann = await joined(t, wsUrl, code, "ann");
  const bob = await joined(t, wsUrl, code, "bob");

  const isPlaying = (message) => message.t === "state" && message.snapshot.phase === "playing";
  await ann.next(isPlaying);
  await bob.next(isPlaying);

  ann.send({ t: "guess", move: [0, 1, 2, 3] });

  // The predicate has to name the frame, not "a frame with a match in it": the match-start state
  // also satisfies that, so two clients could each pick a different one and compare versions of
  // two different moments.
  const sawTheGuess = (message) =>
    message.t === "state" &&
    message.snapshot.match &&
    message.snapshot.match.players.some(
      (player) => player.id === ann.playerId && player.attempts.length === 1,
    );

  const afterAnn = await ann.next(sawTheGuess);
  const afterBob = await bob.next(sawTheGuess);

  assert.equal(afterAnn.version, afterBob.version, "one version per state change");

  const annBoard = afterBob.snapshot.match.players.find((player) => player.id === ann.playerId);
  assert.equal(annBoard.attempts.length, 1, "bob sees ann's attempt");
  assert.equal(afterBob.snapshot.match.secret, null, "the code stays on the server");
});

test("an origin outside the allow-list cannot open a socket", async (t) => {
  const { url, wsUrl } = await start(t);
  const code = await newRoomCode(url);

  const evil = client(`${wsUrl}/r/${code}`, { origin: "https://evil.test" });
  const error = await evil.failed;
  assert.match(String(error.message), /403/);
});

test("an unknown room code cannot be upgraded", async (t) => {
  const { wsUrl } = await start(t);

  const lost = client(`${wsUrl}/r/00000`);
  const error = await lost.failed;
  assert.match(String(error.message), /404/);
});

test("a frame over the size limit closes the socket", async (t) => {
  const { url, wsUrl } = await start(t);
  const code = await newRoomCode(url);

  const player = client(`${wsUrl}/r/${code}`);
  await player.next("ready");
  player.send({ t: "join", name: "x".repeat(MAX_FRAME_BYTES + 100) });

  const { code: closeCode } = await player.closed;
  assert.equal(closeCode, 1009);
});

test("a client sending moves too fast is rate limited", async (t) => {
  const { url, wsUrl } = await start(t);
  const code = await newRoomCode(url);

  const ann = await joined(t, wsUrl, code, "ann");
  await ann.next((message) => message.t === "state" && message.snapshot.phase === "playing");

  for (let index = 0; index < MOVES_PER_WINDOW + 1; index += 1) {
    ann.send({ t: "guess", move: [0, 1, 2, 3] });
  }

  const limited = await ann.next((message) => message.t === "error" && message.code === "rate_limited");
  assert.equal(limited.code, "rate_limited");
});



test("a second connection with the same token supersedes the first", async (t) => {
  const { url, wsUrl } = await start(t);
  const code = await newRoomCode(url);
  const first = await joined(t, wsUrl, code, "ann");

  const second = client(`${wsUrl}/r/${code}`);
  await second.next("ready");
  second.send({ t: "hello", playerId: first.playerId, token: first.token });

  const welcome = await second.next("welcome");
  assert.equal(welcome.player.id, first.playerId, "the same player, not a new one");

  const kicked = await first.next((message) => message.t === "error" && message.code === "superseded");
  assert.equal(kicked.code, "superseded");

  const { code: closeCode } = await first.closed;
  assert.equal(closeCode, CLOSE_SUPERSEDED);
});

test("a wrong token is refused", async (t) => {
  const { url, wsUrl } = await start(t);
  const code = await newRoomCode(url);
  const ann = await joined(t, wsUrl, code, "ann");

  const impostor = client(`${wsUrl}/r/${code}`);
  await impostor.next("ready");
  impostor.send({ t: "hello", playerId: ann.playerId, token: "0".repeat(32) });

  const error = await impostor.next((message) => message.t === "error");
  assert.equal(error.code, "bad_token");
});

test("leaving is announced to the rest of the room", async (t) => {
  const { url, wsUrl } = await start(t);
  const code = await newRoomCode(url);

  const ann = await joined(t, wsUrl, code, "ann");
  const bob = await joined(t, wsUrl, code, "bob");
  await bob.next((message) => message.t === "state" && message.snapshot.players.length === 2);

  ann.send({ t: "leave" });
  await ann.next("left");

  const after = await bob.next(
    (message) =>
      message.t === "state" &&
      message.snapshot.players.some(
        (player) => player.id === ann.playerId && player.presence === "left",
      ),
  );
  assert.ok(after.snapshot.players.some((player) => player.presence === "online"));
});

test("a malformed frame is reported without closing the socket", async (t) => {
  const { url, wsUrl } = await start(t);
  const code = await newRoomCode(url);

  const player = client(`${wsUrl}/r/${code}`);
  await player.next("ready");

  player.send("{ this is not json");
  const error = await player.next((message) => message.t === "error" && message.code === "bad_frame");
  assert.equal(error.code, "bad_frame");

  player.send({ t: "ping", seq: 7 });
  const pong = await player.next("pong");
  assert.equal(pong.seq, 7, "the socket is still usable");
});

test("a reconnect keeps the attempt history and comes back online", async (t) => {
  const { url, wsUrl } = await start(t);
  const code = await newRoomCode(url);

  const ann = await joined(t, wsUrl, code, "ann");
  await ann.next((message) => message.t === "state" && message.snapshot.phase === "playing");

  ann.send({ t: "guess", move: [0, 1, 2, 3] });
  await ann.next(
    (message) =>
      message.t === "state" &&
      message.snapshot.match &&
      message.snapshot.match.players.some(
        (player) => player.id === ann.playerId && player.attempts.length === 1,
      ),
  );

  ann.socket.close();

  // Wait for the server to notice, instead of guessing a duration: the health endpoint reports
  // live connections, so the test has an observable state to poll (a fixed sleep here was flaky).
  let connections = -1;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    connections = (await (await fetch(`${url}/healthz`)).json()).connections;
    if (connections === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(connections, 0, "the server never processed the socket close");

  const back = client(`${wsUrl}/r/${code}`);
  await back.next("ready");
  back.send({ t: "hello", playerId: ann.playerId, token: ann.token });

  const welcome = await back.next("welcome");
  assert.equal(welcome.player.id, ann.playerId);
  assert.equal(welcome.snapshot.you.presence, "online");

  const board = welcome.snapshot.match.players.find((player) => player.id === ann.playerId);
  assert.equal(board.attempts.length, 1, "the attempt survived the reconnect");

  const health = await (await fetch(`${url}/healthz`)).json();
  assert.equal(health.rooms, 1);
  assert.equal(health.connections, 1);
});

test("the allowed origins describe the pages, not the runtime host", async (t) => {
  // Production shape: the room page is served from fyelan.com and connects to play.fyelan.com.
  // Listing only the runtime's own host would reject every browser.
  const { url, wsUrl } = await start(t, { allowedOrigins: ["https://fyelan.com"] });
  const code = await newRoomCode(url);

  const fromSite = client(`${wsUrl}/r/${code}`, { origin: "https://fyelan.com" });
  await fromSite.next("ready");

  const fromRuntime = client(`${wsUrl}/r/${code}`, { origin: "https://play.fyelan.com" });
  const error = await fromRuntime.failed;
  assert.match(String(error.message), /403/);
});

test("the page's reducer understands the frames the server actually sends", async (t) => {
  const { url, wsUrl } = await start(t);
  const code = await newRoomCode(url);
  const page = require("../scripts/room.js");

  const socket = new WebSocket(`${wsUrl}/r/${code}`, { origin: ORIGIN });
  let state = page.initialState();
  socket.on("message", (raw) => {
    state = page.applyFrame(state, JSON.parse(raw.toString("utf8")));
  });

  const waitFor = async (predicate, label) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`timed out waiting for ${label}`);
  };

  await waitFor(() => state.connected, "the ready frame");
  socket.send(JSON.stringify({ t: "join", name: "ann" }));

  await waitFor(() => state.snapshot !== null, "the welcome frame");
  assert.equal(state.identity.name, "ann");
  assert.equal(state.identity.token.length, 32);

  await waitFor(() => state.snapshot.phase === "playing", "the first match");
  assert.equal(page.attemptsLeft(state.snapshot, state.identity.playerId), 10);
  assert.equal(state.snapshot.match.secret, null, "the page never sees the code");
  assert.equal(page.describeFinish(state.snapshot), null);
  assert.equal(state.snapshot.you.presence, "online");

  socket.send(JSON.stringify({ t: "guess", move: [0, 1, 2, 3] }));
  await waitFor(
    () => page.playerBoard(state.snapshot, state.identity.playerId).attempts.length === 1,
    "the guess to come back",
  );

  const attempt = page.playerBoard(state.snapshot, state.identity.playerId).attempts[0];
  assert.equal(attempt.colors.length, 4);
  assert.equal(attempt.exact + attempt.misplaced <= 4, true);
  assert.equal(page.attemptsLeft(state.snapshot, state.identity.playerId), 9);

  socket.close();
});


/** Send a literal request line, so a path can be tested that a normal client would normalise. */
function rawRequest(port, requestText) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1", () => {
      socket.write(requestText);
    });
    let data = "";
    socket.setTimeout(4000, () => {
      socket.destroy();
      resolve(data);
    });
    socket.on("data", (chunk) => {
      data += chunk.toString();
    });
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
  });
}

test("a path that breaks URL parsing is refused instead of killing the process", async (t) => {
  const { url, port } = await start(t);

  // This is what scanners sent at the live deployment within minutes: an encoded ../.env probe.
  // `new URL("//%2e%2e%2f%2eenv", base)` throws ERR_INVALID_URL, and an unhandled throw in a
  // request handler takes the whole server (and every room) down with it (P29).
  const response = await rawRequest(
    port,
    "GET //%2e%2e%2f%2eenv HTTP/1.1\r\nHost: play.fyelan.com:443\r\nConnection: close\r\n\r\n",
  );
  assert.match(response, /^HTTP\/1\.1 400/, `expected a 400, got: ${response.slice(0, 60)}`);

  const health = await fetch(`${url}/healthz`);
  assert.equal(health.status, 200, "the server must still be alive");
});

test("the same broken path in a WebSocket upgrade is refused, not fatal", async (t) => {
  const { url, port } = await start(t);

  const response = await rawRequest(
    port,
    "GET //%2e%2e%2f%2eenv HTTP/1.1\r\nHost: play.fyelan.com\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n",
  );
  assert.match(response, /^HTTP\/1\.1 400/);

  const health = await fetch(`${url}/healthz`);
  assert.equal(health.status, 200, "the server must still be alive");
});

test("a normal room still works after a hostile request", async (t) => {
  const { url, wsUrl, port } = await start(t);
  await rawRequest(port, "GET //%2e%2e%2f%2eenv HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");

  const code = await newRoomCode(url);
  const ann = await joined(t, wsUrl, code, "ann");
  await ann.next((message) => message.t === "state" && message.snapshot.phase === "playing");

  ann.send({ t: "guess", move: [0, 1, 2, 3] });
  const state = await ann.next(
    (message) =>
      message.t === "state" &&
      message.snapshot.match &&
      message.snapshot.match.players.some((player) => player.id === ann.playerId && player.attempts.length === 1),
  );
  assert.ok(state.snapshot.match);
});

test("the room ceiling answers 503 and creates nothing", async (t) => {
  const { url, server } = await start(t, { maxRooms: 2 });

  assert.equal((await postRoom(url)).status, 201);
  assert.equal((await postRoom(url)).status, 201);

  const refused = await postRoom(url);
  assert.equal(refused.status, 503);
  assert.deepEqual(await refused.json(), { error: "room_capacity", maxRooms: 2 });

  assert.equal(server.rooms.size, 2, "a refused creation allocates nothing");
  const health = await (await fetch(`${url}/healthz`)).json();
  assert.equal(health.rooms, 2);
  assert.equal(health.maxRooms, 2, "the ceiling is visible from outside");
});

test("one address cannot create rooms past its window, and the window reopens", async (t) => {
  let clock = 1_000_000;
  const { url } = await start(t, { createLimit: 2, createWindowMs: 1000, now: () => clock });

  assert.equal((await postRoom(url)).status, 201);
  assert.equal((await postRoom(url)).status, 201);

  const refused = await postRoom(url);
  assert.equal(refused.status, 429);
  const body = await refused.json();
  assert.equal(body.error, "rate_limited");
  assert.ok(body.retryAfterMs > 0);
  assert.ok(Number(refused.headers.get("retry-after")) >= 1);

  clock += 1001;
  assert.equal((await postRoom(url)).status, 201, "after the window the address may create again");
});

test("a spoofed X-Forwarded-For cannot escape the limiter without a trusted proxy", async (t) => {
  const { url } = await start(t, { createLimit: 1, createWindowMs: 60_000 });

  assert.equal((await postRoom(url, { "x-forwarded-for": "203.0.113.7" })).status, 201);
  assert.equal((await postRoom(url, { "x-forwarded-for": "203.0.113.8" })).status, 429);
});

test("behind a trusted proxy the forwarded address is the key", async (t) => {
  const { url } = await start(t, { createLimit: 1, createWindowMs: 60_000, trustProxy: true });

  assert.equal((await postRoom(url, { "x-forwarded-for": "203.0.113.7" })).status, 201);
  assert.equal((await postRoom(url, { "x-forwarded-for": "203.0.113.8" })).status, 201);
  assert.equal((await postRoom(url, { "x-forwarded-for": "203.0.113.7, 10.0.0.1" })).status, 429);
});

test("a signed-in socket attributes the player to its account, and the snapshot hides it", async (t) => {
  const { url, wsUrl, server } = await start(t, {
    verifySession: async ({ cookie }) => (
      cookie === "better-auth.session_token=good" ? { id: "user-1", name: "Joe" } : null
    ),
  });
  const code = await newRoomCode(url);

  const player = client(`${wsUrl}/r/${code}`, { headers: { cookie: "better-auth.session_token=good" } });
  await player.next("ready");
  player.send({ t: "join", name: "joe" });
  await player.next("welcome");

  assert.equal(server.rooms.get(code).room.players[0].userId, "user-1");
  const snapshot = await (await fetch(`${url}/rooms/${code}`)).json();
  assert.equal(JSON.stringify(snapshot).includes("user-1"), false, "an account id never crosses the wire");
});

test("a guest socket stays unattributed", async (t) => {
  const { url, wsUrl, server } = await start(t, {
    verifySession: async ({ cookie }) => (cookie ? { id: "user-1", name: "Joe" } : null),
  });
  const code = await newRoomCode(url);

  const player = client(`${wsUrl}/r/${code}`);
  await player.next("ready");
  player.send({ t: "join", name: "guest" });
  await player.next("welcome");

  assert.equal(server.rooms.get(code).room.players[0].userId, null);
});

test("signing in before a reconnect attributes the resumed player", async (t) => {
  const { url, wsUrl, server } = await start(t, {
    verifySession: async ({ cookie }) => (
      cookie === "better-auth.session_token=good" ? { id: "user-1", name: "Joe" } : null
    ),
  });
  const code = await newRoomCode(url);

  const guest = client(`${wsUrl}/r/${code}`);
  await guest.next("ready");
  guest.send({ t: "join", name: "joe" });
  const welcome = await guest.next("welcome");
  guest.close();

  const resumed = client(`${wsUrl}/r/${code}`, { headers: { cookie: "better-auth.session_token=good" } });
  await resumed.next("ready");
  resumed.send({ t: "hello", playerId: welcome.player.id, token: welcome.player.token });
  await resumed.next("welcome");

  assert.equal(server.rooms.get(code).room.players[0].userId, "user-1");
});


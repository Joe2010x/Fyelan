const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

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

test("a game id is read from the create-room link, and malformed values are ignored", () => {
  assert.equal(room.parseRoomGame("?game=battleship"), "battleship");
  assert.equal(room.parseRoomGame("game=connect4"), "connect4");
  assert.equal(room.parseRoomGame("?game=battleship&x=1"), "battleship");
  assert.equal(room.parseRoomGame("?x=1&game=battleship"), "battleship");
  assert.equal(room.parseRoomGame("?game=battleship%2F.."), null, "a path is not a game id");
  assert.equal(room.parseRoomGame("?game=../etc/passwd"), null);
  assert.equal(room.parseRoomGame("?game="), null);
  assert.equal(room.parseRoomGame("?other=battleship"), null);
  assert.equal(room.parseRoomGame(""), null);
  assert.equal(room.parseRoomGame(undefined), null);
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

test("the board url points at the runtime, with or without the filter", () => {
  assert.equal(
    room.boardUrl("https://play.fyelan.com", "AB12c", "https://fyelan.com"),
    "https://play.fyelan.com/rooms/AB12c/board",
  );
  assert.equal(
    room.boardUrl(null, "AB12c", "https://fyelan.com", 2),
    "https://fyelan.com/rooms/AB12c/board?minMatches=2",
  );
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
test("the board response is read defensively, so a stale runtime cannot break the page", () => {
  const body = {
    code: "AB12c",
    matches: 3,
    players: [
      { playerId: "p1", name: "ann", wins: 2, played: 3, winRate: 2 / 3 },
      { playerId: "p2", name: "bob", wins: 1, played: 3, winRate: 1 / 3 },
    ],
  };
  assert.deepEqual(room.parseBoard(body), body);

  // Junk in one row must not lose the good rows beside it.
  const mixed = room.parseBoard({
    code: "AB12c",
    matches: 1,
    players: [
      { playerId: "p1", name: "ann" },
      null,
      "nonsense",
      { name: "no id" },
      { playerId: "p2" },
    ],
  });
  assert.equal(mixed.players.length, 1);
  assert.deepEqual(mixed.players[0], { playerId: "p1", name: "ann", wins: 0, played: 0, winRate: null });

  // Nothing at all is an empty board, never a crash: the page fetches before it knows anything.
  assert.deepEqual(room.parseBoard(null), { code: null, matches: 0, players: [] });
  assert.deepEqual(room.parseBoard({ matches: "NaN", players: "no" }), {
    code: null,
    matches: 0,
    players: [],
  });
});

test("a win rate is shown as a whole percentage, and an unknown one as a dash", () => {
  assert.equal(room.formatRate(1), "100%");
  assert.equal(room.formatRate(0), "0%");
  assert.equal(room.formatRate(2 / 3), "67%");
  assert.equal(room.formatRate(0.125), "13%");
  assert.equal(room.formatRate(null), "—", "unknown is not zero");
  assert.equal(room.formatRate(undefined), "—");
  assert.equal(room.formatRate(Number.NaN), "—");
  assert.equal(room.formatRate("0.5"), "—", "a string is not a rate");
});

test("the gomoku status projection describes turn, colour and result", () => {
  const snap = (match) => ({ gameId: "gomoku", match });
  assert.equal(room.gomokuStatus({ match: null }), null);
  assert.equal(room.gomokuStatus({ match: { gameId: "mastermind" } }), null, "mastermind is not gomoku");

  assert.deepEqual(
    room.gomokuStatus(snap({ gameId: "gomoku", phase: "playing", turn: 1, yourColor: 1 })),
    { key: "room.gomokuYourTurn" },
  );
  assert.deepEqual(
    room.gomokuStatus(snap({ gameId: "gomoku", phase: "playing", turn: 2, yourColor: 1 })),
    { key: "room.gomokuWaitTurn" },
  );
  assert.deepEqual(
    room.gomokuStatus(snap({ gameId: "gomoku", phase: "playing", turn: 1, yourColor: 0 })),
    { key: "room.gomokuSpectator" },
  );
  assert.deepEqual(
    room.gomokuStatus(snap({ gameId: "gomoku", phase: "finished", winnerColor: 1, yourColor: 1 })),
    { key: "room.gomokuWin" },
  );
  assert.deepEqual(
    room.gomokuStatus(snap({ gameId: "gomoku", phase: "finished", winnerColor: 2, yourColor: 1 })),
    { key: "room.gomokuLose" },
  );
  assert.deepEqual(
    room.gomokuStatus(snap({ gameId: "gomoku", phase: "finished", winnerColor: 0, yourColor: 1 })),
    { key: "room.gomokuDraw" },
  );
});

test("the connect4 status projection describes turn, colour and result", () => {
  const snap = (match) => ({ gameId: "connect4", match });
  assert.equal(room.connect4Status({ match: null }), null);
  assert.equal(room.connect4Status({ match: { gameId: "gomoku" } }), null, "gomoku is not connect4");

  assert.deepEqual(
    room.connect4Status(snap({ gameId: "connect4", phase: "playing", turn: 1, yourColor: 1 })),
    { key: "room.connect4YourTurn" },
  );
  assert.deepEqual(
    room.connect4Status(snap({ gameId: "connect4", phase: "playing", turn: 2, yourColor: 1 })),
    { key: "room.connect4WaitTurn" },
  );
  assert.deepEqual(
    room.connect4Status(snap({ gameId: "connect4", phase: "playing", turn: 1, yourColor: 0 })),
    { key: "room.connect4Spectator" },
  );
  assert.deepEqual(
    room.connect4Status(snap({ gameId: "connect4", phase: "finished", winnerColor: 1, yourColor: 1 })),
    { key: "room.connect4Win" },
  );
  assert.deepEqual(
    room.connect4Status(snap({ gameId: "connect4", phase: "finished", winnerColor: 2, yourColor: 1 })),
    { key: "room.connect4Lose" },
  );
  assert.deepEqual(
    room.connect4Status(snap({ gameId: "connect4", phase: "finished", winnerColor: 0, yourColor: 1 })),
    { key: "room.connect4Draw" },
  );
});

test("a connect4 seat names one of four disc colours, and a spectator has none", () => {
  assert.equal(room.connect4ColorKey(1), "room.connect4YouAreRed");
  assert.equal(room.connect4ColorKey(2), "room.connect4YouAreYellow");
  assert.equal(room.connect4ColorKey(3), "room.connect4YouAreBlue");
  assert.equal(room.connect4ColorKey(4), "room.connect4YouAreGreen");
  assert.equal(room.connect4ColorKey(0), null, "colour 0 is a spectator");
  assert.equal(room.connect4ColorKey(undefined), null);
});

test("the connect4 grid falls back to 6x7 and both board games use the shared grid panel", () => {
  assert.deepEqual(room.connect4BoardSize({ rows: 7, cols: 8 }), { rows: 7, cols: 8 });
  assert.deepEqual(room.connect4BoardSize({}), { rows: 6, cols: 7 }, "an old snapshot falls back to 6x7");
  assert.deepEqual(room.connect4BoardSize(null), { rows: 6, cols: 7 });
  assert.equal(room.isGridGame({ gameId: "gomoku" }), true);
  assert.equal(room.isGridGame({ gameId: "connect4" }), true);
  assert.equal(room.isGridGame({ gameId: "mastermind" }), false);
  assert.equal(room.isGridGame(null), false);
});

test("the battleship status projection describes turn, win and spectator", () => {
  const snap = (match) => ({ gameId: "battleship", match });
  assert.equal(room.battleshipStatus({ match: null }), null);
  assert.equal(room.battleshipStatus({ match: { gameId: "connect4" } }), null, "connect4 is not battleship");

  assert.deepEqual(
    room.battleshipStatus(snap({ gameId: "battleship", phase: "playing", turn: "p1", yourId: "p1" })),
    { key: "room.battleshipYourTurn" },
  );
  assert.deepEqual(
    room.battleshipStatus(snap({ gameId: "battleship", phase: "playing", turn: "p2", yourId: "p1" })),
    { key: "room.battleshipWaitTurn" },
  );
  assert.deepEqual(
    room.battleshipStatus(snap({ gameId: "battleship", phase: "playing", turn: "p1", yourId: null })),
    { key: "room.battleshipSpectator" },
  );
  assert.deepEqual(
    room.battleshipStatus(snap({ gameId: "battleship", phase: "finished", winner: "p1", yourId: "p1" })),
    { key: "room.battleshipWin" },
  );
  assert.deepEqual(
    room.battleshipStatus(snap({ gameId: "battleship", phase: "finished", winner: "p1", yourId: "p2" })),
    { key: "room.battleshipLose" },
  );
  assert.deepEqual(
    room.battleshipStatus(snap({ gameId: "battleship", phase: "finished", winner: null, yourId: "p1" })),
    { key: "room.battleshipDraw" },
  );
});

test("the battleship board falls back to 10 and only battleship uses its panel", () => {
  assert.equal(room.battleshipBoardSize({ size: 12 }), 12);
  assert.equal(room.battleshipBoardSize({}), 10, "an old snapshot falls back to 10x10");
  assert.equal(room.battleshipBoardSize(null), 10);
  assert.equal(room.isBattleship({ gameId: "battleship" }), true);
  assert.equal(room.isBattleship({ gameId: "connect4" }), false);
  assert.equal(room.isBattleship(null), false);
});

test("a gomoku seat names one of four stone colours, and a spectator has none", () => {
  assert.equal(room.gomokuColorKey(1), "room.gomokuYouAreBlack");
  assert.equal(room.gomokuColorKey(2), "room.gomokuYouAreWhite");
  assert.equal(room.gomokuColorKey(3), "room.gomokuYouAreRed");
  assert.equal(room.gomokuColorKey(4), "room.gomokuYouAreBlue");
  assert.equal(room.gomokuColorKey(0), null, "colour 0 is a spectator");
  assert.equal(room.gomokuColorKey(undefined), null);
});

test("the gomoku grid comes from the match shape, not a fixed square", () => {
  assert.deepEqual(room.gomokuBoardSize({ rows: 17, cols: 23 }), { rows: 17, cols: 23 });
  assert.deepEqual(room.gomokuBoardSize({ rows: 15, cols: 15 }), { rows: 15, cols: 15 });
  assert.deepEqual(room.gomokuBoardSize({}), { rows: 15, cols: 15 }, "an old snapshot falls back to 15x15");
  assert.deepEqual(room.gomokuBoardSize(null), { rows: 15, cols: 15 });
});

test("only the host gets settings and a rematch, and only between matches", () => {
  const host = { id: "p1" };
  const guest = { id: "p2" };
  assert.deepEqual(room.hostControls(null), { settings: false, rematch: false });
  assert.deepEqual(
    room.hostControls({ hostId: "p1", you: null, phase: "waiting" }),
    { settings: false, rematch: false },
    "a spectator has no controls",
  );
  assert.deepEqual(
    room.hostControls({ hostId: "p1", you: guest, phase: "waiting" }),
    { settings: false, rematch: false },
  );
  assert.deepEqual(
    room.hostControls({ hostId: "p1", you: host, phase: "playing" }),
    { settings: false, rematch: false },
    "nothing changes while a match runs",
  );
  assert.deepEqual(room.hostControls({ hostId: "p1", you: host, phase: "finished" }), {
    settings: true,
    rematch: true,
  });
  assert.deepEqual(room.hostControls({ hostId: "p1", you: host, phase: "waiting" }), {
    settings: true,
    rematch: true,
  });
});

test("the heading keys name mastermind's own copy and every other game's catalogue title", () => {
  assert.deepEqual(room.gameHeadingKeys("mastermind"), { heading: "room.heading", lead: "room.lead" });
  assert.deepEqual(room.gameHeadingKeys(""), { heading: "room.heading", lead: "room.lead" });
  assert.deepEqual(room.gameHeadingKeys(undefined), { heading: "room.heading", lead: "room.lead" });
  assert.deepEqual(room.gameHeadingKeys("battleship"), {
    heading: "play.battleship.title",
    lead: "play.battleship.lead",
  });
  assert.deepEqual(room.gameHeadingKeys("connect4"), { heading: "play.connect4.title", lead: "play.connect4.lead" });
  assert.deepEqual(room.gameHeadingKeys("BATTLESHIP"), {
    heading: "play.battleship.title",
    lead: "play.battleship.lead",
  });
});

test("the room page asks the runtime which game a shared room link belongs to", () => {
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts", "room.js"), "utf8");
  assert.match(script, /function loadRoomGame\(/);
  assert.match(script, /await loadRoomGame\(code\)/, "boot asks before the socket is up");
});

test("a typed room code is normalised: trimmed, 5 chars, and anything else is refused", () => {
  assert.equal(room.normaliseRoomCode("ab12c"), "ab12c");
  assert.equal(room.normaliseRoomCode("  AB12C  "), "AB12C");
  assert.equal(room.normaliseRoomCode("AB12C"), "AB12C");
  assert.equal(room.normaliseRoomCode("aB1 2c"), "aB12c", "spaces inside the code are ignored");
  assert.equal(room.normaliseRoomCode("ab12"), null, "too short");
  assert.equal(room.normaliseRoomCode("ab12cd"), null, "too long");
  assert.equal(room.normaliseRoomCode("ab-12"), null, "a dash is not a room-code character");
  assert.equal(room.normaliseRoomCode("ab12c/"), null, "a path is not a code");
  assert.equal(room.normaliseRoomCode(""), null);
  assert.equal(room.normaliseRoomCode("   "), null);
  assert.equal(room.normaliseRoomCode(null), null);
  assert.equal(room.normaliseRoomCode(undefined), null);
});

test("the hub carries the game id to /r and the room page has a heading the script can retitle", () => {
  const root = path.join(__dirname, "..");
  const hub = fs.readFileSync(path.join(root, "scripts", "play-hub.js"), "utf8");
  assert.match(hub, /game\.host === "room"/, "the hub branches on room games");
  assert.match(hub, /\?game=/, "a room link carries the game id");

  const page = fs.readFileSync(path.join(root, "r", "index.html"), "utf8");
  assert.match(page, /id="room-heading"[^>]*data-i18n="room\.heading"/);
  assert.match(page, /id="room-lead"[^>]*data-i18n="room\.lead"/);

  const script = fs.readFileSync(path.join(root, "scripts", "room.js"), "utf8");
  assert.match(script, /body: JSON\.stringify\(requestedGame \? \{ gameId: requestedGame \} : \{\}\)/);
});


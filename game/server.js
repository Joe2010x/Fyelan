/**
 * The transport: one HTTP server and one WebSocket endpoint per room.
 *
 * This is the only file in `game/` that knows about sockets, timers and the clock (D6). It owns
 * nothing else: every rule lives in `room.js` / the game package, and every state change travels
 * through `room.tick()`, so the server stays a thin shell around a pure state machine.
 *
 *   GET  /healthz          liveness
 *   POST /rooms            create a room -> { code }
 *   GET  /rooms/<code>     public snapshot of a room (no tokens, no secret)
 *   GET  /rooms/<code>/board  the room's leaderboard: wins / played / win rate per player
 *   WS   /r/<code>         play
 */
const { createServer } = require("node:http");

const { WebSocketServer } = require("ws");

const registry = require("./registry.js");
const room = require("./room.js");
const { createStore } = require("./store.js");
const { createRng } = require("./rng.js");
const guards = require("./guards.js");
const { createSessionVerifier } = require("./session.js");

/** A client frame larger than this is refused by the protocol layer. */
const MAX_FRAME_BYTES = 2048;

/** Moves allowed per sliding window, per socket (the Vultre demo uses the same idea). */
const MOVES_PER_WINDOW = 5;
const MOVE_WINDOW_MS = 1000;

const CLOSE_TOO_LARGE = 1009;
const CLOSE_SUPERSEDED = 4001;
const CLOSE_ROOM_GONE = 4004;

/** The board is a read-only view of the match history, so it is capped like any other list. */
const BOARD_ROW_LIMIT = 50;
const BOARD_MIN_MATCHES = 1;

/**
 * `?minMatches=` is whatever the client typed. Anything that is not a positive whole number means
 * "no filter", which is the same answer as the default — a bad query string must not 500.
 */
function readMinMatches(raw) {
  if (raw === null || raw === undefined || raw === "") return BOARD_MIN_MATCHES;
  const value = Number(raw);
  if (!Number.isFinite(value)) return BOARD_MIN_MATCHES;
  const whole = Math.floor(value);
  return whole < BOARD_MIN_MATCHES ? BOARD_MIN_MATCHES : whole;
}

/** Origins allowed to open a socket, from `PUBLIC_ORIGIN` and `ALLOWED_ORIGINS`. */
function readAllowedOrigins(env = process.env) {
  const raw = [env.PUBLIC_ORIGIN, env.ALLOWED_ORIGINS].filter(Boolean).join(",");
  const origins = raw
    .split(",")
    .map((origin) => origin.trim().replace(/\/$/, ""))
    .filter(Boolean);
  if (origins.length > 0) return origins;

  // Local development defaults: `wrangler dev` and `vite`, plus the two loopback spellings.
  return ["http://localhost:8787", "http://127.0.0.1:8787", "http://localhost:5173"];
}

/**
 * A browser sends `Origin`; a bot or a test client may send nothing at all, and CORS could never
 * have protected it anyway. So: no header means allow, a header means it must be on the list.
 *
 * The list is about *where the pages are served from*, not where the runtime lives: a room page on
 * `https://fyelan.com` sends `Origin: https://fyelan.com` when it opens a socket to
 * `wss://play.fyelan.com` and fetches `/catalogue`. Setting only `PUBLIC_ORIGIN` to the runtime's
 * own host therefore rejects every real browser — list the site origins too.
 */
function originAllowed(origin, allowed) {
  if (origin === undefined || origin === null || origin === "") return true;
  return allowed.includes(String(origin).replace(/\/$/, ""));
}

function json(res, status, body, headers = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

function readBody(req, limit = 8192) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function refuseUpgrade(socket, status, reason) {
  socket.write(`HTTP/1.1 ${status} ${reason}\r\nconnection: close\r\n\r\n`);
  socket.destroy();
}

/**
 * `req.url` is attacker-controlled and `new URL()` throws on some of it: a request for
 * `//%2e%2e%2f%2eenv` (an encoded `../.env` probe, which scanners send within minutes of a port
 * opening) raises `ERR_INVALID_URL`. Unhandled in a request handler that is a remote crash for the
 * whole process, so parsing returns null and the caller answers 400 (P29).
 */
function safeUrl(rawUrl, base = "http://localhost") {
  try {
    return new URL(rawUrl, base);
  } catch {
    return null;
  }
}

/**
 * Everything is injected: the catalogue, the clock, the randomness and the timers. Tests start a
 * dozen servers in a second and never wait for a real grace window.
 */
function createGameServer({
  games,
  allowedOrigins = readAllowedOrigins(),
  tickMs = 1000,
  heartbeatMs = 15_000,
  now = () => Date.now(),
  rng = createRng(Date.now()),
  store = null,
  maxRooms = guards.DEFAULT_MAX_ROOMS,
  createLimit = guards.DEFAULT_CREATE_LIMIT,
  createWindowMs = guards.DEFAULT_CREATE_WINDOW_MS,
  trustProxy = false,
  verifySession = null,
} = {}) {
  const catalogue = games ?? registry.loadCatalogue().games;
  const rooms = new Map();
  const connections = new Map();
  const lastSaved = new Map();
  let connectionSeq = 0;
  const startedAt = now();
  const createLimiter = guards.createWindowLimiter({ limit: createLimit, windowMs: createWindowMs });

  function gameById(gameId) {
    return catalogue.find((game) => game.manifest.id === gameId) ?? null;
  }

  function newRoom(gameId = "mastermind") {
    if (rooms.size >= maxRooms) {
      return { error: { code: "room_capacity", message: `the runtime holds ${maxRooms} rooms already` } };
    }
    const game = gameById(gameId);
    if (!game) return { error: { code: "unknown_game", message: `no game called ${gameId}` } };

    let code = "";
    do {
      code = room.generateRoomCode(rng);
    } while (rooms.has(code));

    rooms.set(code, { game, room: room.createRoom({ game, code, now: now() }) });
    return { code };
  }

  function send(ws, message) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
  }

  function sendError(ws, code, message) {
    send(ws, { t: "error", code, message });
  }

  /** Each client gets its own snapshot because `you` differs; the version is shared. */
  function broadcast(code, extra = {}) {
    const entry = rooms.get(code);
    if (!entry) return;

    for (const session of connections.values()) {
      if (session.roomCode !== code || !session.playerId) continue;
      const view = room.snapshot(entry.room, { game: entry.game, viewerId: session.playerId });
      send(session.ws, { t: "state", version: entry.room.version, snapshot: view, ...extra });
    }
  }

  function closeRoom(code, reason) {
    for (const [id, session] of connections) {
      if (session.roomCode !== code) continue;
      sendError(session.ws, reason, "this room is gone");
      session.ws.close(CLOSE_ROOM_GONE, reason);
      connections.delete(id);
    }
    rooms.delete(code);
    lastSaved.delete(code);
    if (store) store.deleteRoom(code);
  }

  /**
   * Everything that has to survive a restart is written here, and only here: the room snapshot
   * when its version moved, and any match that just finished. `recordMatch` is idempotent, so a
   * replayed event or a restored snapshot cannot double-count.
   */
  function persist(code, entry, events) {
    if (!store) return;
    const at = now();

    for (const event of events) {
      if (event.type !== "match_finished") continue;
      const summary = entry.room.history[entry.room.history.length - 1];
      if (summary) {
        store.recordMatch(
          {
            id: `${code}-${summary.index}`,
            roomCode: code,
            gameId: entry.game.manifest.id,
            index: summary.index,
            startedAt: summary.startedAt ?? entry.room.createdAt,
            finishedAt: summary.finishedAt ?? at,
            winnerId: summary.winner,
            finishReason: summary.finishReason,
            secret: summary.secret,
          },
          summary.players,
          at,
        );
      }
      break;
    }

    if (lastSaved.get(code) !== entry.room.version) {
      store.saveRoom(code, entry.game.manifest.id, entry.room, at);
      lastSaved.set(code, entry.room.version);
    }
  }

  /** Persist, then tell everyone. Every mutating handler goes through this. */
  function commit(code, entry, events) {
    persist(code, entry, events);
    broadcast(code, { events });
  }

  /** The single scheduler: rooms only move forward here, once per `tickMs`. */
  function tickRooms() {
    const at = now();
    for (const [code, entry] of rooms) {
      const result = room.tick(entry.room, entry.game, at, rng);
      entry.room = result.room;
      // Idle timers change the room without emitting an event, so persist on every tick; the
      // version check keeps it to one write per actual change.
      persist(code, entry, result.events);
      if (result.events.length > 0) broadcast(code, { events: result.events });
      if (result.dropped) closeRoom(code, "room_expired");
    }
  }

  /** Rebuild the room map from the database. Called once, before the timers start. */
  function restoreRooms() {
    if (!store) return 0;
    let restored = 0;
    for (const saved of store.listRooms()) {
      const game = gameById(saved.gameId);
      if (!game) {
        console.warn(`room ${saved.code} was saved for an unknown game "${saved.gameId}", skipping`);
        continue;
      }
      rooms.set(saved.code, { game, room: saved.state });
      lastSaved.set(saved.code, saved.state.version);
      restored += 1;
    }
    return restored;
  }

  function welcome(session, player, extra = {}) {
    const entry = rooms.get(session.roomCode);
    send(session.ws, {
      t: "welcome",
      player,
      snapshot: room.snapshot(entry.room, { game: entry.game, viewerId: player.id }),
      ...extra,
    });
  }

  function handleJoin(session, message) {
    if (session.playerId) return sendError(session.ws, "already_joined", "this socket is already a player");

    const entry = rooms.get(session.roomCode);
    const result = room.join(entry.room, {
      game: entry.game,
      name: message.name,
      connectionId: session.id,
      userId: session.userId,
      now: now(),
      rng,
    });
    if (result.error) return sendError(session.ws, result.error.code, result.error.message);

    entry.room = result.room;
    session.playerId = result.player.id;
    welcome(session, { id: result.player.id, name: result.player.name, token: result.player.token });
    commit(session.roomCode, entry, result.events);
  }

  function handleHello(session, message) {
    if (session.playerId) return sendError(session.ws, "already_joined", "this socket is already a player");

    const entry = rooms.get(session.roomCode);
    const result = room.connect(entry.room, {
      game: entry.game,
      playerId: message.playerId,
      token: message.token,
      connectionId: session.id,
      userId: session.userId,
      now: now(),
    });
    if (result.error) return sendError(session.ws, result.error.code, result.error.message);

    entry.room = result.room;
    session.playerId = message.playerId;

    for (const supersededId of result.superseded) {
      const old = connections.get(supersededId);
      if (!old) continue;
      sendError(old.ws, "superseded", "this player connected from somewhere else");
      old.ws.close(CLOSE_SUPERSEDED, "superseded");
      connections.delete(supersededId);
    }

    welcome(session, { id: message.playerId });
    commit(session.roomCode, entry, result.events);
  }

  function handleGuess(session, message) {
    if (!session.playerId) return sendError(session.ws, "not_joined", "join the room first");

    const at = now();
    session.moves = session.moves.filter((stamp) => at - stamp < MOVE_WINDOW_MS);
    if (session.moves.length >= MOVES_PER_WINDOW) {
      return sendError(session.ws, "rate_limited", "slow down a little");
    }
    session.moves.push(at);

    const entry = rooms.get(session.roomCode);
    const result = room.submitMove(entry.room, {
      game: entry.game,
      playerId: session.playerId,
      move: message.move,
      now: at,
    });
    if (result.error) return sendError(session.ws, result.error.code, result.error.message);

    entry.room = result.room;
    commit(session.roomCode, entry, result.events);
  }

  /** Host-only settings change (`{ t: "settings", config: { shape, win } }`), between matches. */
  function handleSettings(session, message) {
    if (!session.playerId) return sendError(session.ws, "not_joined", "join the room first");

    const entry = rooms.get(session.roomCode);
    const result = room.updateConfig(entry.room, {
      game: entry.game,
      playerId: session.playerId,
      patch: message.config,
    });
    if (result.error) return sendError(session.ws, result.error.code, result.error.message);

    entry.room = result.room;
    commit(session.roomCode, entry, result.events);
  }

  /** Host-only `{ t: "rematch" }`: deal the next match now instead of waiting out the pause. */
  function handleRematch(session) {
    if (!session.playerId) return sendError(session.ws, "not_joined", "join the room first");

    const entry = rooms.get(session.roomCode);
    const result = room.rematch(entry.room, {
      game: entry.game,
      playerId: session.playerId,
      now: now(),
      rng,
    });
    if (result.error) return sendError(session.ws, result.error.code, result.error.message);

    entry.room = result.room;
    commit(session.roomCode, entry, result.events);
  }

  function handleLeave(session) {
    if (!session.playerId) return;

    const entry = rooms.get(session.roomCode);
    const result = room.leave(entry.room, { game: entry.game, playerId: session.playerId, now: now() });
    entry.room = result.room;
    session.playerId = null;
    session.moves = [];

    send(session.ws, { t: "left" });
    commit(session.roomCode, entry, result.events);
  }

  function handleMessage(session, raw) {
    try {
      dispatch(session, raw);
    } catch (error) {
      // A bad frame loses that socket, not every room in the process (P29).
      console.error(`frame failed: ${error && error.message}`);
      sendError(session.ws, "internal_error", "that frame could not be handled");
    }
  }

  function dispatch(session, raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return sendError(session.ws, "bad_frame", "that frame is not JSON");
    }
    if (!message || typeof message.t !== "string") {
      return sendError(session.ws, "bad_frame", "frames need a string `t`");
    }

    switch (message.t) {
      case "join":
        return handleJoin(session, message);
      case "hello":
        return handleHello(session, message);
      case "guess":
        return handleGuess(session, message);
      case "settings":
        return handleSettings(session, message);
      case "rematch":
        return handleRematch(session);
      case "leave":
        return handleLeave(session);
      case "ping":
        return send(session.ws, { t: "pong", seq: message.seq ?? null });
      default:
        return sendError(session.ws, "unknown_type", `unknown frame type ${message.t}`);
    }
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });

  const http = createServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      // One bad request must never take every room down (P29).
      console.error(`request failed: ${error && error.message}`);
      if (res.headersSent) res.destroy();
      else json(res, 500, { error: "internal error" });
    });
  });

  async function handleRequest(req, res) {
    const origin = req.headers.origin;
    const allowed = originAllowed(origin, allowedOrigins);
    const cors =
      allowed && origin
        ? {
            "access-control-allow-origin": origin,
            "access-control-allow-methods": "GET, POST, OPTIONS",
            "access-control-allow-headers": "content-type",
            vary: "origin",
          }
        : {};

    if (!allowed) return json(res, 403, { error: "origin not allowed" });

    const url = safeUrl(req.url, `http://${req.headers.host ?? "localhost"}`);
    if (!url) return json(res, 400, { error: "bad request" }, cors);

    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      return res.end();
    }

    if (req.method === "GET" && url.pathname === "/healthz") {
      return json(
        res,
        200,
        { ok: true, rooms: rooms.size, maxRooms, connections: connections.size, uptimeMs: now() - startedAt },
        cors,
      );
    }

    if (req.method === "POST" && url.pathname === "/rooms") {
      let body = {};
      try {
        const raw = await readBody(req);
        body = raw.length === 0 ? {} : JSON.parse(raw);
      } catch {
        return json(res, 400, { error: "body must be JSON" }, cors);
      }

      // M1-4: the hard ceiling first (cheap), then the per-address window. A refused creation never
      // consumes the caller's budget, so hitting the ceiling cannot lock anyone out afterwards.
      if (rooms.size >= maxRooms) {
        return json(res, 503, { error: "room_capacity", maxRooms }, cors);
      }
      const verdict = createLimiter.check(guards.clientAddress(req, { trustProxy }), now());
      if (!verdict.ok) {
        return json(
          res,
          429,
          { error: "rate_limited", retryAfterMs: verdict.retryAfterMs },
          { ...cors, "retry-after": String(Math.max(1, Math.ceil(verdict.retryAfterMs / 1000))) },
        );
      }

      const created = newRoom(body.gameId);
      if (created.error) {
        const status = created.error.code === "room_capacity" ? 503 : 400;
        return json(res, status, created.error, cors);
      }
      return json(res, 201, { code: created.code }, cors);
    }

    const roomPath = /^\/rooms\/([0-9A-Za-z]{5})$/.exec(url.pathname);
    if (req.method === "GET" && roomPath) {
      const entry = rooms.get(roomPath[1]);
      if (!entry) return json(res, 404, { error: "no such room" }, cors);
      return json(res, 200, room.snapshot(entry.room, { game: entry.game }), cors);
    }

    // The leaderboard is a projection of the finished-match history, never of the room state: it
    // is read-only, it does not touch `persist()`, and the room code is the capability (exactly
    // like the WebSocket). Without a database (`npm run game`, the CI container) it is empty
    // rather than an error, because nothing has been written down to show.
    const boardPath = /^\/rooms\/([0-9A-Za-z]{5})\/board$/.exec(url.pathname);
    if (req.method === "GET" && boardPath) {
      const code = boardPath[1];
      if (!rooms.has(code)) return json(res, 404, { error: "no such room" }, cors);

      const minMatches = readMinMatches(url.searchParams.get("minMatches"));
      return json(
        res,
        200,
        {
          code,
          matches: store ? store.roomMatchCount(code) : 0,
          players: store
            ? store.roomLeaderboard(code, { minMatches, limit: BOARD_ROW_LIMIT })
            : [],
        },
        cors,
      );
    }

    // The UI description ({ palette, feedback, slots }) lives in the game package, which is not
    // served as a static asset, so the room page reads it from here instead of duplicating it.
    if (req.method === "GET" && url.pathname === "/catalogue") {
      return json(
        res,
        200,
        {
          games: catalogue.map((game) => ({
            id: game.manifest.id,
            name: game.manifest.name,
            summary: game.manifest.summary,
            players: game.manifest.players,
            config: game.manifest.config,
            limits: game.manifest.limits,
            // Optional engine hook: the choices a host may pick from (gomoku's shapes and win
            // lengths). Games without settings answer null and the page shows no picker.
            options: typeof game.engine.options === "function" ? game.engine.options() : null,
            ui: game.ui,
          })),
        },
        cors,
      );
    }

    return json(res, 404, { error: "not found" }, cors);
  }

  http.on("upgrade", (req, socket, head) => {
    upgrade(req, socket, head).catch(() => {
      refuseUpgrade(socket, 500, "Internal Server Error");
    });
  });

  async function upgrade(req, socket, head) {
    const url = safeUrl(req.url);
    if (!url) return refuseUpgrade(socket, 400, "Bad Request");

    const match = /^\/r\/([0-9A-Za-z]{5})$/.exec(url.pathname);
    if (!match) return refuseUpgrade(socket, 404, "Not Found");
    if (!rooms.has(match[1])) return refuseUpgrade(socket, 404, "Not Found");
    if (!originAllowed(req.headers.origin, allowedOrigins)) return refuseUpgrade(socket, 403, "Forbidden");

    // M1-5: who is this socket? One verify per connection, not per frame; any failure is a guest, so
    // the runtime keeps working when the auth service is down.
    let user = null;
    if (verifySession) {
      try {
        user = await verifySession({ cookie: req.headers.cookie, authorization: req.headers.authorization });
      } catch {
        user = null;
      }
    }
    if (socket.destroyed) return;

    const code = match[1];
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req, { code, user });
    });
  }

  wss.on("connection", (ws, req, context) => {
    connectionSeq += 1;
    const session = {
      id: `c${connectionSeq}`,
      ws,
      roomCode: context.code,
      // M1-5: the verified account for this socket, or null for a guest. It never reaches a snapshot.
      userId: context.user ? context.user.id : null,
      playerId: null,
      moves: [],
    };
    connections.set(session.id, session);

    ws.isAlive = true;
    ws.on("pong", () => {
      ws.isAlive = true;
    });

    // `ws` emits `error` for a frame larger than maxPayload and then closes with 1009. Without a
    // listener that becomes an uncaught exception and would take the runtime down, so a
    // misbehaving client must never be able to do more than lose its own socket.
    ws.on("error", () => {});

    ws.on("message", (data) => {
      if (data.length > MAX_FRAME_BYTES) {
        ws.close(CLOSE_TOO_LARGE, "frame too large");
        return;
      }
      handleMessage(session, data.toString("utf8"));
    });

    ws.on("close", () => {
      connections.delete(session.id);
      const entry = rooms.get(session.roomCode);
      if (!entry) return;
      const result = room.disconnect(entry.room, { connectionId: session.id, now: now() });
      entry.room = result.room;
      if (result.events.length > 0) commit(session.roomCode, entry, result.events);
    });

    send(ws, { t: "ready", roomCode: session.roomCode, connectionId: session.id });
  });

  let tickTimer = null;
  let heartbeatTimer = null;

  function listen(port = Number(process.env.PORT ?? 0), host = process.env.HOST ?? "0.0.0.0") {
    return new Promise((resolve, reject) => {
      http.once("error", reject);
      http.listen(port, host, () => {
        http.removeListener("error", reject);
        const restored = restoreRooms();
        tickTimer = setInterval(tickRooms, tickMs);
        tickTimer.unref?.();
        heartbeatTimer = setInterval(() => {
          for (const socket of wss.clients) {
            if (socket.isAlive === false) {
              socket.terminate();
              continue;
            }
            socket.isAlive = false;
            socket.ping();
          }
        }, heartbeatMs);
        heartbeatTimer.unref?.();
        const address = http.address();
        resolve({ port: address.port, url: `http://127.0.0.1:${address.port}`, restored });
      });
    });
  }

  let closing = false;

  async function close() {
    if (closing) return;
    closing = true;
    clearInterval(tickTimer);
    clearInterval(heartbeatTimer);
    for (const session of connections.values()) session.ws.terminate();
    for (const socket of wss.clients) socket.terminate();
    await new Promise((resolve) => wss.close(() => resolve()));
    await new Promise((resolve) => http.close(() => resolve()));

    // A graceful stop should not lose the last few hundred milliseconds of play.
    if (store) {
      for (const [code, entry] of rooms) persist(code, entry, []);
      store.close();
    }
  }

  return { http, wss, rooms, connections, listen, close, newRoom, restoreRooms, games: catalogue };
}

if (require.main === module) {
  const { games, broken } = registry.loadCatalogue();
  for (const entry of broken) console.warn(`skipping games/${entry.id}: ${entry.message}`);

  // No DATABASE_URL means play-only: rooms live in memory and vanish on restart. That is what the
  // container smoke test in CI uses, and what a plain `npm run game` gets.
  const store = process.env.DATABASE_URL ? createStore() : null;
  // M1-4 limits. Caddy is the only entry point, so it sets X-Forwarded-For; TRUST_PROXY=1 tells the
  // limiter to believe it. Local `npm run game` has no proxy, so the socket address is the key.
  const maxRooms = guards.readNonNegativeInt(process.env.MAX_ROOMS, guards.DEFAULT_MAX_ROOMS);
  const createLimit = guards.readNonNegativeInt(process.env.ROOM_CREATE_LIMIT, guards.DEFAULT_CREATE_LIMIT);
  const createWindowMs = guards.readNonNegativeInt(process.env.ROOM_CREATE_WINDOW_MS, guards.DEFAULT_CREATE_WINDOW_MS);
  const trustProxy = process.env.TRUST_PROXY === "1" || process.env.TRUST_PROXY === "true";
  // M1-5: the runtime asks the site who a socket is. Without SESSION_VERIFY_URL every player is a
  // guest, which is exactly the old behaviour.
  const verifier = createSessionVerifier();
  const server = createGameServer({
    games,
    store,
    maxRooms,
    createLimit,
    createWindowMs,
    trustProxy,
    verifySession: verifier.verify,
  });
  // Local default is 8123 — the port `.dev.vars` advertises as PLAY_URL — so `npm run game` and the
  // page agree out of the box. The container sets PORT=8080, which overrides this.
  server.listen(Number(process.env.PORT ?? 8123)).then(({ port, restored }) => {
    console.log(`fyelan game runtime listening on http://127.0.0.1:${port}`);
    console.log(`games: ${games.map((game) => game.manifest.id).join(", ") || "none"}`);
    if (store) console.log(`persistence: ${store.path} (${restored} room(s) restored)`);
    else console.log("persistence: off (set DATABASE_URL to keep rooms across restarts)");
    console.log(
      `limits: maxRooms=${maxRooms} create=${createLimit}/${Math.round(createWindowMs / 1000)}s per ${trustProxy ? "forwarded" : "socket"} address`,
    );
    console.log(`identity: ${verifier.configured ? "verified through SESSION_VERIFY_URL" : "off (guests only)"}`);
    console.log("POST /rooms to create a room, then connect a WebSocket to /r/<code>");
  });
}

module.exports = {
  MAX_FRAME_BYTES,
  MOVES_PER_WINDOW,
  MOVE_WINDOW_MS,
  BOARD_ROW_LIMIT,
  BOARD_MIN_MATCHES,
  CLOSE_SUPERSEDED,
  CLOSE_ROOM_GONE,
  readAllowedOrigins,
  readMinMatches,
  originAllowed,
  createGameServer,
};



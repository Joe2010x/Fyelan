/**
 * The room: players, presence, and the schedule that starts and ends matches.
 *
 * Everything here is a pure function returning `{ room, events }` (or `{ error }`). The room
 * object stays JSON-serialisable on purpose — it is what gets snapshotted to `DATABASE_URL`
 * (D12) — so the loaded game package is passed in as `game` instead of being stored on it.
 *
 * Time and randomness are injected (D6); the transport owns sockets and only passes opaque
 * `connectionId` strings, so a reconnect can be simulated in a test.
 */
const {
  GRACE_SECONDS,
  ROOM_TTL_SECONDS,
  isOnline,
  presentPlayers,
  isPastGrace,
  earliestJoinedOnline,
  anyoneOnline,
  nextIdleSince,
  isRoomExpired,
} = require("./presence.js");

/** 32 characters: the digits and capital letters that are not easily confused. */
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const CODE_LENGTH = 5;

const NAME_MAX = 10;
const NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,9}$/u;

/** How many finished matches the room keeps in its own history. */
const HISTORY_LIMIT = 20;

function fail(code, message) {
  return { error: { code, message } };
}

function generateRoomCode(rng) {
  let code = "";
  for (let index = 0; index < CODE_LENGTH; index += 1) {
    code += CODE_ALPHABET[Math.floor(rng() * CODE_ALPHABET.length)];
  }
  return code;
}

function createToken(rng) {
  let token = "";
  for (let index = 0; index < 32; index += 1) {
    token += "0123456789abcdef"[Math.floor(rng() * 16)];
  }
  return token;
}

/** Trim, collapse spaces, and refuse anything that is not 1–10 name characters. */
function sanitiseName(raw) {
  if (typeof raw !== "string") return null;
  const name = raw.trim().replace(/\s+/g, " ");
  if (name.length === 0 || name.length > NAME_MAX) return null;
  if (!NAME_PATTERN.test(name)) return null;
  return name;
}

/**
 * `joe` → `joe1` → `joe2`, truncating the base so the result still fits in NAME_MAX.
 * Names of players who left are reusable; the token, not the name, is the identity.
 */
function uniqueName(players, wanted) {
  const taken = new Set(presentPlayers(players).map((player) => player.name.toLowerCase()));
  if (!taken.has(wanted.toLowerCase())) return wanted;

  for (let suffix = 1; suffix < 1000; suffix += 1) {
    const text = String(suffix);
    const base = wanted.slice(0, NAME_MAX - text.length).trimEnd();
    const candidate = `${base}${text}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return null;
}

function createRoom({ game, code, now }) {
  if (typeof code !== "string" || !new RegExp(`^[0-9A-Za-z]{${CODE_LENGTH}}$`).test(code)) {
    throw new Error(`a room code is ${CODE_LENGTH} letters or digits`);
  }
  return {
    code,
    gameId: game.manifest.id,
    mode: "race",
    createdAt: now,
    players: [],
    playerSeq: 0,
    hostId: null,
    match: null,
    matchIndex: 0,
    nextMatchAt: null,
    history: [],
    idleSince: now,
    minPlayers: game.manifest.players.min,
    maxPlayers: game.manifest.players.max,
    // The room's own copy of the game settings, so a host can change the board between matches
    // without touching the package. JSON only (D12) and seeded from the manifest.
    config: { ...game.manifest.config },
    version: 1,
  };
}

function findPlayer(room, playerId) {
  return room.players.find((player) => player.id === playerId) ?? null;
}

function findPlayerByConnection(room, connectionId) {
  if (!connectionId) return null;
  return room.players.find((player) => player.connectionId === connectionId) ?? null;
}

/**
 * Add a player. Returns the token once — it is the only proof of identity the client gets, and
 * it is what makes a reconnect a resume instead of a new player (D8).
 */
function join(room, { game, name, connectionId = null, userId = null, now, rng }) {
  if (presentPlayers(room.players).length >= room.maxPlayers) {
    return fail("room_full", `this room already has ${room.maxPlayers} players`);
  }
  const cleaned = sanitiseName(name);
  if (!cleaned) return fail("bad_name", `a name is 1–${NAME_MAX} letters, digits, spaces, . _ or -`);

  const assigned = uniqueName(room.players, cleaned);
  if (!assigned) return fail("bad_name", "no free name left in this room");

  const next = structuredClone(room);
  next.playerSeq += 1;
  const player = {
    id: `${next.code}p${next.playerSeq}`,
    token: createToken(rng),
    name: assigned,
    joinedAt: now,
    presence: "online",
    disconnectedAt: null,
    connectionId,
    // M1-5: the account this player signed in as, when the runtime could verify one. It is never
    // projected by `snapshot()`; it only travels into `match_players.user_id`.
    userId: userId ?? null,
    wins: 0,
  };
  next.players.push(player);
  if (next.hostId === null) next.hostId = player.id;
  next.idleSince = nextIdleSince(next.idleSince, next.players, now);

  const events = [{ type: "player_joined", playerId: player.id, name: player.name }];
  if (next.match && !game.engine.isFinished(next.match.state)) {
    const enlisted = game.engine.enlist(next.match.state, player.id);
    next.match.state = enlisted.state;
    events.push(...enlisted.events);
  }

  next.version += 1;
  return { room: next, player: { id: player.id, name: player.name, token: player.token }, events };
}

/**
 * Resume an existing player with its token. A second connection with the same token wins, and
 * the older one is handed back in `superseded` so the transport can close it.
 */
function connect(room, { game, playerId, token, connectionId, userId = null, now }) {
  const player = findPlayer(room, playerId);
  if (!player) return fail("unknown_player", "there is no such player in this room");
  if (typeof token !== "string" || token !== player.token) {
    return fail("bad_token", "that token does not belong to this player");
  }
  if (player.presence === "left") {
    return fail("player_gone", "this player left the room; join again with a name");
  }

  const superseded = [];
  if (player.connectionId !== null && player.connectionId !== connectionId) {
    superseded.push(player.connectionId);
  }

  const next = structuredClone(room);
  const target = findPlayer(next, playerId);
  target.presence = "online";
  target.disconnectedAt = null;
  target.connectionId = connectionId;
  // A player who joined as a guest and signs in before resuming becomes attributable from now on.
  if (userId) target.userId = userId;
  next.idleSince = nextIdleSince(next.idleSince, next.players, now);

  const events = [{ type: "player_resumed", playerId }];
  if (next.match && !game.engine.isFinished(next.match.state)) {
    const enlisted = game.engine.enlist(next.match.state, playerId);
    next.match.state = enlisted.state;
    events.push(...enlisted.events);
  }

  next.version += 1;
  return { room: next, superseded, events };
}

/** The socket went away. The player stays, with attempts and wins, until the grace window closes. */
function disconnect(room, { connectionId, now }) {
  const player = findPlayerByConnection(room, connectionId);
  if (!player || !isOnline(player)) return { room, events: [] };

  const next = structuredClone(room);
  const target = findPlayer(next, player.id);
  target.presence = "disconnected";
  target.disconnectedAt = now;
  target.connectionId = null;
  next.idleSince = nextIdleSince(next.idleSince, next.players, now);
  next.version += 1;

  return { room: next, events: [{ type: "player_disconnected", playerId: player.id }] };
}

/** Leaving on purpose: immediate, and it retires the player from the running match. */
function leave(room, { game, playerId, now }) {
  const player = findPlayer(room, playerId);
  if (!player || player.presence === "left") return { room, events: [] };

  const next = structuredClone(room);
  const target = findPlayer(next, playerId);
  target.presence = "left";
  target.disconnectedAt = null;
  target.connectionId = null;

  const events = [{ type: "player_left", playerId }];

  if (next.hostId === playerId) {
    const heir = earliestJoinedOnline(next.players);
    next.hostId = heir ? heir.id : null;
    events.push({ type: "host_changed", hostId: next.hostId });
  }

  if (next.match && !game.engine.isFinished(next.match.state)) {
    const retired = game.engine.retire(next.match.state, playerId, now);
    next.match.state = retired.state;
    events.push(...retired.events);
    if (game.engine.isFinished(next.match.state)) recordMatchEnd(next, game, now);
  }

  next.idleSince = nextIdleSince(next.idleSince, next.players, now);
  next.version += 1;
  return { room: next, events };
}


/** Copy the finished match into the room history and schedule the next one (D7). */
function recordMatchEnd(room, game, now) {
  const summary = game.engine.summary(room.match.state);
  if (summary.winner) {
    const winner = findPlayer(room, summary.winner);
    if (winner) winner.wins += 1;
  }

  room.history.push({
    index: room.match.index,
    winner: summary.winner,
    finishReason: summary.finishReason,
    secret: summary.secret,
    startedAt: room.match.state.startedAt,
    finishedAt: room.match.state.finishedAt,
    players: summary.players.map((player) => ({
      id: player.id,
      name: (findPlayer(room, player.id) || {}).name || player.id,
      attempts: player.attempts.length,
      solvedAt: player.solvedAt,
    })),
  });
  if (room.history.length > HISTORY_LIMIT) room.history.shift();

  room.nextMatchAt = now + game.manifest.limits.rematchSeconds * 1000;
}

/** Mutating version of the scheduler's work, shared by `startMatch` and `tick`. */
function beginMatch(room, game, now, rng) {
  const playerIds = room.players.filter(isOnline).map((player) => player.id);
  if (playerIds.length < room.minPlayers) return null;

  const index = room.matchIndex + 1;
  room.matchIndex = index;
  room.match = {
    id: `${room.code}-${index}`,
    index,
    state: game.engine.createState({
      manifest: { ...game.manifest, config: room.config || game.manifest.config },
      playerIds,
      rng,
      now,
    }),
  };
  room.nextMatchAt = null;
  return { type: "match_started", index, playerIds };
}

/** Start a fresh match with everyone who is online right now. */
function startMatch(room, { game, now, rng }) {
  const playerIds = room.players.filter(isOnline).map((player) => player.id);
  if (playerIds.length < room.minPlayers) {
    return fail("not_enough_players", `this game needs ${room.minPlayers} player(s)`);
  }

  const next = structuredClone(room);
  const event = beginMatch(next, game, now, rng);
  next.version += 1;
  return { room: next, events: [event] };
}

/**
 * Change the room's game settings (board shape, win length, …). Host only, and only while no
 * match is running: a board that changed under a half-played round would not be replayable, so
 * the change takes effect at the next `beginMatch`.
 */
function updateConfig(room, { game, playerId, patch }) {
  if (room.hostId !== playerId) return fail("not_host", "only the host can change the settings");
  if (room.match && !game.engine.isFinished(room.match.state)) {
    return fail("match_running", "settings can only be changed between matches");
  }
  if (typeof game.engine.normaliseConfig !== "function") {
    return fail("no_settings", `${room.gameId} has no settings to change`);
  }

  const result = game.engine.normaliseConfig(room.config || game.manifest.config, patch);
  if (result.error) return { error: result.error };

  const next = structuredClone(room);
  next.config = result.config;
  next.version += 1;
  return { room: next, events: [{ type: "settings_changed", config: { ...result.config } }] };
}

/**
 * Skip the rest of the wait and deal a new match with the current settings. Host only, and only
 * between matches — the same condition the scheduler uses, just without the `rematchSeconds` pause.
 */
function rematch(room, { game, playerId, now, rng }) {
  if (room.hostId !== playerId) return fail("not_host", "only the host can start a rematch");
  if (room.match && !game.engine.isFinished(room.match.state)) {
    return fail("match_running", "the current match is still running");
  }

  const next = structuredClone(room);
  const event = beginMatch(next, game, now, rng);
  if (!event) return fail("not_enough_players", `this game needs ${room.minPlayers} player(s)`);
  next.version += 1;
  return { room: next, events: [event] };
}

/**
 * The room's scheduler: the single place where time moves the room forward.
 *
 * Order matters — expire the match first, then reap players past their grace window, then fix
 * the host, then track idleness, and only then consider starting the next match. Running it
 * twice with the same `now` changes nothing and emits nothing, which is what the 1 s timer
 * relies on.
 */
function tick(room, game, now, rng) {
  const next = structuredClone(room);
  const events = [];
  let changed = false;

  if (next.match && !game.engine.isFinished(next.match.state)) {
    const result = game.engine.tick(next.match.state, now);
    if (result.events.length > 0) {
      next.match.state = result.state;
      events.push(...result.events);
      recordMatchEnd(next, game, now);
      changed = true;
    }
  }

  for (const player of next.players) {
    if (player.presence !== "disconnected" || !isPastGrace(player, now)) continue;
    player.presence = "left";
    player.disconnectedAt = null;
    events.push({ type: "player_left", playerId: player.id, reason: "grace_expired" });
    changed = true;

    if (next.match && !game.engine.isFinished(next.match.state)) {
      const retired = game.engine.retire(next.match.state, player.id, now);
      next.match.state = retired.state;
      events.push(...retired.events);
      if (game.engine.isFinished(next.match.state)) recordMatchEnd(next, game, now);
    }
  }

  const host = next.hostId === null ? null : findPlayer(next, next.hostId);
  if (!host || !isOnline(host)) {
    const heir = earliestJoinedOnline(next.players);
    const hostId = heir ? heir.id : null;
    if (hostId !== next.hostId) {
      next.hostId = hostId;
      events.push({ type: "host_changed", hostId });
      changed = true;
    }
  }

  const idleSince = nextIdleSince(next.idleSince, next.players, now);
  if (idleSince !== next.idleSince) {
    next.idleSince = idleSince;
    changed = true;
  }
  const dropped = isRoomExpired(next.idleSince, now);
  if (dropped) events.push({ type: "room_expired" });

  const online = next.players.filter(isOnline).length;
  const matchOver = next.match === null || game.engine.isFinished(next.match.state);
  const rematchDue = next.nextMatchAt === null || now >= next.nextMatchAt;
  if (!dropped && matchOver && rematchDue && online >= next.minPlayers) {
    const event = beginMatch(next, game, now, rng);
    if (event) {
      events.push(event);
      changed = true;
    }
  }

  if (changed) next.version += 1;
  return { room: changed ? next : room, events, dropped };
}

/**
 * What the transport sends. The room's own fields are safe; the match goes through
 * `engine.view()`, which is the only place the secret can be redacted (D4).
 */
function snapshot(room, { game, viewerId = null }) {
  const matchState = room.match ? room.match.state : null;
  const phase =
    matchState === null ? "waiting" : game.engine.isFinished(matchState) ? "finished" : "playing";
  const viewer = viewerId === null ? null : findPlayer(room, viewerId);

  return {
    code: room.code,
    gameId: room.gameId,
    mode: room.mode,
    version: room.version,
    createdAt: room.createdAt,
    hostId: room.hostId,
    idleSince: room.idleSince,
    matchIndex: room.matchIndex,
    nextMatchAt: room.nextMatchAt,
    // The settings the next match will be dealt with, so the room page can show them before a
    // match exists and re-show them after one ends.
    config: { ...(room.config || game.manifest.config) },
    phase,
    you: viewer
      ? { id: viewer.id, name: viewer.name, presence: viewer.presence, wins: viewer.wins }
      : null,
    players: room.players.map((player) => ({
      id: player.id,
      name: player.name,
      presence: player.presence,
      wins: player.wins,
      isHost: player.id === room.hostId,
    })),
    match: matchState === null ? null : game.engine.view(matchState, viewerId),
    history: room.history.slice(-3),
  };
}

/** Delegate a move to the game, and record the result when it ends the match. */
function submitMove(room, { game, playerId, move, now }) {
  if (!room.match) return fail("no_match", "no match is running in this room");

  const player = findPlayer(room, playerId);
  if (!player) return fail("unknown_player", "there is no such player in this room");
  if (!isOnline(player)) return fail("not_online", "reconnect before making a move");

  const result = game.engine.applyMove(room.match.state, { playerId, move, now });
  if (result.error) return { error: result.error };

  const next = structuredClone(room);
  next.match.state = result.state;
  next.version += 1;
  const events = [...result.events];

  if (game.engine.isFinished(next.match.state)) {
    recordMatchEnd(next, game, now);
  }

  return { room: next, events };
}

module.exports = {
  CODE_ALPHABET,
  CODE_LENGTH,
  NAME_MAX,
  HISTORY_LIMIT,
  GRACE_SECONDS,
  ROOM_TTL_SECONDS,
  fail,
  generateRoomCode,
  createToken,
  sanitiseName,
  uniqueName,
  createRoom,
  join,
  connect,
  disconnect,
  leave,
  startMatch,
  submitMove,
  updateConfig,
  rematch,
  tick,
  snapshot,
};


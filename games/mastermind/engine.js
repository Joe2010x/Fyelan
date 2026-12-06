/**
 * Mastermind rules — pure functions only.
 *
 * Contract (docs/promptplay-platform.md §4, runtime API 1):
 *   createState({ manifest, playerIds, rng, now, secret? }) -> state
 *   applyMove(state, { playerId, move, now })               -> { state, events } | { error }
 *   tick(state, now)                                        -> { state, events }
 *   view(state, viewerId)                                   -> client-safe projection
 *   isFinished(state)                                       -> boolean
 *   summary(state)                                          -> result for history / replay
 *
 * No IO, no clock, no randomness: `now` and `rng` are always passed in (decision D6). The
 * secret stays inside `state` and only leaves through `view()`, once nobody can use it any
 * more (decision D4).
 */
const { intBelow } = require("../../game/rng.js");

/**
 * Mastermind scoring: positions right, then colours right but misplaced.
 *
 * Repeated colours are the trap here: `[1,1,2,3]` against `[1,2,1,1]` must not count the same
 * secret slot twice, so matched positions are removed before the second pass.
 */
function score(secret, guess) {
  const exactFlags = secret.map((value, index) => value === guess[index]);
  const exact = exactFlags.filter(Boolean).length;

  const remainingSecret = secret.filter((_, index) => !exactFlags[index]);
  const remainingGuess = guess.filter((_, index) => !exactFlags[index]);

  let misplaced = 0;
  for (const value of remainingGuess) {
    const at = remainingSecret.indexOf(value);
    if (at === -1) continue;
    remainingSecret.splice(at, 1);
    misplaced += 1;
  }

  return { exact, misplaced };
}

/** The hidden code, either supplied (tests, replay) or drawn from the injected rng. */
function generateSecret(config, rng, provided) {
  if (provided) {
    if (provided.length !== config.slots) {
      throw new Error(`secret must have ${config.slots} slots, got ${provided.length}`);
    }
    for (const value of provided) {
      if (!Number.isInteger(value) || value < 0 || value >= config.colors) {
        throw new Error(`secret colours are 0..${config.colors - 1}, got ${value}`);
      }
    }
    if (config.allowRepeats === false && new Set(provided).size !== provided.length) {
      throw new Error("this configuration does not allow repeated colours");
    }
    return [...provided];
  }

  if (config.allowRepeats === false) {
    if (config.colors < config.slots) {
      throw new Error(`cannot draw ${config.slots} distinct colours from ${config.colors}`);
    }
    const pool = Array.from({ length: config.colors }, (_, index) => index);
    const picked = [];
    for (let slot = 0; slot < config.slots; slot += 1) {
      picked.push(...pool.splice(intBelow(rng, pool.length), 1));
    }
    return picked;
  }

  return Array.from({ length: config.slots }, () => intBelow(rng, config.colors));
}

/** A fresh match. `now` and `rng` are mandatory so the caller owns the clock (D6). */
function createState({ manifest, playerIds = [], rng, now, secret }) {
  if (typeof now !== "number" || !Number.isFinite(now)) {
    throw new TypeError("createState requires a numeric `now`");
  }
  if (!secret && typeof rng !== "function") {
    throw new TypeError("createState requires an `rng` function when no secret is given");
  }

  const { config, limits } = manifest;
  const state = {
    gameId: manifest.id,
    slots: config.slots,
    colors: config.colors,
    allowRepeats: config.allowRepeats !== false,
    maxAttempts: limits.maxAttempts,
    phase: "playing",
    startedAt: now,
    deadlineAt: now + limits.matchSeconds * 1000,
    secret: generateSecret(config, rng, secret),
    players: {},
    winner: null,
    finishedAt: null,
    finishReason: null,
    version: 1,
  };

  for (const playerId of playerIds) {
    state.players[playerId] = { attempts: [], solvedAt: null };
  }
  return state;
}

function isFinished(state) {
  return state.phase === "finished";
}

/** Why a guess is not allowed, or null when it is. */
function validateMove(state, move) {
  if (!Array.isArray(move)) {
    return { code: "not_an_array", message: "a guess must be an array of colours" };
  }
  if (move.length !== state.slots) {
    return { code: "wrong_length", message: `a guess needs exactly ${state.slots} colours` };
  }
  for (const value of move) {
    if (!Number.isInteger(value) || value < 0 || value >= state.colors) {
      return { code: "bad_colour", message: `colours are 0..${state.colors - 1}` };
    }
  }
  if (!state.allowRepeats && new Set(move).size !== move.length) {
    return { code: "repeats_not_allowed", message: "each colour may be used once" };
  }
  return null;
}

function attemptsLeft(state, player) {
  return Math.max(0, state.maxAttempts - player.attempts.length);
}

/** True when every player has spent their last attempt (ignores who cracked the code). */
function everyoneExhausted(state) {
  const ids = Object.keys(state.players);
  if (ids.length === 0) return false;
  return ids.every((id) => state.players[id].attempts.length >= state.maxAttempts);
}

/** A player is done once they cracked the code or spent their last attempt. */
function isPlayerDone(state, player) {
  return player.solvedAt !== null || player.attempts.length >= state.maxAttempts;
}

/** True when nobody can make another move: everyone has solved or run out of attempts. */
function allPlayersDone(state) {
  const ids = Object.keys(state.players);
  if (ids.length === 0) return false;
  return ids.every((id) => isPlayerDone(state, state.players[id]));
}

/**
 * The round winner is the player who cracked the code in the **fewest attempts**. A tie on attempts
 * goes to whoever solved first (smallest `solvedAt`), and a full tie falls back to seating order so
 * the answer is deterministic. Returns null when nobody solved.
 */
function bestSolver(state) {
  let best = null;
  for (const id of Object.keys(state.players)) {
    const player = state.players[id];
    if (player.solvedAt === null) continue;
    if (best === null) {
      best = id;
      continue;
    }
    const incumbent = state.players[best];
    if (
      player.attempts.length < incumbent.attempts.length ||
      (player.attempts.length === incumbent.attempts.length && player.solvedAt < incumbent.solvedAt)
    ) {
      best = id;
    }
  }
  return best;
}

function finish(next, now, reason, winner) {
  next.phase = "finished";
  next.finishedAt = now;
  next.finishReason = reason;
  next.winner = winner;
  return { type: "match_finished", reason, winner };
}

/**
 * Settle a round whose outcome can no longer change: the fewest-attempt solver wins. `noSolverReason`
 * is used when nobody cracked the code — "max_attempts" or "deadline".
 */
function settle(next, now, noSolverReason) {
  const winner = bestSolver(next);
  return finish(next, now, winner ? "win" : noSolverReason, winner);
}

/**
 * A player joining a match that is already running (someone opened the room link late).
 * They start with a full attempt budget — in race mode that is the fair reading.
 */
function enlist(state, playerId) {
  if (isFinished(state) || state.players[playerId]) return { state, events: [] };

  const next = structuredClone(state);
  next.players[playerId] = { attempts: [], solvedAt: null };
  next.version += 1;
  return { state: next, events: [] };
}

/**
 * A player who is gone for good: drop them from the match so the others can still finish it.
 * Without this, one leaver with attempts left would keep the match alive forever.
 */
function retire(state, playerId, now) {
  if (isFinished(state) || !state.players[playerId]) return { state, events: [] };

  const next = structuredClone(state);
  delete next.players[playerId];
  next.version += 1;
  const events = [];

  if (Object.keys(next.players).length === 0) {
    events.push(finish(next, now, "abandoned", null));
  } else if (allPlayersDone(next)) {
    // Whoever solved still counts; a leaver only ends the round once nobody can move any more.
    events.push(settle(next, now, "max_attempts"));
  }

  return { state: next, events };
}

/**
 * Apply one guess. Returns a new state plus the events to broadcast, or `{ error }` when the
 * move is not legal. The caller decides what an error means for the player.
 */
function applyMove(state, { playerId, move, now }) {
  if (isFinished(state)) {
    return { error: { code: "match_finished", message: "this match is already over" } };
  }
  if (now >= state.deadlineAt) {
    return { error: { code: "match_deadline", message: "this match ran out of time" } };
  }

  const player = state.players[playerId];
  if (!player) {
    return { error: { code: "unknown_player", message: "you are not in this match" } };
  }
  if (player.solvedAt !== null) {
    return { error: { code: "already_solved", message: "you already cracked the code" } };
  }
  if (player.attempts.length >= state.maxAttempts) {
    return { error: { code: "out_of_attempts", message: "you are out of attempts" } };
  }

  const invalid = validateMove(state, move);
  if (invalid) return { error: invalid };

  const next = structuredClone(state);
  const { exact, misplaced } = score(state.secret, move);
  const attempt = { colors: [...move], exact, misplaced, at: now };
  next.players[playerId].attempts.push(attempt);
  next.version += 1;

  const events = [{ type: "attempt", playerId, attempt: { ...attempt } }];
  if (exact === state.slots) next.players[playerId].solvedAt = now;

  // Cracking the code first no longer wins on its own: the round settles only once nobody can
  // change the outcome any more (everyone solved or out of attempts). Then fewest attempts wins.
  if (allPlayersDone(next)) {
    events.push(settle(next, now, "max_attempts"));
  }

  return { state: next, events };
}

/** Time-driven transitions: only the match deadline so far. Pure, so tests jump the clock. */
function tick(state, now) {
  if (isFinished(state) || now < state.deadlineAt) {
    return { state, events: [] };
  }
  const next = structuredClone(state);
  next.version += 1;
  // Time is up: settle with whatever solvers already exist (fewest attempts wins), else no winner.
  return { state: next, events: [settle(next, now, "deadline")] };
}

/**
 * The redaction boundary (D4). While the match runs the secret is replaced by null; once it is
 * over every attempt and the code itself are readable, which is what the room needs to show a
 * result screen.
 */
function view(state, viewerId) {
  const finished = isFinished(state);
  const me = state.players[viewerId] ?? null;

  return {
    gameId: state.gameId,
    slots: state.slots,
    colors: state.colors,
    allowRepeats: state.allowRepeats,
    phase: state.phase,
    version: state.version,
    startedAt: state.startedAt,
    deadlineAt: state.deadlineAt,
    finishReason: state.finishReason,
    winner: state.winner,
    secret: finished ? [...state.secret] : null,
    players: Object.keys(state.players).map((id) => ({
      id,
      solvedAt: state.players[id].solvedAt,
      attemptsLeft: attemptsLeft(state, state.players[id]),
      attempts: state.players[id].attempts.map((attempt) => ({ ...attempt })),
    })),
    you: me ? { id: viewerId, attemptsLeft: attemptsLeft(state, me), solvedAt: me.solvedAt } : null,
  };
}

/** Result for the room's history and for replay. Only meaningful once finished. */
function summary(state) {
  return {
    gameId: state.gameId,
    winner: state.winner,
    finishReason: state.finishReason,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    secret: [...state.secret],
    players: Object.keys(state.players).map((id) => ({
      id,
      solvedAt: state.players[id].solvedAt,
      attempts: state.players[id].attempts.map((attempt) => ({ ...attempt })),
    })),
  };
}

module.exports = {
  RUNTIME_API: 1,
  score,
  createState,
  applyMove,
  enlist,
  retire,
  tick,
  view,
  isFinished,
  summary,
  validateMove,
  everyoneExhausted,
  isPlayerDone,
  allPlayersDone,
  bestSolver,
};


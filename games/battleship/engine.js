/**
 * Battleship rules for the server room runtime (API version 1).
 *
 * Two players each hide a fleet of five ships (5, 4, 3, 3, 2) on a 10×10 board and take turns
 * calling one shot at the other player's water. A hit or a miss passes the turn; sinking all five
 * enemy ships ends the match. The fleets are dealt in `createState` from the injected `rng` (D6),
 * so a battle is reproducible from its seed.
 *
 * It honours the runtime contract in docs/promptplay-platform.md §4 exactly — `createState` /
 * `applyMove` / `enlist` / `retire` / `tick` / `view` / `isFinished` / `summary` — and `view()` is
 * the redaction boundary (D4): a viewer only ever sees their own fleet, never the opponent's.
 */
const SIZE = 10;
const FLEET = [5, 4, 3, 3, 2];

const EMPTY = 0;
const SHIP = 1;

/** Straight-line directions a ship can be laid along: horizontal, then vertical. */
const SHIP_DIRECTIONS = [
  [0, 1],
  [1, 0],
];

function inBounds(r, c) {
  return r >= 0 && r < SIZE && c >= 0 && c < SIZE;
}

function cellKey(cell) {
  return `${cell.r},${cell.c}`;
}

/** Does a ship of `length` at `{ r, c }` along `[dr, dc]` fit inside the board? */
function fits(r, c, dr, dc, length) {
  const endR = r + dr * (length - 1);
  const endC = c + dc * (length - 1);
  return inBounds(r, c) && inBounds(endR, endC);
}

/** All cells a ship would occupy. */
function cellsFor(r, c, dr, dc, length) {
  const cells = [];
  for (let i = 0; i < length; i += 1) cells.push({ r: r + dr * i, c: c + dc * i });
  return cells;
}

/**
 * Lay one fleet on an empty board, one ship at a time from the longest down. Each ship is drawn
 * from the injected `rng` (random start cell and direction) until a placement that fits without
 * touching another ship is found. Deterministic for the same rng sequence.
 */
function layFleet(rng) {
  const size = SIZE;
  const taken = new Set();
  const ships = [];

  for (let index = 0; index < FLEET.length; index += 1) {
    const length = FLEET[index];
    let placed = null;
    for (let attempt = 0; attempt < 500 && !placed; attempt += 1) {
      const r = Math.floor(rng() * size);
      const c = Math.floor(rng() * size);
      const [dr, dc] = SHIP_DIRECTIONS[Math.floor(rng() * SHIP_DIRECTIONS.length)];
      if (!fits(r, c, dr, dc, length)) continue;
      const cells = cellsFor(r, c, dr, dc, length);
      if (cells.some((cell) => taken.has(cellKey(cell)))) continue;
      placed = { id: `ship-${index}`, length, cells };
      for (const cell of cells) taken.add(cellKey(cell));
    }
    if (!placed) throw new Error(`could not place a ship of length ${length}`);
    ships.push(placed);
  }

  return ships;
}

/**
 * The options a host may pick from — Battleship has no settings yet, so the answer is null and
 * the room page shows no picker (the same shape as a game without options).
 */
function options() {
  return null;
}

/** Normalise a shot: `{ r, c }`, `[r, c]` or an integer index. Returns -1 when it is off-board. */
function normalizeMove(state, move) {
  if (Number.isInteger(move)) {
    return move >= 0 && move < state.size * state.size ? move : -1;
  }
  let r;
  let c;
  if (Array.isArray(move) && move.length === 2) {
    [r, c] = move;
  } else if (move && typeof move === "object") {
    r = move.r;
    c = move.c;
  } else {
    return -1;
  }
  if (!Number.isInteger(r) || !Number.isInteger(c)) return -1;
  if (!inBounds(r, c)) return -1;
  return r * state.size + c;
}

function createState({ manifest, playerIds = [], rng, now } = {}) {
  if (typeof now !== "number" || !Number.isFinite(now)) {
    throw new TypeError("createState requires a numeric `now`");
  }
  if (typeof rng !== "function") {
    throw new TypeError("createState requires an `rng` function");
  }

  const order = playerIds.slice(0, 2);
  if (order.length < 2) {
    throw new Error("battleship needs exactly two players");
  }

  const fleets = {};
  const shots = {};
  const sunk = {};
  for (const id of order) {
    fleets[id] = layFleet(rng);
    shots[id] = new Array(SIZE * SIZE).fill("");
    sunk[id] = [];
  }

  return {
    gameId: manifest?.id ?? "battleship",
    size: SIZE,
    fleet: FLEET.slice(),
    order,
    fleets,
    shots,
    sunk,
    turn: order[0],
    phase: "playing",
    winner: null,
    finishReason: null,
    startedAt: now,
    deadlineAt: now + (manifest?.limits?.matchSeconds ?? 600) * 1000,
    finishedAt: null,
    version: 1,
  };
}

function isFinished(state) {
  return state.phase === "finished";
}

/** Does `target`'s fleet at `index` (flat cell index) belong to a ship? */
function shipAt(state, target, index) {
  for (const ship of state.fleets[target]) {
    for (const cell of ship.cells) {
      if (cell.r * state.size + cell.c === index) return ship;
    }
  }
  return null;
}

function fleetLeft(state, target) {
  return state.fleets[target].length - state.sunk[target].length;
}

function opponentOf(state, playerId) {
  return state.order.find((id) => id !== playerId) || null;
}

function applyMove(state, { playerId, move, now }) {
  if (isFinished(state)) return { error: { code: "match_finished", message: "this match is already over" } };
  if (now >= state.deadlineAt) return { error: { code: "match_deadline", message: "this match ran out of time" } };

  if (!state.order.includes(playerId)) {
    return { error: { code: "unknown_player", message: "you are not seated in this match" } };
  }
  if (playerId !== state.turn) {
    return { error: { code: "not_your_turn", message: "it is not your turn yet" } };
  }

  const target = opponentOf(state, playerId);
  const index = normalizeMove(state, move);
  if (index < 0) return { error: { code: "bad_move", message: "that is not a cell on the board" } };
  if (state.shots[target][index] !== "") {
    return { error: { code: "already_shot", message: "that cell was already shot at" } };
  }

  const ship = shipAt(state, target, index);
  const next = structuredClone(state);
  next.shots[target][index] = ship ? "hit" : "miss";
  next.version += 1;

  const events = [{ type: "shot", playerId, target, index, result: ship ? "hit" : "miss" }];

  if (ship) {
    const shipCells = ship.cells.map((cell) => cell.r * next.size + cell.c);
    const allHit = shipCells.every((i) => next.shots[target][i] === "hit");
    if (allHit && !next.sunk[target].includes(ship.id)) {
      next.sunk[target].push(ship.id);
      events.push({ type: "ship_sunk", target, shipId: ship.id, length: ship.length });
    }
  }

  if (fleetLeft(next, target) === 0) {
    next.phase = "finished";
    next.winner = playerId;
    next.finishReason = "fleet_sunk";
    next.finishedAt = now;
    events.push({ type: "match_finished", reason: "fleet_sunk", winner: playerId });
    return { state: next, events };
  }

  next.turn = target;
  return { state: next, events };
}

/** A late joiner cannot take a seat mid-match; there is no third seat in Battleship. */
function enlist(state) {
  return { state, events: [] };
}

/**
 * A player gone for good gives up the battle: with one seat left the match is abandoned. Retiring
 * a player who is already out (or a finished match) is a no-op.
 */
function retire(state, playerId, now) {
  if (isFinished(state) || !state.order.includes(playerId)) return { state, events: [] };

  const events = [{ type: "seat_retired", playerId }];
  const next = {
    ...state,
    order: state.order.filter((id) => id !== playerId),
    phase: "finished",
    winner: null,
    finishReason: "abandoned",
    finishedAt: now,
    version: state.version + 1,
  };
  events.push({ type: "match_finished", reason: "abandoned", winner: null });
  return { state: next, events };
}

/** The only time-driven transition is the match deadline. */
function tick(state, now) {
  if (isFinished(state) || now < state.deadlineAt) return { state, events: [] };
  const next = {
    ...state,
    phase: "finished",
    winner: null,
    finishReason: "deadline",
    finishedAt: now,
    version: state.version + 1,
  };
  return { state: next, events: [{ type: "match_finished", reason: "deadline", winner: null }] };
}

/**
 * The redaction boundary (D4): a viewer sees their own fleet in full, the marks on their own waters
 * (the opponent's shots at them), and the marks they have put on the opponent's waters. The
 * opponent's fleet is never in the payload — only `theirFleet: null`, so a client cannot leak it.
 */
function view(state, viewerId) {
  const seated = state.order.includes(viewerId);
  const you = seated ? viewerId : null;
  const target = you ? opponentOf(state, you) : null;

  // Shots *at* my waters: stored on my id (the opponent shot at me).
  const myWaters = you ? state.shots[you].slice() : [];
  // Shots *by* me at the opponent: stored on the opponent's id, but only reveal what I fired.
  const theirWaters = target ? state.shots[target].slice() : [];

  return {
    gameId: state.gameId,
    size: state.size,
    fleetSizes: state.fleet.slice(),
    phase: state.phase,
    turn: state.turn,
    order: state.order.slice(),
    // Own fleet (hidden from the opponent, always visible to its owner).
    yourId: you,
    yourFleet: you ? state.fleets[you].map((ship) => ({ id: ship.id, length: ship.length, cells: ship.cells.map((c) => ({ ...c })) })) : null,
    theirFleet: null,
    // What the opponent has done to my waters (I see hits/misses on my own board).
    reports: myWaters,
    // What I have done to the opponent's waters.
    shotsByYou: theirWaters,
    fleetsLeft: Object.fromEntries(state.order.map((id) => [id, fleetLeft(state, id)])),
    yourSunk: you ? state.sunk[you].slice() : [],
    theirSunk: target ? state.sunk[target].slice() : [],
    winner: state.winner,
    finishReason: state.finishReason,
    spectating: !seated,
    startedAt: state.startedAt,
    deadlineAt: state.deadlineAt,
    finishedAt: state.finishedAt,
    players: state.order.map((id) => ({
      id,
      attempts: [],
      solvedAt: id === state.winner ? state.finishedAt : null,
    })),
  };
}

function summary(state) {
  return {
    gameId: state.gameId,
    winner: state.winner,
    finishReason: state.finishReason,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    secret: null,
    players: state.order.map((id) => ({
      id,
      fleet: state.fleets[id].map((ship) => ({ id: ship.id, length: ship.length, cells: ship.cells.map((c) => ({ ...c })) })),
      attempts: [],
      solvedAt: id === state.winner ? state.finishedAt : null,
    })),
  };
}

module.exports = {
  RUNTIME_API: 1,
  SIZE,
  FLEET,
  EMPTY,
  SHIP,
  layFleet,
  fleetLeft,
  normalizeMove,
  options,
  createState,
  applyMove,
  enlist,
  retire,
  tick,
  view,
  isFinished,
  summary,
};

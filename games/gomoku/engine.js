/**
 * Gomoku rules for the server room runtime (API version 1).
 *
 * Two to four players share one board and take turns: the first player owns black and moves
 * first, then white, red and blue in seat order. First to line up `win` stones — row, column or
 * diagonal — wins. The board is one of the shapes in `shapes.js`: a rectangular grid whose
 * playable cells come from a mask, so a round can be played on a diamond, a ring or a heart.
 *
 * It honours the runtime contract in docs/promptplay-platform.md §4 exactly — `createState` /
 * `applyMove` / `enlist` / `retire` / `tick` / `view` / `isFinished` / `summary` — plus the two
 * optional hooks the room uses for host settings (`normaliseConfig`, `options`). Like every
 * engine it is pure: `now` and `rng` are passed in, never read from the clock (D6).
 *
 * The solo (vs-AI) game is a separate, browser-hosted package; this engine never runs a bot.
 */
const { DEFAULT_SHAPE, listShapes, shapeById } = require("./shapes.js");

const EMPTY = 0;
/** A cell outside the board shape: nobody may ever play there. */
const BLOCKED = -1;
const BLACK = 1; // moves first
const WHITE = 2;
const RED = 3;
const BLUE = 4;

/** Seat colours in turn order. Four is the ceiling: one colour per player. */
const COLORS = [BLACK, WHITE, RED, BLUE];
const COLOR_NAMES = { [BLACK]: "black", [WHITE]: "white", [RED]: "red", [BLUE]: "blue" };

/** `win` values the room offers. The default is the classic five. */
const WIN_OPTIONS = [4, 5, 6];
const DEFAULT_WIN = 5;

const DIRS = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
];

function colorName(color) {
  return COLOR_NAMES[color] || null;
}

/** The shape a config asks for: by id, by the legacy `size` field, or the classic square. */
function shapeFor(config = {}) {
  const byId = shapeById(config.shape);
  if (byId) return byId;
  if (Number.isInteger(config.size)) {
    const legacy = shapeById(`square-${config.size}`);
    if (legacy) return legacy;
  }
  return shapeById(DEFAULT_SHAPE);
}

/**
 * The settings a room may store (D12: plain JSON). `current` is merged with `patch`, so a host
 * can change one field at a time; anything that is not a value the engine offers is refused
 * rather than quietly replaced, so the picker and the board can never disagree.
 */
function normaliseConfig(current = {}, patch = {}) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return { error: { code: "bad_settings", message: "settings must be an object" } };
  }
  const unknown = Object.keys(patch).filter((key) => key !== "shape" && key !== "win");
  if (unknown.length > 0) {
    return { error: { code: "bad_settings", message: `unknown setting ${JSON.stringify(unknown[0])}` } };
  }

  const next = {
    shape: (current && current.shape) || DEFAULT_SHAPE,
    win: (current && current.win) || DEFAULT_WIN,
  };

  if (patch.shape !== undefined) {
    if (typeof patch.shape !== "string" || !shapeById(patch.shape)) {
      return { error: { code: "bad_settings", message: "that board shape does not exist" } };
    }
    next.shape = patch.shape;
  }
  if (patch.win !== undefined) {
    if (!WIN_OPTIONS.includes(patch.win)) {
      return {
        error: { code: "bad_settings", message: `win must be one of ${WIN_OPTIONS.join(", ")}` },
      };
    }
    next.win = patch.win;
  }
  return { config: next };
}

/** What the room page's settings picker renders from. */
function options() {
  return {
    shapes: listShapes(),
    wins: WIN_OPTIONS.slice(),
    defaults: { shape: DEFAULT_SHAPE, win: DEFAULT_WIN },
  };
}

/** Which colour a player owns, or 0 when they are not seated. */
function seatOf(state, playerId) {
  return state.seats[playerId] || 0;
}

/** The players still holding a seat, in seat order (a retired seat is skipped). */
function seatedIds(state) {
  return state.order.filter((playerId) => Boolean(state.seats[playerId]));
}

/**
 * The next seated colour after `playerId` in seat order. Retired players are skipped; a player
 * who is no longer in the order hands the turn to whoever is seated next.
 */
function followingColor(state, playerId) {
  const seats = state.order.length;
  if (seats === 0) return 0;
  const from = state.order.indexOf(playerId);
  for (let step = 1; step <= seats; step += 1) {
    const candidate = state.order[(from + step + seats) % seats];
    const color = state.seats[candidate];
    if (color) return color;
  }
  return 0;
}

/**
 * The contiguous run of `color` through `index` that reaches `win`, or null. Blocked cells hold
 * `BLOCKED`, which is never a colour, so a line can never run across a hole in the shape.
 */
function winningLineAt(board, rows, cols, win, index, color) {
  const r0 = Math.floor(index / cols);
  const c0 = index - r0 * cols;
  const isColor = (r, c) =>
    r >= 0 && r < rows && c >= 0 && c < cols && board[r * cols + c] === color;

  for (const [dr, dc] of DIRS) {
    const line = [index];
    for (let step = 1; isColor(r0 + step * dr, c0 + step * dc); step += 1) {
      line.push((r0 + step * dr) * cols + (c0 + step * dc));
    }
    for (let step = 1; isColor(r0 - step * dr, c0 - step * dc); step += 1) {
      line.unshift((r0 - step * dr) * cols + (c0 - step * dc));
    }
    if (line.length >= win) return line;
  }
  return null;
}

/** Integer index from an `{ r, c }` / `[r, c]` / integer move, or -1 when it is off the board. */
function normalizeMove(state, move) {
  if (Number.isInteger(move)) {
    if (move < 0 || move >= state.board.length) return -1;
    return move;
  }
  let row;
  let col;
  if (Array.isArray(move) && move.length === 2) {
    [row, col] = move;
  } else if (move && typeof move === "object") {
    row = move.r;
    col = move.c;
  } else {
    return -1;
  }
  if (!Number.isInteger(row) || !Number.isInteger(col)) return -1;
  if (row < 0 || row >= state.rows || col < 0 || col >= state.cols) return -1;
  return row * state.cols + col;
}

function createState({ manifest, playerIds = [], now } = {}) {
  if (typeof now !== "number" || !Number.isFinite(now)) {
    throw new TypeError("createState requires a numeric `now`");
  }
  const config = manifest.config ?? {};
  const shape = shapeFor(config);
  const win = WIN_OPTIONS.includes(config.win) ? config.win : DEFAULT_WIN;

  const seats = {};
  const order = playerIds.slice(0, COLORS.length);
  order.forEach((playerId, seat) => {
    seats[playerId] = COLORS[seat];
  });

  return {
    gameId: manifest.id,
    shape: shape.id,
    rows: shape.rows,
    cols: shape.cols,
    win,
    // Playable cells are EMPTY, cells outside the shape are BLOCKED — one flat array, so an
    // index stays `row * cols + col` whatever the outline is.
    board: shape.mask.map((open) => (open ? EMPTY : BLOCKED)),
    playable: shape.cells,
    seats,
    order,
    turn: order.length > 0 ? seats[order[0]] : BLACK,
    phase: "playing",
    winnerColor: 0,
    winLine: null,
    lastMove: null,
    moves: 0,
    startedAt: now,
    deadlineAt: now + manifest.limits.matchSeconds * 1000,
    finishedAt: null,
    finishReason: null,
    version: 1,
  };
}

function isFinished(state) {
  return state.phase === "finished";
}

/** Drop a stone for the seat that owns `color`, then check the line and the draw. */
function putStone(state, index, color, playerId, now) {
  const board = state.board.slice();
  board[index] = color;
  const line = winningLineAt(board, state.rows, state.cols, state.win, index, color);
  const next = { ...state, board, lastMove: index, moves: state.moves + 1, version: state.version + 1 };

  if (line) {
    next.phase = "finished";
    next.winnerColor = color;
    next.winLine = line;
    next.finishReason = "line";
    next.finishedAt = now;
    return next;
  }
  // A draw is a full board: only the playable cells of the shape count, never its holes.
  if (next.moves >= state.playable) {
    next.phase = "finished";
    next.winnerColor = 0;
    next.finishReason = "draw";
    next.finishedAt = now;
    return next;
  }
  next.turn = followingColor(next, playerId) || color;
  return next;
}

function winnerPlayerId(state) {
  const winner = state.winnerColor;
  if (!winner) return null;
  const entry = Object.entries(state.seats).find(([, color]) => color === winner);
  return entry ? entry[0] : null;
}

function applyMove(state, { playerId, move, now }) {
  if (isFinished(state)) return { error: { code: "match_finished", message: "this match is already over" } };
  if (now >= state.deadlineAt) return { error: { code: "match_deadline", message: "this match ran out of time" } };

  const seat = seatOf(state, playerId);
  if (!seat) return { error: { code: "unknown_player", message: "you are not seated in this match" } };
  if (seat !== state.turn) return { error: { code: "not_your_turn", message: "it is not your turn yet" } };

  const index = normalizeMove(state, move);
  if (index < 0) return { error: { code: "bad_move", message: "that is not a point on the board" } };
  if (state.board[index] === BLOCKED) {
    return { error: { code: "bad_move", message: "that point is outside the board shape" } };
  }
  if (state.board[index] !== EMPTY) return { error: { code: "cell_taken", message: "there is already a stone there" } };

  const next = putStone(state, index, seat, playerId, now);
  const events = [{ type: "move", playerId, color: colorName(seat), index }];
  if (isFinished(next)) {
    events.push({ type: "match_finished", reason: next.finishReason, winner: winnerPlayerId(next) });
  }
  return { state: next, events };
}

/** A late joiner cannot take a seat mid-match; the room keeps them as a spectator. */
function enlist(state) {
  return { state, events: [] };
}

/**
 * A player gone for good gives up their seat. With one seat left the match is abandoned as
 * before; with three or four seated the others carry on without them, skipping the empty seat.
 */
function retire(state, playerId, now) {
  const seat = seatOf(state, playerId);
  if (isFinished(state) || !seat) return { state, events: [] };

  const seats = { ...state.seats };
  delete seats[playerId];
  const remaining = Object.keys(seats).length;
  const events = [{ type: "seat_retired", playerId, color: colorName(seat) }];

  if (remaining < 2) {
    const next = {
      ...state,
      seats,
      phase: "finished",
      winnerColor: 0,
      finishReason: "abandoned",
      finishedAt: now,
      version: state.version + 1,
    };
    events.push({ type: "match_finished", reason: "abandoned", winner: null });
    return { state: next, events };
  }

  const next = { ...state, seats, version: state.version + 1 };
  if (state.turn === seat) next.turn = followingColor(next, playerId) || state.turn;
  return { state: next, events };
}

/** The only time-driven transition is the match deadline. */
function tick(state, now) {
  if (isFinished(state) || now < state.deadlineAt) return { state, events: [] };
  const next = {
    ...state,
    phase: "finished",
    winnerColor: 0,
    finishReason: "deadline",
    finishedAt: now,
    version: state.version + 1,
  };
  return { state: next, events: [{ type: "match_finished", reason: "deadline", winner: null }] };
}

/** The redaction boundary (D4). Gomoku has no hidden state, so the whole board is client-safe. */
function view(state, viewerId) {
  const color = viewerId ? seatOf(state, viewerId) : 0;
  const seated = seatedIds(state).map((id) => ({ id, seat: state.seats[id] }));
  const turnPlayer = seated.find((entry) => entry.seat === state.turn);

  return {
    gameId: state.gameId,
    shape: state.shape,
    rows: state.rows,
    cols: state.cols,
    win: state.win,
    playable: state.playable,
    phase: state.phase,
    board: state.board.slice(),
    turn: state.turn,
    turnPlayerId: turnPlayer ? turnPlayer.id : null,
    lastMove: state.lastMove,
    winnerColor: state.winnerColor,
    winLine: state.winLine ? state.winLine.slice() : null,
    yourColor: color,
    startedAt: state.startedAt,
    deadlineAt: state.deadlineAt,
    finishedAt: state.finishedAt,
    finishReason: state.finishReason,
    players: seated.map(({ id, seat }) => ({
      id,
      seat,
      color: colorName(seat),
      attempts: [],
      solvedAt: seat === state.winnerColor ? state.finishedAt : null,
    })),
  };
}

function summary(state) {
  return {
    gameId: state.gameId,
    shape: state.shape,
    win: state.win,
    winner: winnerPlayerId(state),
    winnerColor: state.winnerColor,
    finishReason: state.finishReason,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    secret: null,
    players: seatedIds(state).map((id) => ({
      id,
      attempts: [],
      solvedAt: state.seats[id] === state.winnerColor ? state.finishedAt : null,
    })),
  };
}

module.exports = {
  RUNTIME_API: 1,
  EMPTY,
  BLOCKED,
  BLACK,
  WHITE,
  RED,
  BLUE,
  COLORS,
  COLOR_NAMES,
  WIN_OPTIONS,
  DEFAULT_WIN,
  colorName,
  seatOf,
  shapeFor,
  winningLineAt,
  normalizeMove,
  normaliseConfig,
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

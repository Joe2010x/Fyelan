/**
 * Connect Four rules for the server room runtime (API version 1).
 *
 * Two to four players share one 7×6 board and take turns dropping a disc into a column; the disc
 * falls to the lowest empty cell. First to line up `win` (four by default) discs — row, column or
 * diagonal — wins. Seats are red, yellow, blue, green in order; the first player moves first.
 *
 * It honours the runtime contract in docs/promptplay-platform.md §4 exactly — `createState` /
 * `applyMove` / `enlist` / `retire` / `tick` / `view` / `isFinished` / `summary` — plus the two
 * optional hooks the room uses for host settings (`normaliseConfig`, `options`). Like every
 * engine it is pure: `now` and `rng` are passed in, never read from the clock (D6).
 */
const ROWS = 6;
const COLS = 7;

const EMPTY = 0;
const RED = 1; // moves first
const YELLOW = 2;
const BLUE = 3;
const GREEN = 4;

const COLORS = [RED, YELLOW, BLUE, GREEN];
const COLOR_NAMES = { [RED]: "red", [YELLOW]: "yellow", [BLUE]: "blue", [GREEN]: "green" };

const WIN_OPTIONS = [3, 4, 5];
const DEFAULT_WIN = 4;
const SIZE_OPTIONS = [
  { id: "6x7", name: "6 × 7", rows: 6, cols: 7 },
  { id: "5x6", name: "5 × 6", rows: 5, cols: 6 },
  { id: "7x8", name: "7 × 8", rows: 7, cols: 8 },
];
const DEFAULT_SIZE = SIZE_OPTIONS[0];

const DIRS = [
  [0, 1], // horizontal
  [1, 0], // vertical
  [1, 1], // diagonal ↘
  [1, -1], // diagonal ↙
];

function colorName(color) {
  return COLOR_NAMES[color] || null;
}

/** The board shape a config asks for: by `size` id, else 6×7. */
function sizeFor(config = {}) {
  if (typeof config.size === "string") {
    const byId = SIZE_OPTIONS.find((entry) => entry.id === config.size);
    if (byId) return byId;
  }
  if (config.rows === 6 && config.cols === 7) return DEFAULT_SIZE;
  const byDims = SIZE_OPTIONS.find((entry) => entry.rows === config.rows && entry.cols === config.cols);
  return byDims || DEFAULT_SIZE;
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
  const unknown = Object.keys(patch).filter((key) => key !== "size" && key !== "win");
  if (unknown.length > 0) {
    return { error: { code: "bad_settings", message: `unknown setting ${JSON.stringify(unknown[0])}` } };
  }

  const next = {
    size: sizeFor(current).id,
    win: WIN_OPTIONS.includes(current.win) ? current.win : DEFAULT_WIN,
  };

  if (patch.size !== undefined) {
    const size = SIZE_OPTIONS.find((entry) => entry.id === patch.size);
    if (!size) {
      return {
        error: { code: "bad_settings", message: `size must be one of ${SIZE_OPTIONS.map((s) => s.id).join(", ")}` },
      };
    }
    next.size = size.id;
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

/** What a host may pick from before the next match (the room's settings picker). */
function options() {
  return {
    sizes: SIZE_OPTIONS.map(({ id, name }) => ({ id, name })),
    wins: WIN_OPTIONS.slice(),
  };
}

function seatOf(state, playerId) {
  return state.seats[playerId] || 0;
}

function seatedIds(state) {
  return state.order.filter((id) => state.seats[id]);
}

/** The next seated colour after `playerId` in seat order, or 0 when there is none. */
function followingColor(state, playerId) {
  const ids = seatedIds(state);
  const at = ids.indexOf(playerId);
  if (at === -1 || ids.length === 0) return 0;
  return state.seats[ids[(at + 1) % ids.length]];
}

function inBounds(row, col, rows, cols) {
  return row >= 0 && row < rows && col >= 0 && col < cols;
}

/**
 * The contiguous run of `color` through `index` in every direction, or null when none reaches
 * `win`. Returns the longest run's full list of indices (used to detect a win and to highlight
 * it on the board).
 */
function winningLineAt(board, rows, cols, win, index, color) {
  const r0 = Math.floor(index / cols);
  const c0 = index % cols;
  let best = null;

  for (const [dr, dc] of DIRS) {
    const line = [index];
    for (let r = r0 + dr, c = c0 + dc; inBounds(r, c, rows, cols) && board[r * cols + c] === color; r += dr, c += dc) {
      line.push(r * cols + c);
    }
    for (let r = r0 - dr, c = c0 - dc; inBounds(r, c, rows, cols) && board[r * cols + c] === color; r -= dr, c -= dc) {
      line.unshift(r * cols + c);
    }
    if (line.length >= win && (!best || line.length > best.length)) best = line;
  }
  return best;
}

/** The row a disc drops into for `col`, or -1 when the column is full. */
function landingRow(board, rows, cols, col) {
  for (let row = rows - 1; row >= 0; row -= 1) {
    if (board[row * cols + col] === EMPTY) return row;
  }
  return -1;
}

/** True when every cell is occupied (used to detect a draw once no line was found). */
function isDraw(state) {
  if (!state || !Array.isArray(state.board)) return false;
  if (state.board.some((cell) => cell === EMPTY || cell === undefined)) return false;
  const { rows, cols, win } = state;
  if (typeof rows !== "number" || typeof cols !== "number") return false;
  const w = typeof win === "number" ? win : DEFAULT_WIN;
  for (let index = 0; index < state.board.length; index += 1) {
    const color = state.board[index];
    if (color === EMPTY) continue;
    if (winningLineAt(state.board, rows, cols, w, index, color)) return false;
  }
  return true;
}

/** A column move: an integer 0..cols-1, or `{ col }` / `{ c }` / `[col]`. Returns -1 when invalid. */
function normalizeMove(state, move) {
  if (Number.isInteger(move)) return move >= 0 && move < state.cols ? move : -1;
  if (Array.isArray(move) && move.length === 1) {
    return Number.isInteger(move[0]) && move[0] >= 0 && move[0] < state.cols ? move[0] : -1;
  }
  if (move && typeof move === "object") {
    const col = move.col ?? move.c;
    return Number.isInteger(col) && col >= 0 && col < state.cols ? col : -1;
  }
  return -1;
}

function createState({ manifest, playerIds = [], now } = {}) {
  if (typeof now !== "number" || !Number.isFinite(now)) {
    throw new TypeError("createState requires a numeric `now`");
  }
  const config = manifest?.config ?? {};
  const size = sizeFor(config);
  const win = WIN_OPTIONS.includes(config.win) ? config.win : DEFAULT_WIN;

  const seats = {};
  const order = playerIds.slice(0, COLORS.length);
  order.forEach((playerId, seat) => {
    seats[playerId] = COLORS[seat];
  });

  return {
    gameId: manifest?.id ?? "connect4",
    size: size.id,
    rows: size.rows,
    cols: size.cols,
    win,
    board: new Array(size.rows * size.cols).fill(EMPTY),
    seats,
    order,
    turn: order.length > 0 ? seats[order[0]] : RED,
    phase: "playing",
    winnerColor: 0,
    winLine: null,
    lastMove: null,
    moves: 0,
    startedAt: now,
    deadlineAt: now + (manifest?.limits?.matchSeconds ?? 600) * 1000,
    finishedAt: null,
    finishReason: null,
    version: 1,
  };
}

function isFinished(state) {
  return state.phase === "finished";
}

function winnerPlayerId(state) {
  const winner = state.winnerColor;
  if (!winner) return null;
  const entry = Object.entries(state.seats).find(([, color]) => color === winner);
  return entry ? entry[0] : null;
}

/** Drop a disc for `color` into `col`, then settle the line / draw / next turn. */
function putDisc(state, col, color, playerId, now) {
  const row = landingRow(state.board, state.rows, state.cols, col);
  const index = row * state.cols + col;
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
  if (isDraw(next)) {
    next.phase = "finished";
    next.winnerColor = 0;
    next.finishReason = "draw";
    next.finishedAt = now;
    return next;
  }
  next.turn = followingColor(next, playerId) || color;
  return next;
}

function applyMove(state, { playerId, move, now }) {
  if (isFinished(state)) return { error: { code: "match_finished", message: "this match is already over" } };
  if (now >= state.deadlineAt) return { error: { code: "match_deadline", message: "this match ran out of time" } };

  const seat = seatOf(state, playerId);
  if (!seat) return { error: { code: "unknown_player", message: "you are not seated in this match" } };
  if (seat !== state.turn) return { error: { code: "not_your_turn", message: "it is not your turn yet" } };

  const col = normalizeMove(state, move);
  if (col < 0) return { error: { code: "bad_move", message: "that is not a column on the board" } };
  if (landingRow(state.board, state.rows, state.cols, col) === -1) {
    return { error: { code: "column_full", message: "that column is full" } };
  }

  const next = putDisc(state, col, seat, playerId, now);
  const events = [{ type: "move", playerId, color: colorName(seat), column: col }];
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

/** The redaction boundary (D4). Connect Four has no hidden state, so the whole board is safe. */
function view(state, viewerId) {
  const color = viewerId ? seatOf(state, viewerId) : 0;
  const seated = seatedIds(state).map((id) => ({ id, seat: state.seats[id] }));
  const turnPlayer = seated.find((entry) => entry.seat === state.turn);

  return {
    gameId: state.gameId,
    size: state.size,
    rows: state.rows,
    cols: state.cols,
    win: state.win,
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
    size: state.size,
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
  ROWS,
  COLS,
  EMPTY,
  RED,
  YELLOW,
  BLUE,
  GREEN,
  COLORS,
  COLOR_NAMES,
  WIN_OPTIONS,
  DEFAULT_WIN,
  SIZE_OPTIONS,
  colorName,
  seatOf,
  sizeFor,
  winningLineAt,
  landingRow,
  isDraw,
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

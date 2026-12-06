/**
 * Gomoku rules for the server room runtime (API version 1).
 *
 * This is the turn-based two-player variant: black moves first, players alternate, first to line up
 * five stones wins. It honours the runtime contract in docs/promptplay-platform.md §4 exactly —
 * `createState` / `applyMove` / `enlist` / `retire` / `tick` / `view` / `isFinished` / `summary` —
 * and, like every engine, is pure: `now` and `rng` are passed in, never read from the clock (D6).
 *
 * The solo (vs-AI) game is a separate, browser-hosted package; this engine never runs a bot.
 */
const EMPTY = 0;
const BLACK = 1; // moves first
const WHITE = 2;

const DIRS = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
];

function inBounds(row, col, size) {
  return row >= 0 && row < size && col >= 0 && col < size;
}

function idxOf(row, col, size) {
  return row * size + col;
}

function colorName(color) {
  if (color === BLACK) return "black";
  if (color === WHITE) return "white";
  return null;
}

/** The contiguous run of `color` through `index` that reaches `win`, or null. */
function checkFiveAt(board, size, win, index, color) {
  const r0 = Math.floor(index / size);
  const c0 = index % size;
  for (const [dr, dc] of DIRS) {
    const line = [index];
    for (let r = r0 + dr, c = c0 + dc; inBounds(r, c, size) && board[idxOf(r, c, size)] === color; r += dr, c += dc) {
      line.push(idxOf(r, c, size));
    }
    for (let r = r0 - dr, c = c0 - dc; inBounds(r, c, size) && board[idxOf(r, c, size)] === color; r -= dr, c -= dc) {
      line.unshift(idxOf(r, c, size));
    }
    if (line.length >= win) return line;
  }
  return null;
}

/** Which colour a player owns, or 0 when they are not seated. */
function seatOf(state, playerId) {
  return state.seats[playerId] || 0;
}

/** Integer index from an `{ r, c }` / `[r, c]` / integer move, or -1 when it is not on the board. */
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
  if (!inBounds(row, col, state.size)) return -1;
  return idxOf(row, col, state.size);
}

function createState({ manifest, playerIds = [], now } = {}) {
  if (typeof now !== "number" || !Number.isFinite(now)) {
    throw new TypeError("createState requires a numeric `now`");
  }
  const size = (manifest.config && manifest.config.size) || 15;
  const win = (manifest.config && manifest.config.win) || 5;

  const seats = {};
  playerIds.slice(0, 2).forEach((playerId, order) => {
    seats[playerId] = order === 0 ? BLACK : WHITE;
  });

  return {
    gameId: manifest.id,
    size,
    win,
    board: new Array(size * size).fill(EMPTY),
    seats,
    turn: BLACK,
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

function putStone(state, index, color, now) {
  const board = state.board.slice();
  board[index] = color;
  const line = checkFiveAt(board, state.size, state.win, index, color);
  const next = { ...state, board, lastMove: index, moves: state.moves + 1, version: state.version + 1 };

  if (line) {
    next.phase = "finished";
    next.winnerColor = color;
    next.winLine = line;
    next.finishReason = "five";
    next.finishedAt = now;
    return next;
  }
  if (next.moves >= state.size * state.size) {
    next.phase = "finished";
    next.winnerColor = 0;
    next.finishReason = "draw";
    next.finishedAt = now;
    return next;
  }
  next.turn = color === BLACK ? WHITE : BLACK;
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
  if (state.board[index] !== EMPTY) return { error: { code: "cell_taken", message: "there is already a stone there" } };

  const next = putStone(state, index, seat, now);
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

/** A player gone for good ends the match for the other one. */
function retire(state, playerId, now) {
  if (isFinished(state) || !seatOf(state, playerId)) return { state, events: [] };
  const next = {
    ...state,
    phase: "finished",
    winnerColor: 0,
    finishReason: "abandoned",
    finishedAt: now,
    version: state.version + 1,
  };
  return { state: next, events: [{ type: "match_finished", reason: "abandoned", winner: null }] };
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
  return {
    gameId: state.gameId,
    size: state.size,
    win: state.win,
    phase: state.phase,
    board: state.board.slice(),
    turn: state.turn,
    lastMove: state.lastMove,
    winnerColor: state.winnerColor,
    winLine: state.winLine ? state.winLine.slice() : null,
    yourColor: color,
    startedAt: state.startedAt,
    deadlineAt: state.deadlineAt,
    finishedAt: state.finishedAt,
    finishReason: state.finishReason,
    players: Object.entries(state.seats).map(([id, seat]) => ({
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
    winner: winnerPlayerId(state),
    winnerColor: state.winnerColor,
    finishReason: state.finishReason,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    secret: null,
    players: Object.entries(state.seats).map(([id, seat]) => ({
      id,
      attempts: [],
      solvedAt: seat === state.winnerColor ? state.finishedAt : null,
    })),
  };
}

module.exports = {
  RUNTIME_API: 1,
  EMPTY,
  BLACK,
  WHITE,
  colorName,
  checkFiveAt,
  createState,
  applyMove,
  enlist,
  retire,
  tick,
  view,
  isFinished,
  summary,
  seatOf,
  normalizeMove,
};

/**
 * Gomoku (Five in a Row) — a built-in, browser-hosted game.
 *
 * Contract: docs/promptplay-platform.md §4 "Client (browser) runtime" (`runtime: "browser-1"`,
 * `host: "browser"`). The rules are 100% deterministic and run entirely in the browser — no model,
 * no network, no runtime. The opponent is a minimax + alpha-beta search over a heuristic board
 * evaluation, so the solo game keeps working even when the evroc runtime and the LLM are down.
 *
 *   createState({ difficulty }) -> state (ready)
 *   start(state)                -> state (playing)
 *   place(state, index)         -> state (the human drops a black stone)
 *   aiTurn(state, rng)          -> state (the AI answers with a white stone)
 *   bestMove(state, rng)        -> index (for the local "hint" button)
 *   isFinished(state)           -> boolean
 *   winnerLine(state)           -> indices of the winning run, or null
 *   score(state)                -> 1 when the human won, else 0
 *   summary(state)              -> result for the round-end card
 *
 * Randomness (`rng`) is always passed in — never `Math.random()` inside the rules (D6) — so a whole
 * game is reproducible from a seed in `node --test`. Time, canvas and audio live only in `mount()`.
 *
 * The UMD wrapper lets the same file be `require`d by tests and loaded as a plain `<script>` on
 * `/gomoku` (the site runs without a bundler, like `scripts/games/dino/dino.js`).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanGomoku = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const RUNTIME_API = "browser-1";

  const EMPTY = 0;
  const HUMAN = 1; // black, moves first
  const AI = 2; // white

  /** Metadata the catalogue lists; kept identical to scripts/games/catalog.js (test-guarded). */
  const manifest = {
    id: "gomoku",
    host: "browser",
    runtime: RUNTIME_API,
    name: "Gomoku",
    summary: "Get five stones in a row against a rule-based AI — easy, medium or hard, all in your browser.",
    author: { type: "builtin", id: "fyelan" },
    players: { min: 1, max: 1 },
    mode: "solo",
  };

  /** Board tuning. Rendering sizes live in mount(); this half only needs the grid dimensions. */
  const CONFIG = {
    size: 15,
    win: 5,
  };

  /**
   * Difficulty presets. `depth` is the minimax ply, `breadth` how many candidate moves are searched,
   * `blunder` the chance an easy AI picks a merely decent move, `blockWin` whether it stops an
   * immediate human five. Hard searches deep enough to spot open threes and double threats.
   */
  const DIFFICULTIES = {
    easy: { depth: 0, breadth: 8, blunder: 0.45, blockWin: false },
    medium: { depth: 2, breadth: 10, blunder: 0.15, blockWin: true },
    hard: { depth: 4, breadth: 10, blunder: 0, blockWin: true },
  };

  const DIRS = [
    [0, 1], // horizontal
    [1, 0], // vertical
    [1, 1], // diagonal ↘
    [1, -1], // diagonal ↙
  ];

  const WIN_SCORE = 1_000_000_000;

  /**
   * A soft looping arpeggio for the background — pure data + a Hz helper. The audio graph and the
   * clock live in mount() only, so nothing here needs a browser to test. MIDI note numbers; `null`
   * means "rest".
   */
  const MUSIC = {
    step: 0.17, // seconds per step; 16 steps ≈ 2.7 s loop
    bass: [45, null, null, null, 41, null, null, null, 48, null, null, null, 43, null, null, null],
    lead: [72, 76, 79, 76, 69, 72, 76, 72, 72, 76, 81, 76, 71, 74, 79, 74],
    hat: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
  };

  function hz(midi) {
    return 440 * Math.pow(2, (midi - 69) / 12);
  }

  function inBounds(row, col, size) {
    return row >= 0 && row < size && col >= 0 && col < size;
  }

  function idxOf(row, col, size) {
    return row * size + col;
  }

  function rowOf(index, size) {
    return Math.floor(index / size);
  }

  function colOf(index, size) {
    return index % size;
  }

  /**
   * The contiguous run of `color` through `index` in every direction, or null when none reaches
   * `win`. Returns the longest run's full list of indices (used both to detect a win and to
   * highlight it on the board).
   */
  function checkFiveAt(board, size, win, index, color) {
    const r0 = rowOf(index, size);
    const c0 = colOf(index, size);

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

  /** Scan the whole board for a winner — used by tests and as a fallback terminal check. */
  function findWinner(board, size, win) {
    for (let index = 0; index < board.length; index += 1) {
      const color = board[index];
      if (color === EMPTY) continue;
      const line = checkFiveAt(board, size, win, index, color);
      if (line) return { winner: color, line };
    }
    return null;
  }

  function createState({ difficulty = "medium", size = CONFIG.size, win = CONFIG.win } = {}) {
    return {
      gameId: manifest.id,
      size,
      win,
      board: new Array(size * size).fill(EMPTY),
      turn: HUMAN,
      phase: "ready", // ready → playing → over
      winner: EMPTY,
      winLine: null,
      lastMove: null,
      moves: 0,
      difficulty: DIFFICULTIES[difficulty] ? difficulty : "medium",
      finishedReason: null,
    };
  }

  function start(state) {
    if (state.phase !== "ready") return state;
    return { ...state, phase: "playing" };
  }

  function isFinished(state) {
    return state.phase === "over";
  }

  function winnerLine(state) {
    return state.winLine ? state.winLine.slice() : null;
  }

  function score(state) {
    return state.winner === HUMAN ? 1 : 0;
  }

  /** Drop a stone for `color` at an empty `index`, then settle turn / win / draw. Pure. */
  function putStone(state, index, color) {
    const board = state.board.slice();
    board[index] = color;
    const line = checkFiveAt(board, state.size, state.win, index, color);
    const next = { ...state, board, lastMove: index, moves: state.moves + 1 };

    if (line) {
      next.phase = "over";
      next.winner = color;
      next.winLine = line;
      next.finishedReason = "five";
      return next;
    }
    if (next.moves >= state.size * state.size) {
      next.phase = "over";
      next.winner = EMPTY;
      next.finishedReason = "draw";
      return next;
    }
    next.turn = color === HUMAN ? AI : HUMAN;
    return next;
  }

  /** The human places a black stone. Anything illegal (wrong turn, occupied, finished) is a no-op. */
  function place(state, index) {
    if (state.phase !== "playing" || state.turn !== HUMAN) return state;
    if (!Number.isInteger(index) || index < 0 || index >= state.board.length) return state;
    if (state.board[index] !== EMPTY) return state;
    return putStone(state, index, HUMAN);
  }

  // ── Evaluation ──────────────────────────────────────────────────────────────

  /** Score a single colour's runs by length and open ends (a classic gomoku heuristic). */
  function patternScore(length, openEnds, win) {
    if (length >= win) return 10_000_000;
    if (length === win - 1) return openEnds === 2 ? 1_000_000 : openEnds === 1 ? 120_000 : 0;
    if (length === win - 2) return openEnds === 2 ? 50_000 : openEnds === 1 ? 6_000 : 0;
    if (length === win - 3) return openEnds === 2 ? 3_000 : openEnds === 1 ? 400 : 0;
    if (length === win - 4) return openEnds === 2 ? 250 : openEnds === 1 ? 40 : 0;
    if (length === win - 5) return openEnds === 2 ? 20 : openEnds === 1 ? 5 : 0;
    return 0;
  }

  function evaluateColor(board, size, win, color) {
    let total = 0;
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (board[idxOf(r, c, size)] !== color) continue;
        for (const [dr, dc] of DIRS) {
          const pr = r - dr;
          const pc = c - dc;
          if (inBounds(pr, pc, size) && board[idxOf(pr, pc, size)] === color) continue; // not a run start

          let length = 0;
          let rr = r;
          let cc = c;
          while (inBounds(rr, cc, size) && board[idxOf(rr, cc, size)] === color) {
            length += 1;
            rr += dr;
            cc += dc;
          }
          let openEnds = 0;
          if (inBounds(pr, pc, size) && board[idxOf(pr, pc, size)] === EMPTY) openEnds += 1;
          if (inBounds(rr, cc, size) && board[idxOf(rr, cc, size)] === EMPTY) openEnds += 1;
          total += patternScore(length, openEnds, win);
        }
      }
    }
    return total;
  }

  /** Board value from the AI's perspective: its own patterns minus the human's. */
  function evaluateBoard(board, size, win) {
    return evaluateColor(board, size, win, AI) - evaluateColor(board, size, win, HUMAN);
  }

  /** True when placing `color` at `index` makes an immediate five (the board is restored). */
  function makesFive(board, size, win, index, color) {
    if (board[index] !== EMPTY) return false;
    board[index] = color;
    const line = checkFiveAt(board, size, win, index, color);
    board[index] = EMPTY;
    return Boolean(line);
  }

  /** Empty cells within `radius` of any stone; the centre alone on an empty board. */
  function candidateIndices(board, size, radius = 2) {
    let hasStone = false;
    for (let i = 0; i < board.length; i += 1) {
      if (board[i] !== EMPTY) {
        hasStone = true;
        break;
      }
    }
    if (!hasStone) {
      const centre = Math.floor(size / 2);
      return [idxOf(centre, centre, size)];
    }

    const seen = new Set();
    const out = [];
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (board[idxOf(r, c, size)] === EMPTY) continue;
        for (let dr = -radius; dr <= radius; dr += 1) {
          for (let dc = -radius; dc <= radius; dc += 1) {
            const nr = r + dr;
            const nc = c + dc;
            if (!inBounds(nr, nc, size)) continue;
            const ni = idxOf(nr, nc, size);
            if (board[ni] === EMPTY && !seen.has(ni)) {
              seen.add(ni);
              out.push(ni);
            }
          }
        }
      }
    }
    return out;
  }

  /** Rank a move by how much it would help the AI minus how much it would help the human. */
  function moveScore(board, size, win, index) {
    const baseline = evaluateBoard(board, size, win);
    board[index] = AI;
    const forMe = evaluateBoard(board, size, win) - baseline;
    board[index] = HUMAN;
    const forThem = evaluateBoard(board, size, win) - baseline;
    board[index] = EMPTY;
    return forMe - forThem;
  }

  function orderCandidates(board, size, win, candidates) {
    return candidates
      .map((index) => ({ index, score: moveScore(board, size, win, index) }))
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.index);
  }

  /**
   * A cheap ordering for the search tree (neighbour count only, no board evaluation). The root
   * move still uses the full `orderCandidates`; inside the tree this keeps depth-4 fast in a
   * browser on modest hardware.
   */
  function quickOrder(board, size, candidates, breadth) {
    const scored = candidates.map((index) => {
      const r = rowOf(index, size);
      const c = colOf(index, size);
      let score = 0;
      for (let dr = -1; dr <= 1; dr += 1) {
        for (let dc = -1; dc <= 1; dc += 1) {
          if (dr === 0 && dc === 0) continue;
          const nr = r + dr;
          const nc = c + dc;
          if (inBounds(nr, nc, size) && board[idxOf(nr, nc, size)] !== EMPTY) score += 1;
        }
      }
      return { index, score };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, breadth).map((entry) => entry.index);
  }

  // ── Minimax with alpha-beta ──────────────────────────────────────────────────

  function minimax(board, size, win, depth, breadth, alpha, beta, isMax) {
    if (depth === 0) return evaluateBoard(board, size, win);

    const candidates = candidateIndices(board, size);
    if (candidates.length === 0) return evaluateBoard(board, size, win);
    const ordered = quickOrder(board, size, candidates, breadth);

    if (isMax) {
      let best = -Infinity;
      for (const index of ordered) {
        board[index] = AI;
        const line = checkFiveAt(board, size, win, index, AI);
        const value = line ? WIN_SCORE + depth : minimax(board, size, win, depth - 1, breadth, alpha, beta, false);
        board[index] = EMPTY;
        if (value > best) best = value;
        if (best > alpha) alpha = best;
        if (alpha >= beta) break;
      }
      return best;
    }

    let best = Infinity;
    for (const index of ordered) {
      board[index] = HUMAN;
      const line = checkFiveAt(board, size, win, index, HUMAN);
      const value = line ? -(WIN_SCORE + depth) : minimax(board, size, win, depth - 1, breadth, alpha, beta, true);
      board[index] = EMPTY;
      if (value < best) best = value;
      if (best < beta) beta = best;
      if (alpha >= beta) break;
    }
    return best;
  }

  function greedyMove(state, candidates, config, rng) {
    const scored = candidates
      .map((index) => {
        const board = state.board.slice();
        board[index] = AI;
        return { index, score: evaluateBoard(board, state.size, state.win) };
      })
      .sort((a, b) => b.score - a.score);

    if (rng && scored.length > 1 && rng() < config.blunder) {
      const span = Math.min(3, scored.length - 1);
      return scored[1 + Math.floor(rng() * span)].index;
    }
    return scored[0].index;
  }

  function minimaxMove(state, candidates, config) {
    const ordered = orderCandidates(state.board, state.size, state.win, candidates).slice(0, config.breadth);
    let best = ordered[0];
    let bestScore = -Infinity;
    let alpha = -Infinity;

    for (const index of ordered) {
      const board = state.board.slice();
      board[index] = AI;
      const line = checkFiveAt(board, state.size, state.win, index, AI);
      const value = line
        ? WIN_SCORE + config.depth
        : minimax(board, state.size, state.win, config.depth - 1, config.breadth, alpha, Infinity, false);
      if (value > bestScore) {
        bestScore = value;
        best = index;
      }
      if (bestScore > alpha) alpha = bestScore;
    }
    return best;
  }

  /** Pick a move for the given difficulty. Deterministic given `state` + `rng`. */
  function chooseMove(state, difficulty, rng) {
    const config = DIFFICULTIES[difficulty] || DIFFICULTIES.medium;
    const candidates = candidateIndices(state.board, state.size);
    if (candidates.length === 0) return -1;

    // Always take an immediate win, at every difficulty.
    for (const index of candidates) {
      if (makesFive(state.board, state.size, state.win, index, AI)) return index;
    }

    // Block an immediate human five when the difficulty allows it.
    if (config.blockWin) {
      const threats = candidates.filter((index) => makesFive(state.board, state.size, state.win, index, HUMAN));
      if (threats.length > 0) return threats[0];
    }

    if (config.depth <= 0) return greedyMove(state, candidates, config, rng);
    return minimaxMove(state, candidates, config);
  }

  /** chooseMove specialised for an arbitrary colour (used by the local hint). */
  function chooseMoveFor(state, color, config, rng) {
    const other = color === AI ? HUMAN : AI;
    const candidates = candidateIndices(state.board, state.size);
    if (candidates.length === 0) return -1;

    for (const index of candidates) {
      if (makesFive(state.board, state.size, state.win, index, color)) return index;
    }
    const threats = candidates.filter((index) => makesFive(state.board, state.size, state.win, index, other));
    if (threats.length > 0) return threats[0];

    if (config.depth <= 0) return greedyMove(state, candidates, config, rng);
    return minimaxMove(state, candidates, config);
  }

  /** The AI answers. A no-op unless it is actually the AI's turn. */
  function aiTurn(state, rng) {
    if (state.phase !== "playing" || state.turn !== AI) return state;
    const index = chooseMove(state, state.difficulty, rng);
    if (index < 0) return state;
    return putStone(state, index, AI);
  }

  /** The local "hint": the strongest move for the human, using the hard search with no blunder. */
  function bestMove(state, rng) {
    if (state.phase !== "playing" || state.turn !== HUMAN) return -1;
    return chooseMoveFor(state, HUMAN, DIFFICULTIES.hard, rng);
  }

  function summary(state) {
    return {
      gameId: manifest.id,
      winner: state.winner,
      humanWon: state.winner === HUMAN,
      draw: state.finishedReason === "draw",
      difficulty: state.difficulty,
      moves: state.moves,
      winLine: winnerLine(state),
    };
  }

  function mount(doc, win) {
    const canvas = doc.getElementById("gomoku-canvas");
    if (!canvas || typeof canvas.getContext !== "function") return { getState: () => null };

    const ctx = canvas.getContext("2d");
    const statusEl = doc.getElementById("gomoku-status");
    const resultPanel = doc.getElementById("gomoku-result");
    const resultText = doc.getElementById("gomoku-result-text");
    const soundBtn = doc.getElementById("gomoku-sound");
    const restartBtn = doc.getElementById("gomoku-restart");
    const hintBtn = doc.getElementById("gomoku-hint");
    const inviteBtn = doc.getElementById("gomoku-invite");
    const endBtn = doc.getElementById("gomoku-end");
    const scoreMatches = doc.getElementById("gomoku-score-matches");
    const scoreList = doc.getElementById("gomoku-score-list");
    const scoreReset = doc.getElementById("gomoku-score-reset");
    const guide = doc.getElementById("gomoku-guide");
    const stage = doc.getElementById("gomoku-stage") || canvas;
    const diffButtons = Array.from(doc.querySelectorAll("[data-difficulty]"));
    const i18n = win.FyelanI18n;
    const t = (key) => (i18n ? i18n.translate(doc.documentElement.lang, key) : key);

    const LOGICAL = 600; // logical canvas size; scaled to the screen by the CSS aspect-ratio
    const PAD = 26;
    const size = CONFIG.size;
    const gap = (LOGICAL - PAD * 2) / (size - 1);

    const dpr = Math.max(1, Math.min(3, win.devicePixelRatio || 1));
    canvas.width = LOGICAL * dpr;
    canvas.height = LOGICAL * dpr;
    canvas.style.aspectRatio = "1 / 1";
    ctx.scale(dpr, dpr);

    function readColors() {
      const cs = win.getComputedStyle(doc.documentElement);
      const get = (name, fallback) => (cs.getPropertyValue(name) || "").trim() || fallback;
      return {
        accent: get("--accent", "#e85d3f"),
        muted: get("--text-muted", "#5e687b"),
        border: get("--border", "#e6eaf1"),
        stage: get("--bg-muted", "#f6f8fc"),
        text: get("--text", "#172033"),
        board: get("--gomoku-board", "#e7c88c"),
        line: get("--gomoku-line", "#7d5b32"),
        win: get("--accent", "#e85d3f"),
      };
    }
    let colors = readColors();

    let state = createState({ difficulty: "medium" });
    let difficulty = "medium";
    let hintIndex = null;
    let hintAt = -100000;
    let lastMoveAt = -100000;
    let raf = 0;
    let paused = false;
    const rng = win.Math.random;
    const clock = () => (win.performance && win.performance.now ? win.performance.now() : 0);

    // ── Scoreboard: the shared standard (scripts/scoreboard.js), persisted per game in localStorage ──
    const scoreboard = win.FyelanScoreboard || null;
    const scoreStore = win.localStorage || null;
    const scoreKey = scoreboard ? scoreboard.storageKey("gomoku") : "fyelan:score:gomoku";
    function freshScores() {
      return scoreboard ? scoreboard.create([{ id: "you", name: "you" }, { id: "ai", name: "ai" }]) : null;
    }
    let scores = (scoreboard && scoreStore && scoreboard.load(scoreStore, scoreKey)) || freshScores();

    // ── Audio: a synthesized loop + stone/win/lose SFX, created on the first gesture ──
    // No asset files and no network: oscillators + a noise buffer, so the fallback game works offline.
    const MUSIC_GAIN = 0.28;
    let soundOn = true;
    let audio = null;
    let musicOn = false;
    let musicTimer = 0;
    let musicIndex = 0;
    let nextNoteTime = 0;

    function ensureAudio() {
      if (audio) return audio;
      const AC = win.AudioContext || win.webkitAudioContext;
      if (!AC) return null;
      const ac = new AC();
      const master = ac.createGain();
      master.gain.value = 0.85;
      master.connect(ac.destination);
      const music = ac.createGain();
      music.gain.value = MUSIC_GAIN;
      music.connect(master);
      const sfx = ac.createGain();
      sfx.gain.value = 0.9;
      sfx.connect(master);
      const noise = ac.createBuffer(1, Math.floor(ac.sampleRate * 0.4), ac.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
      audio = { ac, master, music, sfx, noise };
      return audio;
    }

    function tone(dest, freq, time, dur, type, vol) {
      const ac = audio.ac;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, time);
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(vol, time + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + dur);
      osc.connect(gain).connect(dest);
      osc.start(time);
      osc.stop(time + dur + 0.02);
    }

    function scheduleStep(index, time) {
      const bass = MUSIC.bass[index % MUSIC.bass.length];
      if (bass != null) tone(audio.music, hz(bass), time, MUSIC.step * 3.4, "triangle", 0.5);
      const lead = MUSIC.lead[index % MUSIC.lead.length];
      if (lead != null) tone(audio.music, hz(lead), time, MUSIC.step * 0.9, "triangle", 0.14);
      if (MUSIC.hat[index % MUSIC.hat.length]) {
        const ac = audio.ac;
        const src = ac.createBufferSource();
        src.buffer = audio.noise;
        const hp = ac.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 6500;
        const gain = ac.createGain();
        gain.gain.setValueAtTime(0.06, time);
        gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
        src.connect(hp).connect(gain).connect(audio.music);
        src.start(time);
        src.stop(time + 0.06);
      }
    }

    function tickMusic() {
      const a = audio;
      if (!a || !musicOn || !soundOn || paused) return;
      while (nextNoteTime < a.ac.currentTime + 0.12) {
        scheduleStep(musicIndex, nextNoteTime);
        nextNoteTime += MUSIC.step;
        musicIndex = (musicIndex + 1) % MUSIC.lead.length;
      }
    }

    function startMusic() {
      if (!soundOn) return;
      const a = ensureAudio();
      if (!a) return;
      if (a.ac.state === "suspended") a.ac.resume();
      a.music.gain.setTargetAtTime(MUSIC_GAIN, a.ac.currentTime, 0.05);
      if (musicOn) return;
      musicOn = true;
      musicIndex = 0;
      nextNoteTime = a.ac.currentTime + 0.06;
      if (!musicTimer) musicTimer = win.setInterval(tickMusic, 25);
    }

    function stopMusic() {
      musicOn = false;
      if (musicTimer) {
        win.clearInterval(musicTimer);
        musicTimer = 0;
      }
    }

    function playPlace() {
      if (!soundOn) return;
      const a = ensureAudio();
      if (!a) return;
      const now = a.ac.currentTime;
      const osc = a.ac.createOscillator();
      const gain = a.ac.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(320, now);
      osc.frequency.exponentialRampToValueAtTime(180, now + 0.08);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.5, now + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
      osc.connect(gain).connect(a.sfx);
      osc.start(now);
      osc.stop(now + 0.14);
    }

    function playJingle(won) {
      if (!soundOn) return;
      const a = ensureAudio();
      if (!a) return;
      const now = a.ac.currentTime;
      const notes = won ? [523, 659, 784, 1046] : [440, 392, 311, 233];
      notes.forEach((f, i) => tone(a.sfx, f, now + i * 0.13, 0.16, "square", 0.4));
    }

    function roundRect(c, x, y, w, h, r) {
      const radius = Math.min(r, w / 2, h / 2);
      c.beginPath();
      c.moveTo(x + radius, y);
      c.arcTo(x + w, y, x + w, y + h, radius);
      c.arcTo(x + w, y + h, x, y + h, radius);
      c.arcTo(x, y + h, x, y, radius);
      c.arcTo(x, y, x + w, y, radius);
      c.closePath();
    }

    function centerOf(index) {
      return { x: PAD + colOf(index, size) * gap, y: PAD + rowOf(index, size) * gap };
    }

    function pointToIndex(px, py) {
      const c = Math.round((px - PAD) / gap);
      const r = Math.round((py - PAD) / gap);
      if (!inBounds(r, c, size)) return -1;
      const cx = PAD + c * gap;
      const cy = PAD + r * gap;
      if (Math.hypot(px - cx, py - cy) > gap * 0.55) return -1;
      return idxOf(r, c, size);
    }

    function starPoints() {
      if (size === 15) return [[3, 3], [3, 11], [11, 3], [11, 11], [7, 7]];
      if (size === 13) return [[3, 3], [3, 9], [9, 3], [9, 9], [6, 6]];
      if (size === 19) return [[3, 3], [3, 9], [3, 15], [9, 3], [9, 15], [15, 3], [15, 9], [15, 15], [9, 9]];
      return [];
    }

    function drawStone(index, color, scale) {
      const { x, y } = centerOf(index);
      const radius = gap * 0.44 * scale;
      ctx.beginPath();
      ctx.arc(x, y + 1.5, radius, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(0,0,0,0.16)";
      ctx.fill();

      const grad = ctx.createRadialGradient(x - radius * 0.35, y - radius * 0.35, radius * 0.2, x, y, radius);
      if (color === HUMAN) {
        grad.addColorStop(0, "#4a5568");
        grad.addColorStop(1, "#141922");
      } else {
        grad.addColorStop(0, "#ffffff");
        grad.addColorStop(1, "#cbd3e0");
      }
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = color === HUMAN ? "rgba(0,0,0,0.5)" : "rgba(80,90,110,0.5)";
      ctx.stroke();
    }

    function draw(now) {
      ctx.clearRect(0, 0, LOGICAL, LOGICAL);

      const origin = PAD - gap * 0.5;
      const span = (size - 1) * gap + gap;
      ctx.fillStyle = colors.board;
      roundRect(ctx, origin, origin, span, span, 12);
      ctx.fill();

      ctx.strokeStyle = colors.line;
      ctx.lineWidth = 1;
      ctx.beginPath();
      const last = PAD + (size - 1) * gap;
      for (let i = 0; i < size; i += 1) {
        const p = PAD + i * gap;
        ctx.moveTo(PAD, p);
        ctx.lineTo(last, p);
        ctx.moveTo(p, PAD);
        ctx.lineTo(p, last);
      }
      ctx.stroke();

      ctx.fillStyle = colors.line;
      for (const [r, c] of starPoints()) {
        ctx.beginPath();
        ctx.arc(PAD + c * gap, PAD + r * gap, 3, 0, Math.PI * 2);
        ctx.fill();
      }

      for (let i = 0; i < state.board.length; i += 1) {
        const color = state.board[i];
        if (color === EMPTY) continue;
        let scale = 1;
        if (i === state.lastMove) {
          const p = Math.max(0, Math.min(1, (now - lastMoveAt) / 170));
          scale = 0.45 + 0.55 * (1 - Math.pow(1 - p, 3));
        }
        drawStone(i, color, scale);
      }

      if (state.lastMove != null && state.phase !== "ready") {
        const { x, y } = centerOf(state.lastMove);
        ctx.strokeStyle = colors.accent;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, gap * 0.16, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (hintIndex != null && now - hintAt < 1800) {
        const { x, y } = centerOf(hintIndex);
        const pulse = 0.5 + 0.5 * Math.sin((now - hintAt) / 140);
        ctx.strokeStyle = colors.accent;
        ctx.lineWidth = 2.5;
        ctx.globalAlpha = 0.4 + 0.5 * pulse;
        ctx.beginPath();
        ctx.arc(x, y, gap * (0.36 + 0.16 * pulse), 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      if (state.winLine && state.winLine.length >= 2) {
        const a = centerOf(state.winLine[0]);
        const b = centerOf(state.winLine[state.winLine.length - 1]);
        const pulse = 0.5 + 0.5 * Math.sin(now / 210);
        ctx.strokeStyle = colors.win;
        ctx.lineWidth = 4 + 2 * pulse;
        ctx.globalAlpha = 0.55 + 0.35 * pulse;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.lineCap = "butt";
      }
    }

    function setStatus(key) {
      if (!statusEl) return;
      if (!key) {
        statusEl.textContent = "";
        return;
      }
      statusEl.dataset.i18n = key;
      statusEl.textContent = t(key);
    }

    function updateSoundButton() {
      if (!soundBtn) return;
      const key = soundOn ? "gomoku.soundOn" : "gomoku.soundOff";
      soundBtn.dataset.i18n = key;
      soundBtn.textContent = t(key);
      soundBtn.setAttribute("aria-pressed", String(soundOn));
    }

    function toggleSound() {
      soundOn = !soundOn;
      if (soundOn) {
        if (state.phase === "playing") startMusic();
      } else {
        stopMusic();
        if (audio) audio.music.gain.setTargetAtTime(0, audio.ac.currentTime, 0.03);
      }
      updateSoundButton();
    }

    function updateDiffButtons() {
      for (const button of diffButtons) {
        const active = button.dataset.difficulty === difficulty;
        button.setAttribute("aria-pressed", String(active));
        button.classList.toggle("is-active", active);
      }
    }

    function updateEndVisibility() {
      if (!endBtn) return;
      endBtn.hidden = state.phase !== "playing";
    }

    function renderScores() {
      if (scoreMatches) scoreMatches.textContent = scores ? `${t("gomoku.matches")}: ${scores.matches}` : "";
      if (!scoreList) return;
      scoreList.replaceChildren();
      if (!scoreboard || !scores) return;
      for (const entry of scoreboard.sorted(scores)) {
        const row = doc.createElement("li");
        row.className = "gomoku-score-row";
        const name = doc.createElement("span");
        name.className = "gomoku-score-name";
        name.textContent = entry.id === "you" ? t("gomoku.you") : entry.id === "ai" ? t("gomoku.ai") : entry.name;
        const stats = doc.createElement("span");
        stats.className = "gomoku-score-stats";
        stats.textContent = `${entry.wins} ${t("gomoku.wins")} · ${entry.played} ${t("gomoku.played")} · ${scoreboard.formatRate(entry.winRate)}`;
        row.append(name, stats);
        scoreList.append(row);
      }
    }

    function recordResult(winnerId) {
      // Report to the player's account too (D21): same-origin, silent when signed out or offline.
      if (win.FyelanProfile) {
        const result = winnerId === "you" ? "win" : winnerId === "ai" ? "loss" : "draw";
        win.FyelanProfile.record({ gameId: "gomoku", result, detail: difficulty });
      }
      if (!scoreboard || !scores) return;
      scores = scoreboard.record(scores, { playerIds: ["you", "ai"], winnerId });
      if (scoreStore) scoreboard.save(scoreStore, scoreKey, scores);
      renderScores();
    }

    function resetScores() {
      if (!scoreboard) return;
      if (win.confirm && !win.confirm(t("gomoku.confirmReset"))) return;
      scores = freshScores();
      if (scoreStore) scoreboard.save(scoreStore, scoreKey, scores);
      renderScores();
    }

    /** End the current game at any time — it is treated as a resignation and counts as a loss. */
    function resign() {
      if (state.phase !== "playing") return;
      if (win.confirm && !win.confirm(t("gomoku.confirmEnd"))) return;
      state = { ...state, phase: "over", winner: AI, winLine: null, finishedReason: "resign", finishedAt: clock() };
      finish("resign");
    }

    function showResult(textKey, modifier) {
      if (!resultPanel) return;
      resultPanel.classList.remove("is-win", "is-lose", "is-draw");
      if (modifier) resultPanel.classList.add(modifier);
      resultPanel.hidden = false;
      if (resultText) {
        resultText.dataset.i18n = textKey;
        resultText.textContent = t(textKey);
      }
    }

    function finish(reason) {
      stopMusic();
      const drew = state.winner === EMPTY;
      const won = state.winner === HUMAN;
      if (reason === "resign") showResult("gomoku.resigned", "is-lose");
      else if (drew) showResult("gomoku.draw", "is-draw");
      else if (won) showResult("gomoku.win", "is-win");
      else showResult("gomoku.lose", "is-lose");
      setStatus(null);
      playJingle(won);
      updateEndVisibility();
      recordResult(drew ? null : won ? "you" : "ai");
    }

    function newGame(nextDifficulty) {
      difficulty = DIFFICULTIES[nextDifficulty] ? nextDifficulty : difficulty;
      state = start(createState({ difficulty }));
      hintIndex = null;
      lastMoveAt = clock();
      if (guide) guide.hidden = true;
      if (resultPanel) {
        resultPanel.hidden = true;
        resultPanel.classList.remove("is-win", "is-lose", "is-draw");
      }
      setStatus("gomoku.yourTurn");
      updateDiffButtons();
      updateEndVisibility();
      startMusic();
    }

    function runAi() {
      if (state.phase !== "playing" || state.turn !== AI) return;
      state = aiTurn(state, rng);
      lastMoveAt = clock();
      playPlace();
      if (isFinished(state)) return finish();
      setStatus("gomoku.yourTurn");
      return undefined;
    }

    function humanMove(index) {
      if (state.phase !== "playing" || state.turn !== HUMAN) return;
      const before = state;
      state = place(state, index);
      if (state === before) return;
      lastMoveAt = clock();
      hintIndex = null;
      playPlace();
      if (isFinished(state)) return finish();
      setStatus("gomoku.aiTurn");
      win.setTimeout(runAi, 240);
      return undefined;
    }

    function doHint() {
      if (state.phase !== "playing" || state.turn !== HUMAN) return;
      const index = bestMove(state, rng);
      if (index >= 0) {
        hintIndex = index;
        hintAt = clock();
      }
    }

    // "Play with a friend": create a two-player Gomoku room on the runtime and open its shared
    // link. The page learns the runtime URL from /api/play/config, exactly like the room page does.
    async function createRoom() {
      if (!win.fetch || !win.location) return;
      // Leaving a game in progress needs a confirmation before we create a room and navigate away.
      if (state.phase === "playing" && win.confirm && !win.confirm(t("gomoku.confirmInvite"))) return;
      if (inviteBtn) inviteBtn.disabled = true;
      setStatus("gomoku.creating");
      try {
        let base = win.location.origin;
        try {
          const config = await win.fetch("/api/play/config", { headers: { accept: "application/json" } });
          if (config.ok) {
            const body = await config.json();
            if (body && body.playUrl) base = body.playUrl;
          }
        } catch {
          /* fall back to the page origin */
        }
        const response = await win.fetch(`${String(base).replace(/\/+$/, "")}/rooms`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ gameId: "gomoku" }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const created = await response.json();
        win.location.href = `/r/${created.code}`;
      } catch {
        if (inviteBtn) inviteBtn.disabled = false;
        setStatus("gomoku.inviteError");
      }
    }

    function onPointer(event) {
      if (state.phase === "ready") {
        newGame(difficulty);
        return;
      }
      if (state.phase !== "playing") return;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const px = ((event.clientX - rect.left) / rect.width) * LOGICAL;
      const py = ((event.clientY - rect.top) / rect.height) * LOGICAL;
      const index = pointToIndex(px, py);
      if (index >= 0) humanMove(index);
    }

    stage.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      onPointer(event);
    });

    for (const button of diffButtons) {
      button.addEventListener("click", (event) => {
        newGame(button.dataset.difficulty);
        if (event.currentTarget.blur) event.currentTarget.blur();
      });
    }
    if (restartBtn) {
      restartBtn.addEventListener("click", (event) => {
        newGame(difficulty);
        if (event.currentTarget.blur) event.currentTarget.blur();
      });
    }
    if (hintBtn) {
      hintBtn.addEventListener("click", (event) => {
        doHint();
        if (event.currentTarget.blur) event.currentTarget.blur();
      });
    }
    if (inviteBtn) {
      inviteBtn.addEventListener("click", (event) => {
        createRoom();
        if (event.currentTarget.blur) event.currentTarget.blur();
      });
    }
    if (endBtn) {
      endBtn.addEventListener("click", (event) => {
        resign();
        if (event.currentTarget.blur) event.currentTarget.blur();
      });
    }
    if (scoreReset) {
      scoreReset.addEventListener("click", (event) => {
        resetScores();
        if (event.currentTarget.blur) event.currentTarget.blur();
      });
    }
    if (soundBtn) {
      soundBtn.addEventListener("click", (event) => {
        toggleSound();
        if (event.currentTarget.blur) event.currentTarget.blur();
      });
    }

    function setPaused(value) {
      paused = value;
      if (!audio) return;
      if (value) {
        if (audio.ac.state === "running") audio.ac.suspend();
      } else {
        if (audio.ac.state === "suspended") audio.ac.resume();
        nextNoteTime = audio.ac.currentTime + 0.06;
      }
    }
    doc.addEventListener("visibilitychange", () => setPaused(doc.hidden));
    win.addEventListener("blur", () => setPaused(true));
    win.addEventListener("focus", () => setPaused(false));

    if (win.MutationObserver) {
      new win.MutationObserver(() => {
        colors = readColors();
      }).observe(doc.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    }

    function frame(ts) {
      raf = win.requestAnimationFrame(frame);
      if (!paused) draw(ts);
    }

    updateSoundButton();
    updateDiffButtons();
    renderScores();
    updateEndVisibility();
    raf = win.requestAnimationFrame(frame);

    return { getState: () => state, newGame, place: humanMove, hint: doHint, get difficulty() { return difficulty; } };





  }

  const api = {
    RUNTIME_API,
    manifest,
    CONFIG,
    DIFFICULTIES,
    EMPTY,
    HUMAN,
    AI,
    MUSIC,
    hz,
    inBounds,
    idxOf,
    checkFiveAt,
    findWinner,
    createState,
    start,
    place,
    aiTurn,
    chooseMove,
    bestMove,
    isFinished,
    winnerLine,
    score,
    summary,
    mount,
  };

  return api;
});

if (typeof window !== "undefined" && window.FyelanGomoku && window.FyelanGomoku.mount) {
  window.FyelanGomoku.mount(document, window);
}

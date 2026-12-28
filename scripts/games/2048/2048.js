/**
 * 2048 — a built-in, browser-hosted fallback game.
 *
 * Contract: docs/promptplay-platform.md §4 "Client (browser) runtime" (`runtime: "browser-1"`,
 * `host: "browser"`). A solo, turn-based slide-and-merge puzzle: no opponent and no clock, so the
 * whole ruleset is a few pure functions over a flat board.
 *
 *   createState({ seed })       -> state (ready, two starting tiles)
 *   start(state)                -> state (playing)
 *   move(state, direction, rng) -> state (slides, merges, spawns one tile, may finish)
 *   hasMove(state)              -> boolean (some direction would change the board)
 *   isFinished(state)           -> boolean
 *   score(state)                -> integer for the HUD
 *   summary(state)              -> result for the round-end card
 *
 * Randomness (`rng`) is always passed in — never `Math.random()` inside the rules (D6) — so a whole
 * run is reproducible from a seed in `node --test`. DOM, keys and audio live only in `mount()`.
 *
 * The UMD wrapper lets the same file be `require`d by tests and loaded as a plain `<script>` on
 * `/2048` (the site runs without a bundler, like `scripts/games/dino/dino.js`).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.Fyelan2048 = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const RUNTIME_API = "browser-1";

  /** Metadata the catalogue lists; kept identical to scripts/games/catalog.generated.js (test-guarded). */
  const manifest = {
    id: "2048",
    host: "browser",
    runtime: RUNTIME_API,
    name: "2048",
    summary: "Slide and merge tiles to reach 2048 — a solo puzzle that runs entirely in your browser.",
    author: { type: "builtin", id: "fyelan" },
    players: { min: 1, max: 1 },
    mode: "solo",
  };

  const CONFIG = {
    size: 4,
    startTiles: 2,
    winTile: 2048,
    twoChance: 0.9, // a spawned tile is a 2 with this probability, else a 4
  };

  const DIRECTIONS = ["left", "right", "up", "down"];

  /** The indices of one line (row or column), in the order a tile travels for `direction`. */
  function lineIndices(size, line, direction) {
    const out = [];
    for (let i = 0; i < size; i += 1) out.push(i);
    if (direction === "right" || direction === "down") out.reverse();
    return out.map((i) => {
      if (direction === "left" || direction === "right") return line * size + i;
      return i * size + line;
    });
  }

  /** Compact one line towards its leading edge; returns the new values and the score gained. */
  function collapseLine(values) {
    const tiles = values.filter((value) => value !== 0);
    const merged = [];
    let gained = 0;
    for (let i = 0; i < tiles.length; i += 1) {
      if (i + 1 < tiles.length && tiles[i] === tiles[i + 1]) {
        const next = tiles[i] * 2;
        merged.push(next);
        gained += next;
        i += 1;
      } else {
        merged.push(tiles[i]);
      }
    }
    while (merged.length < values.length) merged.push(0);
    return { values: merged, gained };
  }

  function bestTile(board) {
    return board.reduce((best, value) => (value > best ? value : best), 0);
  }

  /** True when at least one tile can slide or merge in some direction. */
  function hasMove(state) {
    const { board, size } = state;
    if (board.some((value) => value === 0)) return true;
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        const value = board[r * size + c];
        if (c + 1 < size && board[r * size + c + 1] === value) return true;
        if (r + 1 < size && board[(r + 1) * size + c] === value) return true;
      }
    }
    return false;
  }

  /** Put one random tile (2 or 4) on an empty cell. Mutates `board`; deterministic for `rng`. */
  function spawnTile(board, size, rng) {
    const empty = [];
    for (let i = 0; i < board.length; i += 1) if (board[i] === 0) empty.push(i);
    if (empty.length === 0) return;
    const cell = empty[Math.floor(rng() * empty.length)];
    board[cell] = rng() < CONFIG.twoChance ? 2 : 4;
  }

  function createState({ seed } = {}) {
    const size = CONFIG.size;
    const board = new Array(size * size).fill(0);
    // The opening draw uses a seeded rng so a test can replay the same opening.
    const rng = typeof seed === "number" ? mulberry(seed) : () => 0.5;
    for (let i = 0; i < CONFIG.startTiles; i += 1) spawnTile(board, size, rng);
    return {
      gameId: manifest.id,
      size,
      board,
      score: 0,
      best: bestTile(board),
      phase: "ready", // ready → playing → over
      won: false,
      moves: 0,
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

  function score(state) {
    return state.score;
  }

  /** Slide the board one way. Returns a new state; never mutates the input. */
  function move(state, direction, rng) {
    if (state.phase !== "playing") return state;
    if (!DIRECTIONS.includes(direction)) return state;
    if (typeof rng !== "function") throw new TypeError("move requires an rng function");

    const { size, board } = state;
    const next = board.slice();
    let gained = 0;

    for (let line = 0; line < size; line += 1) {
      const indices = lineIndices(size, line, direction);
      const values = indices.map((index) => board[index]);
      const result = collapseLine(values);
      gained += result.gained;
      result.values.forEach((value, i) => {
        next[indices[i]] = value;
      });
    }

    const moved = next.some((value, index) => value !== board[index]);
    if (!moved) return { ...state, moved: false };

    spawnTile(next, size, rng);

    const best = Math.max(state.best, bestTile(next));
    const won = state.won || best >= CONFIG.winTile;
    const finished = won || !hasMove({ size, board: next });

    return {
      ...state,
      board: next,
      score: state.score + gained,
      best,
      moves: state.moves + 1,
      won,
      phase: finished ? "over" : "playing",
      finishedReason: finished ? (won ? "2048" : "no_move") : null,
      moved: true,
    };
  }

  function summary(state) {
    return {
      gameId: manifest.id,
      score: state.score,
      best: state.best,
      moves: state.moves,
      won: state.won,
      finishReason: state.finishedReason,
    };
  }

  /** A tiny seeded generator for the opening draw only (tests pass their own rng to `move`). */
  function mulberry(seed) {
    let value = Number(seed) >>> 0;
    return function next() {
      value = (value + 0x6d2b79f5) >>> 0;
      let t = value;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const api = {
    RUNTIME_API,
    manifest,
    CONFIG,
    DIRECTIONS,
    createState,
    start,
    move,
    hasMove,
    isFinished,
    score,
    summary,
    collapseLine,
  };

  /**
   * The only part that needs a DOM: rendering the grid, keys, swipe, audio and the round-end card.
   * Everything it does to the state goes through the pure verbs above, so the game can be replayed
   * from a seed without a browser.
   */
  function mount(doc, win) {
    const grid = doc.getElementById("p2048-grid");
    if (!grid) return { getState: () => null };

    const scoreEl = doc.getElementById("p2048-score");
    const bestEl = doc.getElementById("p2048-best");
    const statusEl = doc.getElementById("p2048-status");
    const resultPanel = doc.getElementById("p2048-result");
    const resultText = doc.getElementById("p2048-result-text");
    const restartBtn = doc.getElementById("p2048-restart");
    const soundBtn = doc.getElementById("p2048-sound");
    const stage = doc.getElementById("p2048-stage") || grid;
    const i18n = win.FyelanI18n;
    const t = (key) => (i18n ? i18n.translate(doc.documentElement.lang, key) : key);
    const rng = win.Math.random;

    const CELLS = CONFIG.size * CONFIG.size;
    const cells = [];

    // Build the fixed grid once and only recolour the existing nodes on each render.
    grid.replaceChildren();
    for (let i = 0; i < CELLS; i += 1) {
      const cell = doc.createElement("div");
      cell.className = "p2048-cell";
      cell.dataset.index = String(i);
      grid.append(cell);
      cells.push(cell);
    }

    function readColors() {
      const cs = win.getComputedStyle(doc.documentElement);
      const get = (name, fallback) => (cs.getPropertyValue(name) || "").trim() || fallback;
      return {
        empty: get("--bg-muted", "#eef1f7"),
        text: get("--text", "#172033"),
        accent: get("--accent", "#e85d3f"),
      };
    }
    let colors = readColors();

    let state = createState();
    let best = 0;
    let soundOn = true;
    let audio = null;

    function ensureAudio() {
      if (audio) return audio;
      const AC = win.AudioContext || win.webkitAudioContext;
      if (!AC) return null;
      const ac = new AC();
      const master = ac.createGain();
      master.gain.value = 0.5;
      master.connect(ac.destination);
      audio = { ac, master };
      return audio;
    }

    function tone(freq, at, dur, type, vol) {
      const a = ensureAudio();
      if (!a) return;
      const osc = a.ac.createOscillator();
      const gain = a.ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(vol, at + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      osc.connect(gain).connect(a.master);
      osc.start(at);
      osc.stop(at + dur + 0.02);
    }

    function playCue(cue) {
      if (!soundOn) return;
      const a = ensureAudio();
      if (!a) return;
      if (a.ac.state === "suspended") a.ac.resume();
      const now = a.ac.currentTime + 0.01;
      if (cue === "slide") tone(220, now, 0.05, "sine", 0.18);
      else if (cue === "merge") {
        tone(440, now, 0.07, "triangle", 0.3);
        tone(660, now + 0.05, 0.07, "triangle", 0.26);
      } else if (cue === "win") {
        [523, 659, 784, 1046].forEach((f, i) => tone(f, now + i * 0.11, 0.14, "square", 0.32));
      } else if (cue === "lose") {
        [392, 311, 262].forEach((f, i) => tone(f, now + i * 0.13, 0.18, "triangle", 0.28));
      }
    }

    function tileColor(value) {
      // A deterministic ramp: low tiles cool, high tiles warm, 2048 the accent.
      if (value === 0) return colors.empty;
      if (value >= 2048) return colors.accent;
      const shades = {
        2: "#d9e2f0",
        4: "#c6d6ea",
        8: "#f2c48d",
        16: "#eaa86a",
        32: "#e88c5a",
        64: "#e06d4a",
        128: "#d4a23a",
        256: "#c98f2e",
        512: "#b67a24",
        1024: "#a26a20",
      };
      return shades[value] || "#8f5a1a";
    }

    function render() {
      for (let i = 0; i < cells.length; i += 1) {
        const value = state.board[i] || 0;
        const cell = cells[i];
        cell.textContent = value === 0 ? "" : String(value);
        cell.style.background = tileColor(value);
        cell.classList.toggle("is-empty", value === 0);
        cell.classList.toggle("is-win", value >= 2048);
      }
      if (scoreEl) scoreEl.textContent = String(state.score);
      if (bestEl) bestEl.textContent = String(Math.max(best, state.best));
    }

    function updateSoundButton() {
      if (!soundBtn) return;
      const key = soundOn ? "p2048.soundOn" : "p2048.soundOff";
      soundBtn.dataset.i18n = key;
      soundBtn.textContent = t(key);
      soundBtn.setAttribute("aria-pressed", String(soundOn));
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

    function showResult(key, modifier) {
      if (!resultPanel) return;
      resultPanel.classList.remove("is-win", "is-lose");
      if (modifier) resultPanel.classList.add(modifier);
      resultPanel.hidden = false;
      if (resultText) {
        resultText.dataset.i18n = key;
        resultText.textContent = t(key);
      }
    }

    function finish() {
      const won = state.won;
      showResult(won ? "p2048.win" : "p2048.lose", won ? "is-win" : "is-lose");
      setStatus(null);
      playCue(won ? "win" : "lose");
      if (win.FyelanProfile) {
        win.FyelanProfile.record({ gameId: "2048", result: "run", score: state.score, detail: state.finishedReason });
      }
    }

    function newGame() {
      state = start(createState());
      if (resultPanel) {
        resultPanel.hidden = true;
        resultPanel.classList.remove("is-win", "is-lose");
      }
      setStatus(null);
      render();
    }

    function slide(direction) {
      if (state.phase === "ready") state = start(state);
      if (state.phase !== "playing") return;
      const beforeScore = state.score;
      const beforePhase = state.phase;
      state = move(state, direction, rng);
      if (!state.moved) {
        if (isFinished(state) && beforePhase !== "over") finish();
        return;
      }
      playCue(state.score > beforeScore ? "merge" : "slide");
      render();
      if (isFinished(state)) finish();
      else setStatus(null);
    }

    const KEYS = {
      ArrowLeft: "left",
      ArrowRight: "right",
      ArrowUp: "up",
      ArrowDown: "down",
      a: "left",
      d: "right",
      w: "up",
      s: "down",
    };

    function onKey(event) {
      const key = event.key && event.key.length === 1 ? event.key.toLowerCase() : event.key;
      const direction = KEYS[key];
      if (!direction) return;
      const tag = event.target && event.target.tagName ? event.target.tagName.toLowerCase() : "";
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      slide(direction);
    }

    let touchX = null;
    let touchY = null;

    function onPointerDown(event) {
      touchX = event.clientX;
      touchY = event.clientY;
    }

    function onPointerUp(event) {
      if (touchX === null || touchY === null) return;
      const dx = event.clientX - touchX;
      const dy = event.clientY - touchY;
      touchX = null;
      touchY = null;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
      if (Math.abs(dx) > Math.abs(dy)) slide(dx > 0 ? "right" : "left");
      else slide(dy > 0 ? "down" : "up");
    }

    win.addEventListener("keydown", onKey);
    stage.addEventListener("pointerdown", onPointerDown);
    stage.addEventListener("pointerup", onPointerUp);
    if (restartBtn) {
      restartBtn.addEventListener("click", (event) => {
        newGame();
        if (event.currentTarget && event.currentTarget.blur) event.currentTarget.blur();
      });
    }
    if (soundBtn) {
      soundBtn.addEventListener("click", (event) => {
        soundOn = !soundOn;
        updateSoundButton();
        if (event.currentTarget && event.currentTarget.blur) event.currentTarget.blur();
      });
    }

    if (win.MutationObserver) {
      new win.MutationObserver(() => {
        colors = readColors();
        render();
      }).observe(doc.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    }

    updateSoundButton();
    render();
    return { getState: () => state, newGame, slide, playCue };
  }

  api.mount = mount;
  return api;
});

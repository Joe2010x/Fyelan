/**
 * Snake — a built-in, browser-hosted fallback game.
 *
 * Contract: docs/promptplay-platform.md §4 "Client (browser) runtime" (`runtime: "browser-1"`,
 * `host: "browser"`). A real-time solo run: the snake advances on a fixed cadence and `step()`
 * consumes frames just like Dino's. `CONFIG.intervals` is the per-difficulty cadence.
 *
 *   createState({ difficulty, seed }) -> state (ready)
 *   start(state, rng)                -> state (running, first food placed)
 *   turn(state, direction)           -> state (no 180° reversal)
 *   step(state, dt, rng)             -> state (moves, eats, grows, or ends the run)
 *   isFinished(state)                -> boolean
 *   score(state)                     -> foods eaten
 *   summary(state)                   -> result for the round-end card
 *
 * `dt` and `rng` are always passed in — no `Date.now()` / `Math.random()` inside the rules (D6) —
 * so a whole run is reproducible from a seed in `node --test`. Clock, canvas and audio live only
 * in `mount()`.
 *
 * The UMD wrapper lets the same file be `require`d by tests and loaded as a plain `<script>` on
 * `/snake` (the site runs without a bundler, like `scripts/games/dino/dino.js`).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanSnake = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const RUNTIME_API = "browser-1";

  /** Metadata the catalogue lists; kept identical to scripts/games/catalog.generated.js (test-guarded). */
  const manifest = {
    id: "snake",
    host: "browser",
    runtime: RUNTIME_API,
    name: "Snake",
    summary: "Guide a snake to eat food and grow without hitting the wall or itself.",
    author: { type: "builtin", id: "fyelan" },
    players: { min: 1, max: 1 },
    mode: "solo",
  };

  /** Tuning. `size` is a 20×20 cell grid; intervals are seconds per snake move. */
  const CONFIG = {
    size: 20,
    startLength: 3,
    maxSeconds: 180,
    maxDt: 0.05,
    intervals: { easy: 0.2, medium: 0.15, hard: 0.1 },
    pointsPerFood: 1,
  };

  const DIFFICULTIES = ["easy", "medium", "hard"];

  function inBounds(point) {
    return point.x >= 0 && point.x < CONFIG.size && point.y >= 0 && point.y < CONFIG.size;
  }

  function sameCell(a, b) {
    return Boolean(a) && Boolean(b) && a.x === b.x && a.y === b.y;
  }

  function occupied(state, point) {
    return state.snake.some((part) => sameCell(part, point));
  }

  /** A free cell for the next food, or null when the snake fills the board. Deterministic for rng. */
  function placeFood(state, rng) {
    const free = [];
    for (let y = 0; y < CONFIG.size; y += 1) {
      for (let x = 0; x < CONFIG.size; x += 1) {
        if (!occupied(state, { x, y })) free.push({ x, y });
      }
    }
    if (free.length === 0) return null;
    return free[Math.floor(rng() * free.length)];
  }

  function createState({ difficulty = "medium", seed } = {}) {
    const level = DIFFICULTIES.includes(difficulty) ? difficulty : "medium";
    const y = Math.floor(CONFIG.size / 2);
    const x = Math.floor(CONFIG.size / 2);
    const snake = [];
    for (let i = 0; i < CONFIG.startLength; i += 1) snake.push({ x: x - (CONFIG.startLength - 1) + i, y });
    return {
      gameId: manifest.id,
      size: CONFIG.size,
      snake,
      direction: { x: 1, y: 0 },
      food: null,
      foodsEaten: 0,
      score: 0,
      elapsed: 0,
      moveTimer: 0,
      difficulty: level,
      moveInterval: CONFIG.intervals[level],
      phase: "ready", // ready → running → over
      finishedReason: null,
      finishedAt: null,
      version: 0,
      seed: typeof seed === "number" ? seed : null,
    };
  }

  /** Start the run: sets the phase and places the first food. Requires an injected rng. */
  function start(state, rng) {
    if (state.phase !== "ready") return state;
    if (typeof rng !== "function") throw new TypeError("start requires an rng function");
    const next = { ...state, phase: "running" };
    next.food = placeFood(next, rng);
    return next;
  }

  /** Point the snake in a new direction. A 180° reversal is refused; same direction is a no-op. */
  function turn(state, direction) {
    if (state.phase !== "running") return state;
    if (!direction || typeof direction.x !== "number" || typeof direction.y !== "number") return state;
    if (Math.abs(direction.x) + Math.abs(direction.y) !== 1) return state;
    if (direction.x === -state.direction.x && direction.y === -state.direction.y) return state;
    if (direction.x === state.direction.x && direction.y === state.direction.y) return state;
    return { ...state, direction: { x: direction.x, y: direction.y } };
  }

  function isFinished(state) {
    return state.phase === "over";
  }

  function score(state) {
    return state.score;
  }

  function finish(state, reason) {
    return { ...state, phase: "over", finishedReason: reason, finishedAt: state.elapsed };
  }

  /** Advance one frame. Pure: same inputs (+ same rng) give the same output. */
  function step(state, dt, rng) {
    if (state.phase !== "running") return state;
    if (!(dt > 0)) return state;
    if (typeof rng !== "function") throw new TypeError("step requires an rng function");

    const delta = Math.min(dt, CONFIG.maxDt);
    const elapsed = Math.min(CONFIG.maxSeconds, state.elapsed + delta);
    let moveTimer = state.moveTimer + delta;

    let next = { ...state, elapsed, moveTimer };
    let moved = false;

    while (moveTimer >= next.moveInterval && next.phase === "running") {
      moveTimer -= next.moveInterval;
      moved = true;
      next = advance(next, rng);
    }

    next.moveTimer = moveTimer;
    if (next.phase === "running" && elapsed >= CONFIG.maxSeconds) {
      next = finish(next, "deadline");
    }
    if (moved && next.phase === "running") next = { ...next, version: next.version + 1 };
    return next;
  }

  /** One snake move: slide the head, check walls/self, eat or drop the tail. */
  function advance(state, rng) {
    const head = state.snake[state.snake.length - 1];
    const newHead = { x: head.x + state.direction.x, y: head.y + state.direction.y };

    if (!inBounds(newHead)) return finish(state, "wall");
    // The tail cell is vacated this tick unless the snake eats, so it is not a collision.
    const body = state.snake.slice(0, -1);
    if (body.some((part) => sameCell(part, newHead))) return finish(state, "self");

    const ate = sameCell(newHead, state.food);
    const snake = ate ? [...state.snake, newHead] : [...state.snake.slice(1), newHead];

    const next = {
      ...state,
      snake,
      foodsEaten: state.foodsEaten + (ate ? 1 : 0),
      score: state.score + (ate ? CONFIG.pointsPerFood : 0),
    };
    if (ate) next.food = placeFood(next, rng);
    return next;
  }

  function summary(state) {
    return {
      gameId: manifest.id,
      score: state.score,
      length: state.snake.length,
      foodsEaten: state.foodsEaten,
      difficulty: state.difficulty,
      finishReason: state.finishedReason,
      durationMs: Math.round((state.finishedAt ?? state.elapsed) * 1000),
    };
  }

  const api = {
    RUNTIME_API,
    manifest,
    CONFIG,
    DIFFICULTIES,
    createState,
    start,
    turn,
    step,
    isFinished,
    score,
    summary,
    placeFood,
  };

  api.DIRECTIONS = {
    up: { x: 0, y: -1 },
    down: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
    right: { x: 1, y: 0 },
  };

  /**
   * The only part that needs a DOM: a 20×20 grid of cells, keyboard/swipe turns, audio, the guide
   * and the round-end card. The frame loop calls `step()` with the real clock and `Math.random`.
   */
  function mount(doc, win) {
    const grid = doc.getElementById("snake-grid");
    if (!grid) return { getState: () => null };

    const scoreEl = doc.getElementById("snake-score");
    const bestEl = doc.getElementById("snake-best");
    const statusEl = doc.getElementById("snake-status");
    const resultPanel = doc.getElementById("snake-result");
    const resultText = doc.getElementById("snake-result-text");
    const guide = doc.getElementById("snake-guide");
    const restartBtn = doc.getElementById("snake-restart");
    const soundBtn = doc.getElementById("snake-sound");
    const stage = doc.getElementById("snake-stage") || grid;
    const diffButtons = Array.from(doc.querySelectorAll("[data-difficulty]"));
    const i18n = win.FyelanI18n;
    const t = (key) => (i18n ? i18n.translate(doc.documentElement.lang, key) : key);
    const rng = win.Math.random;

    const size = CONFIG.size;
    const cells = [];
    grid.replaceChildren();
    for (let i = 0; i < size * size; i += 1) {
      const cell = doc.createElement("div");
      cell.className = "snake-cell";
      grid.append(cell);
      cells.push(cell);
    }

    let difficulty = "medium";
    let state = createState({ difficulty });
    let best = 0;
    let last = 0;
    let paused = false;
    let soundOn = true;
    let audio = null;
    let raf = 0;

    function ensureAudio() {
      if (audio) return audio;
      const AC = win.AudioContext || win.webkitAudioContext;
      if (!AC) return null;
      const ac = new AC();
      const master = ac.createGain();
      master.gain.value = 0.45;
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
      gain.gain.exponentialRampToValueAtTime(vol, at + 0.008);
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
      if (cue === "eat") {
        tone(660, now, 0.07, "square", 0.32);
        tone(880, now + 0.05, 0.08, "square", 0.28);
      } else if (cue === "over") {
        [440, 330, 220].forEach((f, i) => tone(f, now + i * 0.13, 0.18, "triangle", 0.3));
      }
    }

    function render() {
      const body = new Set(state.snake.map((part) => part.y * size + part.x));
      const head = state.snake[state.snake.length - 1];
      const headIndex = head ? head.y * size + head.x : -1;
      const foodIndex = state.food ? state.food.y * size + state.food.x : -1;
      for (let i = 0; i < cells.length; i += 1) {
        const cell = cells[i];
        let kind = "";
        if (i === foodIndex) kind = "food";
        else if (i === headIndex) kind = "head";
        else if (body.has(i)) kind = "body";
        cell.className = kind ? `snake-cell is-${kind}` : "snake-cell";
      }
      if (scoreEl) scoreEl.textContent = String(score(state));
      if (bestEl) bestEl.textContent = String(Math.max(best, score(state)));
    }

    function updateSoundButton() {
      if (!soundBtn) return;
      const key = soundOn ? "snake.soundOn" : "snake.soundOff";
      soundBtn.dataset.i18n = key;
      soundBtn.textContent = t(key);
      soundBtn.setAttribute("aria-pressed", String(soundOn));
    }

    function updateDiffButtons() {
      for (const button of diffButtons) {
        const active = button.dataset.difficulty === difficulty;
        button.setAttribute("aria-pressed", String(active));
        button.classList.toggle("is-active", active);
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

    function showResult() {
      if (!resultPanel) return;
      resultPanel.hidden = false;
      if (resultText) {
        const key = state.finishedReason === "deadline" ? "snake.timeUp" : "snake.gameOver";
        resultText.dataset.i18n = key;
        resultText.textContent = t(key);
      }
    }

    function finish() {
      best = Math.max(best, score(state));
      showResult();
      setStatus(null);
      playCue("over");
      if (win.FyelanProfile) {
        win.FyelanProfile.record({ gameId: "snake", result: "run", score: score(state), detail: state.finishedReason });
      }
    }

    function newGame(nextDifficulty) {
      difficulty = CONFIG.intervals[nextDifficulty] ? nextDifficulty : difficulty;
      state = createState({ difficulty });
      if (guide) guide.hidden = true;
      if (resultPanel) resultPanel.hidden = true;
      last = 0;
      updateDiffButtons();
      render();
    }

    function begin() {
      if (state.phase !== "ready") return;
      state = start(state, rng);
      if (guide) guide.hidden = true;
      render();
    }

    function turn(direction) {
      if (state.phase === "ready") begin();
      state = api.turn(state, direction);
      render();
    }

    function onKey(event) {
      const map = {
        ArrowUp: api.DIRECTIONS.up,
        ArrowDown: api.DIRECTIONS.down,
        ArrowLeft: api.DIRECTIONS.left,
        ArrowRight: api.DIRECTIONS.right,
        w: api.DIRECTIONS.up,
        s: api.DIRECTIONS.down,
        a: api.DIRECTIONS.left,
        d: api.DIRECTIONS.right,
      };
      const key = event.key && event.key.length === 1 ? event.key.toLowerCase() : event.key;
      const direction = map[key];
      if (!direction) return;
      const tag = event.target && event.target.tagName ? event.target.tagName.toLowerCase() : "";
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (state.phase === "over") {
        newGame(difficulty);
        return;
      }
      turn(direction);
    }

    let touchX = null;
    let touchY = null;

    function onPointerDown(event) {
      touchX = event.clientX;
      touchY = event.clientY;
      if (state.phase === "ready") begin();
    }

    function onPointerUp(event) {
      if (touchX === null || touchY === null) return;
      const dx = event.clientX - touchX;
      const dy = event.clientY - touchY;
      touchX = null;
      touchY = null;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
      if (Math.abs(dx) > Math.abs(dy)) turn(dx > 0 ? api.DIRECTIONS.right : api.DIRECTIONS.left);
      else turn(dy > 0 ? api.DIRECTIONS.down : api.DIRECTIONS.up);
    }

    function frame(ts) {
      raf = win.requestAnimationFrame(frame);
      if (!last) last = ts;
      const dt = (ts - last) / 1000;
      last = ts;
      if (paused || state.phase !== "running") return;
      const before = score(state);
      state = step(state, dt, rng);
      if (score(state) > before) playCue("eat");
      render();
      if (isFinished(state)) finish();
    }

    win.addEventListener("keydown", onKey);
    stage.addEventListener("pointerdown", onPointerDown);
    stage.addEventListener("pointerup", onPointerUp);
    if (restartBtn) {
      restartBtn.addEventListener("click", (event) => {
        newGame(difficulty);
        begin();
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
    for (const button of diffButtons) {
      button.addEventListener("click", (event) => {
        newGame(button.dataset.difficulty);
        if (event.currentTarget && event.currentTarget.blur) event.currentTarget.blur();
      });
    }

    function setPaused(value) {
      paused = value;
      last = 0;
    }

    doc.addEventListener("visibilitychange", () => setPaused(doc.hidden));
    win.addEventListener("blur", () => setPaused(true));
    win.addEventListener("focus", () => setPaused(false));

    if (win.MutationObserver) {
      new win.MutationObserver(() => render()).observe(doc.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }

    updateSoundButton();
    updateDiffButtons();
    render();
    if (win.requestAnimationFrame) raf = win.requestAnimationFrame(frame);
    return { getState: () => state, newGame, begin, turn };
  }

  api.mount = mount;
  return api;
});

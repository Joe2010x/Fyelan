// Compiled by Fyelan (engine-contract-2) — manifest/config are generated from the design.
export const manifest = {
  "id": "snake-20261210-0001",
  "host": "browser",
  "runtime": "browser-1",
  "name": "Snake",
  "summary": "Guide a snake to eat food and grow without hitting the wall or itself.",
  "author": {
    "type": "user",
    "id": "u-1",
    "level": 1,
    "stars": 0
  },
  "players": {
    "min": 1,
    "max": 1
  },
  "mode": "solo",
  "mechanic": "snake"
};
export const config = {
  "maxSeconds": 180,
  "scoringModel": "score",
  "seeded": true,
  "goal": {
    "kind": "collect",
    "target": 10
  },
  "board": {
    "layout": "grid",
    "size": 20
  },
  "input": "keyboard",
  "difficulty": [
    "easy",
    "medium",
    "hard"
  ],
  "pacing": {
    "matchSeconds": 180,
    "rematchSeconds": 5,
    "restartOnRefresh": true
  }
};
function createState() {
  const size = config.board.size;
  const startX = Math.floor(size / 2);
  const startY = Math.floor(size / 2);
  const snake = [
    { x: startX - 2, y: startY },
    { x: startX - 1, y: startY },
    { x: startX, y: startY },
  ];
  const difficulty = config.difficulty && config.difficulty[0] ? config.difficulty[0] : "easy";
  const intervalMap = { easy: 0.2, medium: 0.15, hard: 0.1 };
  const moveInterval = intervalMap[difficulty] || 0.2;
  return {
    phase: "ready",
    elapsed: 0,
    maxSeconds: config.maxSeconds,
    gameId: manifest.id,
    snake,
    direction: { dx: 1, dy: 0 },
    moveTimer: 0,
    moveInterval,
    food: null,
    foodsEaten: 0,
    target: config.goal && config.goal.target ? config.goal.target : 10,
  };
}
function start(state) {
  // place initial food
  const size = config.board.size;
  const rng = (() => {
    let seed = 0;
    for (let i = 0; i < manifest.id.length; i++) seed = (seed * 31 + manifest.id.charCodeAt(i)) >>> 0;
    return function () {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
  })();
  const occupied = new Set(state.snake.map(p => p.x + "," + p.y));
  let food;
  do {
    food = {
      x: Math.floor(rng() * size),
      y: Math.floor(rng() * size),
    };
  } while (occupied.has(food.x + "," + food.y));
  return { ...state, phase: "running", food };
}
function tap(state, x, y) {
  // No tap interaction for keyboard‑controlled snake
  return state;
}
function step(state, dt, rng) {
  if (state.phase !== "running") return state;
  const clampedDt = Math.min(dt, 0.05);
  let elapsed = Math.min(state.maxSeconds, state.elapsed + clampedDt);
  let moveTimer = state.moveTimer + clampedDt;
  let { snake, direction, food, foodsEaten, target, moveInterval } = state;
  const size = config.board.size;
  const occupiedSet = (set) => new Set(set.map(p => p.x + "," + p.y));
  while (moveTimer >= moveInterval && state.phase === "running") {
    moveTimer -= moveInterval;
    const head = snake[snake.length - 1];
    const newHead = { x: head.x + direction.dx, y: head.y + direction.dy };
    // wall collision
    if (newHead.x < 0 || newHead.x >= size || newHead.y < 0 || newHead.y >= size) {
      return { ...state, elapsed, moveTimer, phase: "over" };
    }
    // self collision
    const bodySet = occupiedSet(snake);
    if (bodySet.has(newHead.x + "," + newHead.y)) {
      return { ...state, elapsed, moveTimer, phase: "over" };
    }
    // move snake
    snake = snake.concat([newHead]);
    if (newHead.x === food.x && newHead.y === food.y) {
      foodsEaten += 1;
      // place new food
      const occupied = occupiedSet(snake);
      let newFood;
      do {
        newFood = {
          x: Math.floor(rng() * size),
          y: Math.floor(rng() * size),
        };
      } while (occupied.has(newFood.x + "," + newFood.y));
      food = newFood;
    } else {
      // remove tail
      snake = snake.slice(1);
    }
  }
  const phase = elapsed >= state.maxSeconds ? "over" : state.phase;
  return {
    ...state,
    elapsed,
    moveTimer,
    snake,
    food,
    foodsEaten,
    phase,
  };
}
function isFinished(state) {
  return state.phase === "over";
}
function score(state) {
  return state.foodsEaten;
}
function summary(state) {
  return {
    gameId: state.gameId,
    score: score(state),
    won: state.snake.length >= state.target,
    durationMs: Math.round(state.elapsed * 1000),
  };
}
function mount(doc, win, labels) {
  const surface = doc.getElementById("game-surface");
  const scoreEl = doc.getElementById("game-score");
  const restartBtn = doc.getElementById("game-restart");
  let state = start(createState());
  let raf = null;
  let last = null;
  let stopped = false;

  // deterministic RNG seeded from manifest.id
  let rngSeed = 0;
  for (let i = 0; i < manifest.id.length; i++) rngSeed = (rngSeed * 31 + manifest.id.charCodeAt(i)) >>> 0;
  function rng() {
    rngSeed = (rngSeed * 1664525 + 1013904223) >>> 0;
    return rngSeed / 4294967296;
  }

  // Build the grid ONCE and keep references: the frame loop only paints the cells (D59).
  const size = config.board.size;
  const cells = [];
  if (surface) {
    surface.textContent = "";
    const grid = doc.createElement("div");
    grid.setAttribute(
      "style",
      `display:grid;grid-template-columns:repeat(${size},1fr);gap:1px;width:100%;max-width:600px;aspect-ratio:${size}/${size};`
    );
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const cell = doc.createElement("div");
        cell.setAttribute("style", "background:#eee;width:100%;padding-top:100%;position:relative;");
        grid.appendChild(cell);
        cells.push(cell);
      }
    }
    surface.appendChild(grid);
  }

  function render() {
    if (!surface) return;
    const snakeSet = new Set(state.snake.map(p => p.x + "," + p.y));
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const cell = cells[y * size + x];
        if (!cell) continue;
        const key = x + "," + y;
        let bg = "#eee";
        if (snakeSet.has(key)) bg = "#4caf50";
        if (state.food && state.food.x === x && state.food.y === y) bg = "#f44336";
        cell.setAttribute("style", `background:${bg};width:100%;padding-top:100%;position:relative;`);
      }
    }
    if (scoreEl) scoreEl.textContent = "Score: " + score(state);
  }

  function handleKey(e) {
    if (state.phase !== "running") return;
    const dirMap = {
      ArrowUp: { dx: 0, dy: -1 },
      ArrowDown: { dx: 0, dy: 1 },
      ArrowLeft: { dx: -1, dy: 0 },
      ArrowRight: { dx: 1, dy: 0 },
    };
    const newDir = dirMap[e.key];
    if (!newDir) return;
    // prevent 180° turn
    if (state.snake.length > 1) {
      const head = state.snake[state.snake.length - 1];
      const neck = state.snake[state.snake.length - 2];
      if (head.x + newDir.dx === neck.x && head.y + newDir.dy === neck.y) return;
    }
    state = { ...state, direction: newDir };
  }

  function loop(time) {
    if (stopped) return;
    if (last == null) last = time;
    const dt = (time - last) / 1000;
    last = time;
    state = step(state, dt, rng);
    render();
    if (!isFinished(state)) {
      raf = win.requestAnimationFrame(loop);
    }
  }

  // D66: one restart path — the frame's restart button and the handle's restart() both reset the
  // state, hide the result and re-arm the loop (a finished match stopped it).
  function restart() {
    state = start(createState());
    last = null;
    render();
    if (stopped) return;
    if (raf) win.cancelAnimationFrame(raf);
    raf = win.requestAnimationFrame(loop);
  }

  if (restartBtn) {
    restartBtn.addEventListener("click", restart);
  }

  doc.addEventListener("keydown", handleKey);
  render();
  raf = win.requestAnimationFrame(loop);

  return {
    getState: () => state,
    restart,
    stop: () => {
      stopped = true;
      if (raf) win.cancelAnimationFrame(raf);
    },
  };
}
export { createState, start, tap, step, isFinished, score, summary, mount };

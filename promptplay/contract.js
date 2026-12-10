/**
 * The compiled-engine contract (D51): what the model writes, and what the server wraps.
 *
 * The model writes ONLY the engine functions; the server prepends the design-derived `manifest` and
 * `config` and appends the exports. That keeps the trusted metadata out of the model's hands and
 * makes the code panel the real artifact. The contract text is versioned: a prompt/model change is a
 * new version, and a build pins it.
 *
 * UMD: the Worker imports the API, the sandbox runner requires it, and the page tests can use it.
 */
(function (root, factory) {
  const api = factory(
    typeof module !== "undefined" ? require("./generate.js") : root.FyelanPromptPlayGenerate,
  );
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayContract = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (generate) {
  const CONTRACT_VERSION = "engine-contract-2";

  const REQUIRED_EXPORTS = [
    "createState",
    "start",
    "tap",
    "step",
    "isFinished",
    "score",
    "summary",
    "mount",
  ];

  /**
   * A compact, correct engine used as the shape reference in the prompt. It is deliberately a
   * different game from any spec: the model must write the spec's game, not copy this one.
   */
  const REFERENCE_ENGINE = `
function createState() {
  return { phase: "ready", elapsed: 0, maxSeconds: config.maxSeconds, gameId: manifest.id, hits: 0, board: Array(9).fill(0) };
}
function start(state) {
  return { ...state, phase: "running" };
}
function tap(state, x, y) {
  if (state.phase !== "running" || x < 0 || x > 2 || y < 0 || y > 2) return state;
  const board = state.board.slice();
  board[y * 3 + x] += 1;
  return { ...state, board, hits: state.hits + 1 };
}
function step(state, dt) {
  if (state.phase !== "running") return state;
  const elapsed = Math.min(state.maxSeconds, state.elapsed + Math.min(dt, 0.05));
  return { ...state, elapsed, phase: elapsed >= state.maxSeconds ? "over" : state.phase };
}
function isFinished(state) { return state.phase === "over"; }
function score(state) { return state.hits; }
function summary(state) {
  return { gameId: state.gameId, score: state.hits, won: false, durationMs: Math.round(state.elapsed * 1000) };
}
function mount(doc, win, labels) {
  const surface = doc.getElementById("game-surface");
  const scoreEl = doc.getElementById("game-score");
  const restartBtn = doc.getElementById("game-restart");
  let state = start(createState());
  let raf = null;
  let last = null;
  let stopped = false;
  function render() {
    surface.textContent = "";
    const grid = doc.createElement("div");
    grid.setAttribute("style", "display:grid;grid-template-columns:repeat(3,1fr);gap:4px;width:100%;max-width:300px;aspect-ratio:1");
    for (let y = 0; y < 3; y += 1) {
      for (let x = 0; x < 3; x += 1) {
        const cell = doc.createElement("button");
        cell.setAttribute("type", "button");
        cell.textContent = String(state.board[y * 3 + x]);
        cell.addEventListener("click", () => { state = tap(state, x, y); render(); });
        grid.append(cell);
      }
    }
    surface.append(grid);
    if (scoreEl) scoreEl.textContent = "Score: " + score(state);
  }
  function loop(time) {
    if (stopped) return;
    if (last == null) last = time;
    const dt = (time - last) / 1000;
    last = time;
    state = step(state, dt);
    render();
    if (!isFinished(state)) raf = win.requestAnimationFrame(loop);
  }
  if (restartBtn) {
    restartBtn.addEventListener("click", () => {
      state = start(createState());
      last = null;
      if (raf) win.cancelAnimationFrame(raf);
      raf = win.requestAnimationFrame(loop);
    });
  }
  render();
  raf = win.requestAnimationFrame(loop);
  return {
    getState: () => state,
    restart: () => { state = start(createState()); render(); },
    stop: () => { stopped = true; if (raf) win.cancelAnimationFrame(raf); },
  };
}
`.trim();

  const CONTRACT_TEXT = [
    "ENGINE CONTRACT (v1)",
    "The server prepends `const manifest = ...` and `const config = ...` to your code. Your output is the module body, and must use those names.",
    "There is NO global `spec`, `game`, `rules` or `limits` at runtime. `config` carries the design constants: maxSeconds, scoringModel, seeded, goal, board {layout, size}, input, difficulty and pacing {matchSeconds, rematchSeconds, restartOnRefresh}. Use config.board.size / config.input / config.difficulty instead of undefined globals.",
    "Output ONLY JavaScript: no markdown fences, no prose, no import statements and no export statements.",
    "Define exactly these functions: createState(), start(state), tap(state, x, y), step(state, dt, rng), isFinished(state), score(state), summary(state), mount(doc, win, labels).",
    "Purity: createState/start/tap/step/isFinished/score/summary must not touch DOM, fetch, localStorage, sessionStorage, Date, Math.random, setTimeout, setInterval or any global mutable state. Only mount may use the doc/win arguments, DOM and requestAnimationFrame.",
    "tap(state, x, y): x and y are INTEGER BOARD CELL coordinates (x = column, y = row), not pixels. It must be pure and must work even if mount has never run. The real pointer/keyboard input lives in mount, which maps it to cell coordinates before calling tap.",
    "Phase: createState returns phase 'ready'; start returns phase 'running'; step sets phase 'over' at the deadline; isFinished is true only for 'over'.",
    "Time: state.maxSeconds must equal config.maxSeconds (a finite positive number). step adds Math.min(dt, 0.05) to state.elapsed, clamps at maxSeconds and accepts the seeded rng as its third argument (ignore it when the game has no randomness).",
    "score(state) returns a number; summary(state) returns an OBJECT such as { gameId: state.gameId, score: score(state), won: false, durationMs: Math.round(state.elapsed * 1000) }.",
    "mount(doc, win, labels): start the game immediately (state = start(createState())) and begin the frame loop; render into doc.getElementById('game-surface'), update doc.getElementById('game-score'), wire doc.getElementById('game-restart') if present, and return { getState, restart, stop }. It must work inside a sandboxed iframe with only those elements.",
    "Rendering: inline styles, text and simple shapes only. No external images, fonts, audio, network requests or fetch. Do not rely on any page globals.",
    "Bounds: no infinite loops, no unbounded allocations, no eval/Function. A full match must end at state.maxSeconds even if the player does nothing.",
    "Design: follow the spec's board, input, win, lose, scoring, difficulty and pacing. The spec is the intent; implement the closest playable game. Do not invent a different genre.",
    "Keep it under about 300 lines. Output only the function definitions.",
    "",
    "REFERENCE SHAPE (do not copy this game):",
    REFERENCE_ENGINE,
  ].join("\n");

  /** The codegen prompt: the contract + one reference shape + the design JSON (or a refinement). */
  function buildCodegenPrompt({
    spec,
    manifest,
    config,
    attempt = 1,
    previous = null,
    errors = [],
    baseSource = null,
    instruction = "",
    notes = [],
  }) {
    const system = [
      "You are a senior browser-game engineer. You compile a confirmed game design into a small, safe, deterministic engine module body.",
      CONTRACT_TEXT,
      "REFINEMENT: when `baseSource` is present, revise that compiled engine. Return the FULL revised function body (all required functions), keep the design and the contract, and change only what `instruction` and `notes` describe. `baseSource` is a compiled module: do not copy its manifest/config or export lines into your output.",
    ].join("\n\n");
    const user = JSON.stringify({
      task: baseSource
        ? "Revise the existing engine module body for the instruction/notes. Output code only."
        : "Write the engine module body for this design. Output code only.",
      attempt,
      spec,
      manifest,
      config,
      instruction: typeof instruction === "string" ? instruction.slice(0, 4000) : "",
      notes: Array.isArray(notes) ? notes.slice(0, 20) : [],
      baseSource: typeof baseSource === "string" ? baseSource.slice(0, 30000) : null,
      previousErrors: Array.isArray(errors) ? errors.slice(0, 12) : [],
      previousSource: typeof previous === "string" ? previous.slice(0, 20000) : null,
    });
    return { system, user };
  }

  /** Strip fences/prose and refuse an output that is not a module body with the required verbs. */
  function extractEngineBody(text) {
    let value = String(text || "").trim();
    const fence = value.match(/```(?:js|javascript)?\s*([\s\S]*?)```/i);
    if (fence) value = fence[1].trim();
    if (!value) return { ok: false, error: "the model returned no code" };
    if (/^\s*(import|export)\b/m.test(value)) {
      return { ok: false, error: "output must be a module body with no import/export statements" };
    }
    for (const name of REQUIRED_EXPORTS) {
      if (!new RegExp(`function\\s+${name}\\s*\\(`).test(value)) {
        return { ok: false, error: `missing function ${name}()` };
      }
    }
    return { ok: true, body: value };
  }

  /** Wrap the model's body with the trusted manifest/config and the contract exports. */
  function wrapEngineSource({ manifest, config, body }) {
    return [
      `// Compiled by Fyelan (${CONTRACT_VERSION}) — manifest/config are generated from the design.`,
      `export const manifest = ${JSON.stringify(manifest, null, 2)};`,
      `export const config = ${JSON.stringify(config, null, 2)};`,
      String(body || "").trim(),
      `export { ${REQUIRED_EXPORTS.join(", ")} };`,
      "",
    ].join("\n");
  }

  function seeded(seed = 7) {
    let index = seed;
    return () => {
      index = (index * 1103515245 + 12345) & 0x7fffffff;
      return index / 0x7fffffff;
    };
  }

  /**
   * The canonical compiled replay: the same script in the VM sandbox and in a local test. It is not
   * a gameplay test (the real input lives in mount); it proves the contract, determinism and the
   * clock. `tap` takes board coordinates, so no DOM is needed.
   */
  function replayCompiled(engine) {
    let state = engine.start(engine.createState());
    const rng = seeded(7);
    state = engine.tap(state, 0, 0);
    state = engine.tap(state, 1, 0);
    state = engine.tap(state, 0, 1);
    for (let index = 0; index < 100; index += 1) state = engine.step(state, 0.05, rng);
    return { state, frames: 103 };
  }

  return {
    CONTRACT_VERSION,
    REQUIRED_EXPORTS,
    CONTRACT_TEXT,
    REFERENCE_ENGINE,
    buildCodegenPrompt,
    extractEngineBody,
    wrapEngineSource,
    seeded,
    replayCompiled,
  };
});

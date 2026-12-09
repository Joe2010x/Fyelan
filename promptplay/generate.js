/**
 * The PromptPlay *generation* layer (stage B, part ①): a confirmed design `spec` → a runnable game
 * package. This is the "the design is ready to generate" step the spark loop hands off at
 * (promptplay/loop.js `confirmed`), and it plugs into the same contract the rest of the pipeline
 * already respects.
 *
 * The discipline is exactly the one the design layer uses (promptplay/fields.js + promptplay/llm.js):
 *   - a package's validity is DECIDED by `validatePackage`, never self-reported by the generator —
 *     the same "the model/producer only proposes, the deterministic validators decide" principle;
 *   - a confirmed spec is the only input; a design that is not all-green is refused, so generation
 *     can never turn a half-baked or a red design into a game (the confirm gate, mirrored);
 *   - the deterministic generator is the *tested baseline* the live provider is measured against,
 *     exactly as the stub provider is the baseline for the design hooks (promptplay/llm.js).
 *
 * What the generator produces is a real, bounded, D6-pure `browser-1` game package
 * (docs/promptplay-platform.md §4 / D18): `manifest` + a pure engine + a declarative `ui`. The engine
 * is a *generic* engine derived from the spec's fields (the "baseline" a confirmed design yields on
 * its own); the *specific* mechanic is a later hook the live provider specializes, exactly as the
 * design's live provider specializes a field the stub only defaults. The package is labeled
 * `kind: "baseline"` so nobody mistakes it for the finished, specialised game — honesty, never a
 * claim. (The safety question of *running* generated code — D18 static assets vs the §5 tier-3
 * container — is a separate, later concern: it needs the 6b catalogue/sandbox, which ② wires in.)
 *
 * UMD so this is both `node --test`-able and usable in the browser (the same pattern as
 * promptplay/fields.js). The pure parts never touch the DOM; only the engine's `mount` does.
 */
(function (root, factory) {
  const api = factory(
    typeof module !== "undefined" ? require("./schema.js") : root.FyelanPromptPlaySchema,
    typeof module !== "undefined" ? require("./fields.js") : root.FyelanPromptPlayFields,
  );
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayGenerate = api;
})(
  typeof globalThis !== "undefined" ? globalThis : this,
  function (schema, fields) {
    /** The runtime a generated package targets (the design's explicit target, promptplay/schema.js). */
    const RUNTIME_API = "browser-1";
    const HOST = "browser";
    /** The honest label: a generated package is the runnable baseline, not the finished game. */
    const BASELINE_KIND = "baseline";
    // A match must be bounded (D7): the generic engine never runs past this, mirroring the persona's
    // `matchMaxSeconds` — a package that could run forever is not buildable.
    const MATCH_MAX_SECONDS = 86400;
    // The frame clamp: a long frame (a tab switch) cannot tunnel past the deadline or the score.
    const MAX_DT = 0.05;

    /** The scoring model the spec carries (promptplay/fields.js keeps these valid). */
    const SCORING_MODELS = ["score", "attempts", "time", "none"];

    /** The mechanic a spec asks for; an absent one keeps the generic tap baseline. */
    function mechanicOf(spec) {
      const kind = isObject(spec) && isObject(spec.rules) ? spec.rules.mechanicKind : "";
      return typeof kind === "string" && kind.trim() !== "" ? kind.trim() : "tap";
    }

    function isObject(value) {
      return value !== null && typeof value === "object" && !Array.isArray(value);
    }

    /** A stable package id from the spec: the meta id when the design carries one, else derived. */
    function packageId(spec) {
      const id = spec.meta && spec.meta.id;
      if (typeof id === "string" && id.trim() !== "") return id;
      const name = (spec.meta && spec.meta.name) || "game";
      return name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "")
        .replace(/-{2,}/g, "-") || "game";
    }

    /**
     * The manifest the package carries — derived from the confirmed spec. It is the *game-package*
     * manifest (D18: `host`/`runtime`/`mode`), distinct from the design `spec`; a generated (user)
     * game keeps its user author. Solo is MVP-locked (schema.js), so `players` and `mode` are fixed.
     */
    function buildManifest(spec) {
      const author = isObject(spec.meta && spec.meta.author) ? spec.meta.author : { type: "user" };
      return {
        id: packageId(spec),
        host: HOST,
        runtime: RUNTIME_API,
        name: typeof spec.meta.name === "string" ? spec.meta.name : "",
        summary: typeof spec.meta.summary === "string" ? spec.meta.summary : "",
        author,
        players: { min: 1, max: 1 },
        mode: "solo",
        // The mechanic the package actually carries (the page tells a playable engine from the
        // generic baseline by this, and the engine dispatch below uses the same value).
        mechanic: mechanicOf(spec),
      };
    }

    /**
     * The win condition an engine can actually honour (D44): the design's numbers, reduced to the one
     * thing a mechanic can act on. Anything ambiguous is left out — an engine that invented a win rule
     * would be deciding for the user, which is the failure the whole design avoids.
     *
     *   - `score`   → reach N points (any engine that keeps a score)
     *   - `collect` → reach N collected things (the generic baseline counts its taps/hits as the
     *                 collected things; a falling-blocks board has nothing to collect, so it is not
     *                 guessed there)
     *   - `clear`   → clear N rows (the falling-blocks mechanic)
     *   - `survive` → the clock running out *is* the win (no target needed)
     */
    function goalOf(spec) {
      const goal = isObject(spec.rules && spec.rules.goal) ? spec.rules.goal : {};
      const kind = ["collect", "clear", "score", "survive"].includes(goal.kind) ? goal.kind : "";
      const target = Number.isInteger(goal.target) && goal.target > 0 ? goal.target : 0;
      return { kind, target };
    }

    /**
     * The config an engine bakes into its state at `createState` (D6: the pure verbs read only their
     * `state`, never a closure over the clock or a global). `maxSeconds` comes from the spec's pacing;
     * `scoring` from the spec's scoring model; `seeded` from the spec's randomness; `goal` from the
     * win condition's numbers (D44).
     */
    function engineConfig(spec) {
      const matchSeconds = Number(spec.limits && spec.limits.matchSeconds) || 0;
      const scoringModel = SCORING_MODELS.includes(spec.rules && spec.rules.scoring && spec.rules.scoring.model)
        ? spec.rules.scoring.model
        : "score";
      const seeded = !!(spec.game && spec.game.rng && spec.game.rng.seeded);
      return {
        maxSeconds: matchSeconds > 0 ? matchSeconds : 60, // a match is always bounded (D7)
        scoringModel,
        seeded,
        goal: goalOf(spec),
      };
    }

    /**
     * The generic engine: a real, bounded, D6-pure `browser-1` game derived from the spec. It is the
     * *baseline* a confirmed design yields on its own (the stub-provider analog), used for a
     * mechanic that has no dedicated engine yet. The pure verbs read only `(state, dt, rng)` — no
     * `Date.now()`, no `Math.random()` (D6) — so a whole run is reproducible from a seeded `rng`.
     *
     *   createState()          -> state (ready)
     *   start(state)          -> state (running)
     *   tap(state)           -> state (one input, one point)
     *   step(state, dt, rng) -> state (advance the clock, the bounded match, an optional bonus)
     *   isFinished(state)    -> boolean
     *   score(state)        -> number (per the spec's scoring model)
     *   summary(state)      -> result for the round-end card
     *   mount(doc, win)      -> the only part that needs a DOM (the clock + Math.random live here)
     */
    function buildGenericEngine(spec) {
      const config = engineConfig(spec);
      const manifest = buildManifest(spec);

      function createState() {
        return {
          gameId: manifest.id,
          phase: "ready", // ready → running → over
          hits: 0,
          score: 0,
          elapsed: 0,
          maxSeconds: config.maxSeconds,
          scoringModel: config.scoringModel,
          seeded: config.seeded,
          // The win condition (D44): the run can end *won* before the clock does.
          goalKind: config.goal.kind,
          target: config.goal.target,
          won: false,
          endedAt: null,
        };
      }

      function start(state) {
        if (state.phase !== "ready") return state;
        return { ...state, phase: "running" };
      }

      /**
       * Has the stated, unambiguous target been reached? `time` scoring is excluded: a lower number is
       * better there, so "reach N" would invert the meaning instead of honouring it.
       */
      function targetReached(state) {
        if (state.target <= 0 || state.scoringModel === "time") return false;
        if (!["collect", "score", "clear"].includes(state.goalKind)) return false;
        return score(state) >= state.target;
      }

      /** The run ends the moment the user's own target is met — a win, not a timeout. */
      function finishIfWon(state) {
        if (!targetReached(state)) return state;
        return { ...state, phase: "over", won: true, endedAt: state.elapsed };
      }

      /** Any input while running and not finished scores one point. */
      function tap(state) {
        if (state.phase !== "running" || state.endedAt !== null) return state;
        return finishIfWon({ ...state, hits: state.hits + 1, score: state.score + 1 });
      }

      /** Advance one frame. Pure: same inputs (+ same rng) give the same output (D6). */
      function step(state, dt, rng) {
        if (state.phase !== "running" || !(dt > 0)) return state;
        const delta = Math.min(dt, MAX_DT);
        const elapsed = state.elapsed + delta;
        let score = state.score;
        let hits = state.hits;
        // An optional bonus: only when the run is seeded and an rng is injected, so a seeded run is
        // reproducible and an unseeded run (the mount's Math.random) is not. Never a global call.
        if (state.seeded && typeof rng === "function") {
          if (rng() < 0.25) {
            score += 1;
            hits += 1;
          }
        }
        // The match is bounded (D7): the clock reaching `maxSeconds` ends it. No deadline → no run.
        const ended = elapsed >= state.maxSeconds;
        const next = {
          ...state,
          phase: ended ? "over" : "running",
          elapsed: ended ? state.maxSeconds : elapsed,
          score,
          hits,
          endedAt: ended ? state.maxSeconds : null,
          // Surviving is a win only when the design says so and the clock actually ran out (D44).
          won: ended ? state.goalKind === "survive" : state.won,
        };
        // The rng bonus can cross the target too; the target is checked before the clock decides.
        return ended ? next : finishIfWon(next);
      }

      function isFinished(state) {
        return state.phase === "over";
      }

      function score(state) {
        switch (state.scoringModel) {
          case "attempts":
            return state.hits;
          case "time":
            return Math.max(0, 100 - Math.floor(state.elapsed));
          case "none":
            return 0;
          case "score":
          default:
            return state.score;
        }
      }

      function summary(state) {
        return {
          gameId: state.gameId,
          score: score(state),
          hits: state.hits,
          // Whether the run was won by the design's own target, or just ended (D44).
          won: state.won === true,
          target: state.target,
          durationMs: Math.round((state.endedAt ?? state.elapsed) * 1000),
        };
      }

      /**
       * The only part that needs a DOM: a tap surface + a score readout + the clock. The clock and
       * `Math.random` live here (D6), never in the pure verbs. `win` supplies the RNG the pure engine
       * is fed, so a seeded run (a seeded `win` rng) is reproducible in `node --test`.
       */
      function mount(doc, win, labels) {
        const text = labels || {};
        const surface = doc && doc.getElementById ? doc.getElementById("game-surface") : null;
        const scoreEl = doc && doc.getElementById ? doc.getElementById("game-score") : null;
        const restartBtn = doc && doc.getElementById ? doc.getElementById("game-restart") : null;
        const stateEl = { current: createState() };
        const rng = win && win.Math ? win.Math.random : () => 0;

        if (surface) {
          surface.setAttribute("role", "button");
          surface.setAttribute("aria-label", text.tap || "Tap to score");
          surface.textContent = text.tap || "Tap to score";
        }

        function updateHud() {
          if (scoreEl) scoreEl.textContent = String(score(stateEl.current));
        }

        function press() {
          let s = stateEl.current;
          if (s.phase === "ready") s = start(s);
          if (isFinished(s)) return;
          stateEl.current = tap(s);
          updateHud();
        }

        function restart() {
          stateEl.current = start(createState());
          updateHud();
          schedule();
        }

        let scheduled = false;
        let stopped = false;
        function schedule() {
          if (stopped || scheduled) return;
          scheduled = true;
          if (win && win.requestAnimationFrame) win.requestAnimationFrame(loop);
        }

        function loop() {
          scheduled = false;
          if (stopped) return;
          const s = stateEl.current;
          if (s.phase === "running" && !isFinished(s)) {
            stateEl.current = step(s, MAX_DT, rng);
            if (isFinished(stateEl.current)) updateHud();
          }
          // A finished match stops scheduling: no idle rAF loop after the round ends.
          if (!isFinished(stateEl.current)) schedule();
        }

        if (surface) surface.addEventListener("pointerdown", () => press());
        if (restartBtn) restartBtn.addEventListener("click", () => restart());
        if (win && win.requestAnimationFrame) schedule();
        updateHud();
        return {
          getState: () => stateEl.current,
          press,
          restart,
          // The page calls stop() before mounting a regenerated game: the loop ends here.
          stop: () => { stopped = true; },
        };
      }

      return {
        RUNTIME_API,
        manifest,
        createState,
        start,
        tap,
        step,
        isFinished,
        score,
        summary,
        mount,
      };
    }

    /**
     * The sliding-blocks engine (华容道 / Klotski): a real, playable 4×5 puzzle. The player slides
     * one block at a time into the two empty cells and wins when the 2×2 block reaches the exit.
     *
     * Pure verbs (D6): `move(state, pieceId, dx, dy)` is one legal step, `tap(state, x, y)` maps a
     * click on a cell to the first legal step of the block there, and `step` only advances the
     * clock. `mount` is the only DOM/clock part; it renders the board and wires the clicks.
     */
    function buildSlidingBlocksEngine(spec) {
      const manifest = buildManifest(spec);
      const config = engineConfig(spec);
      const W = 4;
      const H = 5;
      const MOVES = [[0, -1], [0, 1], [-1, 0], [1, 0]]; // up, down, left, right
      const LAYOUT = [
        { id: "caocao", label: "曹", w: 2, h: 2, x: 1, y: 0 },
        { id: "zhangfei", label: "张", w: 1, h: 2, x: 0, y: 0 },
        { id: "zhaoyun", label: "赵", w: 1, h: 2, x: 3, y: 0 },
        { id: "machao", label: "马", w: 1, h: 2, x: 0, y: 2 },
        { id: "huangzhong", label: "黄", w: 1, h: 2, x: 3, y: 2 },
        { id: "guanyu", label: "关", w: 2, h: 1, x: 1, y: 2 },
        { id: "soldier-1", label: "兵", w: 1, h: 1, x: 1, y: 3 },
        { id: "soldier-2", label: "兵", w: 1, h: 1, x: 2, y: 3 },
        { id: "soldier-3", label: "兵", w: 1, h: 1, x: 0, y: 4 },
        { id: "soldier-4", label: "兵", w: 1, h: 1, x: 3, y: 4 },
      ];

      function cellsOf(piece) {
        const cells = [];
        for (let dy = 0; dy < piece.h; dy += 1) {
          for (let dx = 0; dx < piece.w; dx += 1) cells.push(`${piece.x + dx},${piece.y + dy}`);
        }
        return cells;
      }

      function occupancy(pieces, skipId) {
        const taken = new Set();
        for (const piece of pieces) {
          if (piece.id === skipId) continue;
          for (const cell of cellsOf(piece)) taken.add(cell);
        }
        return taken;
      }

      function canMove(state, id, dx, dy) {
        if (Math.abs(dx) + Math.abs(dy) !== 1) return false;
        const piece = state.pieces.find((entry) => entry.id === id);
        if (!piece) return false;
        const nx = piece.x + dx;
        const ny = piece.y + dy;
        if (nx < 0 || ny < 0 || nx + piece.w > W || ny + piece.h > H) return false;
        const taken = occupancy(state.pieces, id);
        for (let y = ny; y < ny + piece.h; y += 1) {
          for (let x = nx; x < nx + piece.w; x += 1) {
            if (taken.has(`${x},${y}`)) return false;
          }
        }
        return true;
      }

      function isSolved(state) {
        const king = state.pieces.find((piece) => piece.id === "caocao");
        return Boolean(king && king.x === 1 && king.y === H - 2);
      }

      function scoreOf(state) {
        if (config.scoringModel === "attempts") return state.moves;
        if (config.scoringModel === "time") return Math.max(0, 100 - Math.floor(state.elapsed));
        if (config.scoringModel === "none") return 0;
        return state.won ? Math.max(0, 1000 - state.moves * 10) : Math.max(0, 100 - state.moves);
      }

      function move(state, id, dx, dy) {
        if (state.phase !== "running" || state.endedAt !== null) return state;
        if (!canMove(state, id, dx, dy)) return state;
        const pieces = state.pieces.map((piece) =>
          piece.id === id ? { ...piece, x: piece.x + dx, y: piece.y + dy } : piece);
        const next = { ...state, pieces, moves: state.moves + 1 };
        if (isSolved(next)) {
          next.won = true;
          next.phase = "over";
          next.endedAt = next.elapsed;
        }
        return next;
      }

      function pieceAt(state, x, y) {
        return state.pieces.find((entry) =>
          x >= entry.x && x < entry.x + entry.w && y >= entry.y && y < entry.y + entry.h) || null;
      }

      function legalDirections(state, id) {
        const options = [];
        for (const [dx, dy] of MOVES) if (canMove(state, id, dx, dy)) options.push([dx, dy]);
        return options;
      }

      function movesInto(state, x, y) {
        return state.pieces.filter((piece) => {
          for (const [dx, dy] of MOVES) {
            if (!canMove(state, piece.id, dx, dy)) continue;
            const moved = { ...piece, x: piece.x + dx, y: piece.y + dy };
            if (cellsOf(moved).includes(`${x},${y}`)) return true;
          }
          return false;
        });
      }

      /**
       * A click is only acted on when it is unambiguous: a block with exactly one legal step, or an
       * empty cell that exactly one block can slide into. Otherwise the player drags a block in the
       * direction they mean (the mount), so a newly opened gap is never "guessed" the wrong way.
       */
      function tap(state, x, y) {
        if (state.phase !== "running" || state.endedAt !== null) return state;
        const piece = pieceAt(state, x, y);
        if (piece) {
          const options = legalDirections(state, piece.id);
          return options.length === 1 ? move(state, piece.id, options[0][0], options[0][1]) : state;
        }
        const movers = movesInto(state, x, y);
        if (movers.length !== 1) return state;
        const mover = movers[0];
        for (const [dx, dy] of MOVES) {
          if (!canMove(state, mover.id, dx, dy)) continue;
          const moved = { ...mover, x: mover.x + dx, y: mover.y + dy };
          if (cellsOf(moved).includes(`${x},${y}`)) return move(state, mover.id, dx, dy);
        }
        return state;
      }

      function createState() {
        return {
          gameId: manifest.id,
          phase: "ready",
          pieces: LAYOUT.map((piece) => ({ ...piece })),
          moves: 0,
          won: false,
          elapsed: 0,
          maxSeconds: config.maxSeconds,
          scoringModel: config.scoringModel,
          seeded: config.seeded,
          endedAt: null,
        };
      }

      function start(state) {
        if (state.phase !== "ready") return state;
        return { ...state, phase: "running" };
      }

      function step(state, dt) {
        if (state.phase !== "running" || !(dt > 0)) return state;
        const elapsed = Math.min(state.maxSeconds, state.elapsed + Math.min(dt, MAX_DT));
        if (elapsed >= state.maxSeconds) {
          return { ...state, phase: "over", elapsed: state.maxSeconds, endedAt: state.maxSeconds };
        }
        return { ...state, elapsed };
      }

      function isFinished(state) {
        return state.phase === "over";
      }

      function score(state) {
        return scoreOf(state);
      }

      function summary(state) {
        return {
          gameId: state.gameId,
          score: scoreOf(state),
          moves: state.moves,
          won: state.won,
          durationMs: Math.round((state.endedAt ?? state.elapsed) * 1000),
        };
      }

      /** The only DOM part: a 4×5 grid of blocks; clicking a block slides it. */
      function mount(doc, win, labels) {
        const text = labels || {};
        const surface = doc.getElementById ? doc.getElementById("game-surface") : null;
        const scoreEl = doc.getElementById ? doc.getElementById("game-score") : null;
        const restartBtn = doc.getElementById ? doc.getElementById("game-restart") : null;
        let state = start(createState());
        const nodes = new Map();
        let drag = null;
        let dragged = false;

        function pieceNow(id) {
          return state.pieces.find((piece) => piece.id === id) || { x: 0, y: 0 };
        }

        function render() {
          for (const piece of state.pieces) {
            const node = nodes.get(piece.id);
            if (!node || !node.style) continue;
            node.style.gridColumn = `${piece.x + 1} / span ${piece.w}`;
            node.style.gridRow = `${piece.y + 1} / span ${piece.h}`;
          }
          if (scoreEl) {
            scoreEl.textContent = state.won
              ? String(text.solved || "Solved in {moves} moves!").replace("{moves}", String(state.moves))
              : String(text.moves || "Moves: {moves}").replace("{moves}", String(state.moves));
          }
        }

        if (surface) {
          surface.textContent = "";
          surface.setAttribute(
            "style",
            "display:grid;grid-template-columns:repeat(4,1fr);grid-template-rows:repeat(5,1fr);" +
              "gap:4px;aspect-ratio:4/5;max-width:360px;width:100%;margin:0 auto;" +
              "background:rgba(128,128,128,.15);border-radius:12px;padding:6px;touch-action:manipulation",
          );
          for (let y = 0; y < H; y += 1) {
            for (let x = 0; x < W; x += 1) {
              const cell = doc.createElement("div");
              const exit = y === H - 1 && (x === 1 || x === 2);
              cell.setAttribute(
                "style",
                `grid-column:${x + 1};grid-row:${y + 1};border-radius:6px;cursor:pointer;` +
                  `background:${exit ? "rgba(109,94,252,.28)" : "rgba(255,255,255,.06)"}`,
              );
              // Clicking an empty cell pulls the only block that can slide into it (an unambiguous
              // move); with several candidates nothing happens — drag a block instead.
              cell.addEventListener("click", () => {
                state = tap(state, x, y);
                render();
              });
              surface.append(cell);
            }
          }
          for (const piece of LAYOUT) {
            const node = doc.createElement("button");
            node.setAttribute("type", "button");
            node.setAttribute("aria-label", piece.id);
            node.textContent = piece.label;
            node.setAttribute(
              "style",
              "padding:0;border:1px solid rgba(0,0,0,.25);border-radius:8px;background:var(--accent,#6d5efc);" +
                "color:#fff;font-weight:700;font-size:1rem;cursor:pointer;z-index:1;touch-action:none",
            );
            // Drag a block one cell in the direction of the gesture — the unambiguous interaction
            // for a newly opened gap. A plain click still moves a block that has only one legal step.
            node.addEventListener("pointerdown", (event) => {
              drag = { id: piece.id, x: event.clientX || 0, y: event.clientY || 0 };
              dragged = false;
            });
            node.addEventListener("pointerup", (event) => {
              if (!drag || drag.id !== piece.id) return;
              const dx = (event.clientX || 0) - drag.x;
              const dy = (event.clientY || 0) - drag.y;
              drag = null;
              if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return; // a tap, not a drag
              dragged = true;
              const step = Math.abs(dx) > Math.abs(dy) ? [Math.sign(dx), 0] : [0, Math.sign(dy)];
              state = move(state, piece.id, step[0], step[1]);
              render();
            });
            node.addEventListener("pointercancel", () => {
              drag = null;
            });
            node.addEventListener("click", () => {
              if (dragged) {
                dragged = false;
                return;
              }
              const current = pieceNow(piece.id);
              state = tap(state, current.x, current.y);
              render();
            });
            surface.append(node);
            nodes.set(piece.id, node);
          }
        }

        if (restartBtn) {
          restartBtn.addEventListener("click", () => {
            state = start(createState());
            render();
          });
        }
        render();
        return {
          getState: () => state,
          press: (id) => {
            const current = pieceNow(id);
            state = tap(state, current.x, current.y);
            render();
            return state;
          },
          slide: (id, dx, dy) => {
            state = move(state, id, dx, dy);
            render();
            return state;
          },
          restart: () => {
            state = start(createState());
            render();
            return state;
          },
          // Klotski has no loop or document listener; removing the section is the whole teardown.
          stop: () => {},
        };
      }

      return {
        RUNTIME_API,
        manifest,
        createState,
        start,
        tap,
        move,
        step,
        isFinished,
        score,
        summary,
        mount,
      };
    }

    /**
     * The falling-blocks engine (俄罗斯方块 / a Tetris-like game): real, playable, bounded. Pieces
     * fall, move and rotate; a full row clears; the stack reaching the top ends the run. The pure
     * verbs read `(state, dt, rng)` only (D6) — the seeded rng decides the next piece, so a run is
     * reproducible; `mount` owns the keyboard, the clock and Math.random.
     */
    function buildFallingBlocksEngine(spec) {
      const manifest = buildManifest(spec);
      const config = engineConfig(spec);
      const W = 10;
      const H = 20;
      const TYPES = ["I", "O", "T", "S", "Z", "J", "L"];
      const SHAPES = {
        I: [[1, 1, 1, 1]],
        O: [[1, 1], [1, 1]],
        T: [[0, 1, 0], [1, 1, 1]],
        S: [[0, 1, 1], [1, 1, 0]],
        Z: [[1, 1, 0], [0, 1, 1]],
        J: [[1, 0, 0], [1, 1, 1]],
        L: [[0, 0, 1], [1, 1, 1]],
      };
      const DROP_SECONDS = 0.55;
      const COLORS = { I: "#22d3ee", O: "#facc15", T: "#a78bfa", S: "#34d399", Z: "#f87171", J: "#60a5fa", L: "#fb923c" };

      function rotate(matrix) {
        return matrix[0].map((_, x) => matrix.map((row) => row[x]).reverse());
      }
      const ROTATIONS = {};
      for (const type of TYPES) {
        const list = [SHAPES[type]];
        for (let index = 1; index < 4; index += 1) list.push(rotate(list[index - 1]));
        ROTATIONS[type] = list;
      }

      function emptyBoard() {
        return Array.from({ length: H }, () => new Array(W).fill(""));
      }

      function shapeOf(active) {
        return ROTATIONS[active.type][active.rot];
      }

      function fits(board, active) {
        const shape = shapeOf(active);
        for (let y = 0; y < shape.length; y += 1) {
          for (let x = 0; x < shape[y].length; x += 1) {
            if (!shape[y][x]) continue;
            const bx = active.x + x;
            const by = active.y + y;
            if (bx < 0 || bx >= W || by >= H) return false;
            if (by >= 0 && board[by][bx]) return false;
          }
        }
        return true;
      }

      function spawn(state, rng) {
        const pick = Math.min(TYPES.length - 1, Math.floor((typeof rng === "function" ? rng() : 0) * TYPES.length));
        const active = { type: TYPES[pick], rot: 0, x: 3, y: 0 };
        if (!fits(state.board, active)) {
          return { ...state, active: null, phase: "over", endedAt: state.elapsed };
        }
        return { ...state, active };
      }

      function lock(state) {
        const board = state.board.map((row) => row.slice());
        const shape = shapeOf(state.active);
        for (let y = 0; y < shape.length; y += 1) {
          for (let x = 0; x < shape[y].length; x += 1) {
            if (!shape[y][x]) continue;
            const bx = state.active.x + x;
            const by = state.active.y + y;
            if (by >= 0 && by < H && bx >= 0 && bx < W) board[by][bx] = state.active.type;
          }
        }
        let cleared = 0;
        for (let y = H - 1; y >= 0; y -= 1) {
          if (board[y].every((cell) => cell)) {
            board.splice(y, 1);
            board.unshift(new Array(W).fill(""));
            cleared += 1;
            y += 1;
          }
        }
        const clearedLines = state.lines + cleared;
        const next = {
          ...state,
          board,
          active: null,
          lines: clearedLines,
          score: state.score + cleared * 100,
        };
        // "Clear N rows" is the one goal this mechanic can honour (D44): reaching it wins the run.
        // A `collect` or `score` target is not mapped here — a falling board has nothing to collect,
        // and inventing a rule would be deciding for the user.
        if (state.goalKind === "clear" && state.target > 0 && clearedLines >= state.target) {
          return { ...next, phase: "over", won: true, endedAt: state.elapsed };
        }
        return next;
      }

      function dropOnce(state, rng) {
        if (!state.active) return spawn(state, rng);
        const moved = { ...state.active, y: state.active.y + 1 };
        if (fits(state.board, moved)) return { ...state, active: moved };
        const locked = lock(state);
        // A lock that reaches the design's target ends the run — there is no next piece to spawn.
        if (locked.phase === "over") return locked;
        return spawn(locked, rng);
      }

      function move(state, dx) {
        if (state.phase !== "running" || !state.active || state.endedAt !== null) return state;
        const active = { ...state.active, x: state.active.x + dx };
        return fits(state.board, active) ? { ...state, active } : state;
      }

      /** One input = rotate (with a small wall kick), the touch-friendly verb. */
      function tap(state) {
        if (state.phase !== "running" || !state.active || state.endedAt !== null) return state;
        for (const kick of [0, -1, 1, -2, 2]) {
          const active = { ...state.active, rot: (state.active.rot + 1) % 4, x: state.active.x + kick };
          if (fits(state.board, active)) return { ...state, active };
        }
        return state;
      }

      function softDrop(state, rng) {
        if (state.phase !== "running" || state.endedAt !== null) return state;
        return dropOnce(state, rng);
      }

      function createState() {
        return {
          gameId: manifest.id,
          phase: "ready",
          board: emptyBoard(),
          active: null,
          lines: 0,
          score: 0,
          dropTimer: 0,
          elapsed: 0,
          maxSeconds: config.maxSeconds,
          scoringModel: config.scoringModel,
          seeded: config.seeded,
          // The win condition (D44): "clear N rows" is the one target this mechanic can honour.
          goalKind: config.goal.kind,
          target: config.goal.target,
          won: false,
          endedAt: null,
        };
      }

      function start(state) {
        if (state.phase !== "ready") return state;
        return { ...state, phase: "running" };
      }

      function step(state, dt, rng) {
        if (state.phase !== "running" || !(dt > 0)) return state;
        const delta = Math.min(dt, MAX_DT);
        let next = {
          ...state,
          elapsed: Math.min(state.maxSeconds, state.elapsed + delta),
          dropTimer: state.dropTimer + delta,
        };
        const random = typeof rng === "function" ? rng : () => 0;
        while (next.dropTimer >= DROP_SECONDS && next.phase === "running" && next.endedAt === null) {
          next = dropOnce({ ...next, dropTimer: next.dropTimer - DROP_SECONDS }, random);
        }
        // The first stepped frame spawns the piece, so the board is never empty while running.
        if (!next.active && next.phase === "running") next = spawn(next, random);
        if (next.phase === "running" && next.elapsed >= next.maxSeconds) {
          // Surviving to the deadline is a win when the design says the goal is survival (D44).
          next = { ...next, phase: "over", endedAt: next.maxSeconds, won: next.goalKind === "survive" };
        }
        return next;
      }

      function isFinished(state) {
        return state.phase === "over";
      }

      function score(state) {
        if (state.scoringModel === "attempts") return state.lines;
        if (state.scoringModel === "time") return Math.max(0, 100 - Math.floor(state.elapsed));
        if (state.scoringModel === "none") return 0;
        return state.score;
      }

      function summary(state) {
        return {
          gameId: state.gameId,
          score: score(state),
          lines: state.lines,
          // Whether the run was won by the design's own target, or just ended (D44).
          won: state.won === true,
          target: state.target,
          durationMs: Math.round((state.endedAt ?? state.elapsed) * 1000),
        };
      }

      /** The only DOM part: a 10×20 board, the keyboard (← → ↑ ↓) and a bounded rAF clock. */
      function mount(doc, win, labels) {
        const text = labels || {};
        const surface = doc.getElementById ? doc.getElementById("game-surface") : null;
        const scoreEl = doc.getElementById ? doc.getElementById("game-score") : null;
        const restartBtn = doc.getElementById ? doc.getElementById("game-restart") : null;
        const random = win && win.Math ? win.Math.random : () => 0;
        let state = start(createState());
        const cells = [];

        function render() {
          const painted = state.board.map((row) => row.slice());
          if (state.active) {
            const shape = shapeOf(state.active);
            for (let y = 0; y < shape.length; y += 1) {
              for (let x = 0; x < shape[y].length; x += 1) {
                if (!shape[y][x]) continue;
                const bx = state.active.x + x;
                const by = state.active.y + y;
                if (by >= 0 && by < H && bx >= 0 && bx < W) painted[by][bx] = state.active.type;
              }
            }
          }
          for (let y = 0; y < H; y += 1) {
            for (let x = 0; x < W; x += 1) {
              const cell = cells[y * W + x];
              if (!cell || !cell.style) continue;
              const type = painted[y][x];
              cell.style.background = type ? COLORS[type] : "rgba(255,255,255,.05)";
            }
          }
          if (scoreEl) {
            const pattern = state.phase === "over" ? (text.over || text.lines) : text.lines;
            scoreEl.textContent = String(pattern || "Lines: {lines} · Score: {score}")
              .replace("{lines}", String(state.lines))
              .replace("{score}", String(state.score));
          }
        }

        if (surface) {
          surface.textContent = "";
          surface.setAttribute(
            "style",
            "display:grid;grid-template-columns:repeat(10,1fr);grid-template-rows:repeat(20,1fr);" +
              "gap:1px;width:100%;max-width:280px;aspect-ratio:1/2;margin:0 auto;background:rgba(128,128,128,.18);" +
              "border-radius:10px;padding:4px;touch-action:manipulation",
          );
          for (let y = 0; y < H; y += 1) {
            for (let x = 0; x < W; x += 1) {
              const cell = doc.createElement("div");
              cell.setAttribute("style", "border-radius:2px;background:rgba(255,255,255,.05)");
              surface.append(cell);
              cells.push(cell);
            }
          }
          surface.addEventListener("pointerdown", () => {
            state = tap(state);
            render();
          });
        }

        function keydown(event) {
          if (event.key === "ArrowLeft") state = move(state, -1);
          else if (event.key === "ArrowRight") state = move(state, 1);
          else if (event.key === "ArrowUp") state = tap(state);
          else if (event.key === "ArrowDown") state = softDrop(state, random);
          else return;
          if (event.preventDefault) event.preventDefault();
          render();
        }

        if (doc.addEventListener) doc.addEventListener("keydown", keydown);
        if (restartBtn) {
          restartBtn.addEventListener("click", () => {
            state = start(createState());
            render();
            schedule();
          });
        }

        let scheduled = false;
        let stopped = false;
        function schedule() {
          if (stopped || scheduled) return;
          scheduled = true;
          if (win && win.requestAnimationFrame) win.requestAnimationFrame(loop);
        }

        function loop() {
          scheduled = false;
          if (stopped) return;
          state = step(state, 0.05, random);
          render();
          // Stop scheduling once the match is over; restart() schedules again.
          if (!isFinished(state)) schedule();
        }
        if (win && win.requestAnimationFrame) schedule();
        render();
        return {
          getState: () => state,
          press: () => {
            state = tap(state);
            render();
            return state;
          },
          move: (dx) => {
            state = move(state, dx);
            render();
            return state;
          },
          restart: () => {
            state = start(createState());
            render();
            schedule();
            return state;
          },
          // The page calls stop() before mounting a regenerated game: no loop, no key listener.
          stop: () => {
            stopped = true;
            if (doc.removeEventListener) doc.removeEventListener("keydown", keydown);
          },
        };
      }

      return {
        RUNTIME_API,
        manifest,
        createState,
        start,
        tap,
        move,
        softDrop,
        step,
        isFinished,
        score,
        summary,
        mount,
      };
    }

    /**
     * The mechanic dispatch: a spec whose `rules.mechanicKind` names a dedicated engine gets a real,
     * playable game; anything else falls back to the generic tap baseline (honestly labeled by
     * `manifest.mechanic`, which the page reads).
     */
    function buildEngine(spec) {
      const mechanic = mechanicOf(spec);
      if (mechanic === "sliding-blocks") return buildSlidingBlocksEngine(spec);
      if (mechanic === "falling-blocks") return buildFallingBlocksEngine(spec);
      return buildGenericEngine(spec);
    }

    /** The declarative presentation the package carries (D18 keeps the DOM in `mount`; the spec's intent travels here). */
    function buildUi(spec) {
      const presentation = isObject(spec.presentation) ? spec.presentation : {};
      const ui = isObject(presentation.ui) ? presentation.ui : {};
      return {
        layout: typeof ui.layout === "string" ? ui.layout : "stack",
        theme: typeof presentation.theme === "string" ? presentation.theme : "auto",
        intro: isObject(presentation.intro) ? presentation.intro : { screen: "default", sound: "default" },
        outro: isObject(presentation.outro) ? presentation.outro : { screen: "default", sound: "default" },
      };
    }

    /**
     * The engine contract every `browser-1` package must satisfy — the same surface
     * `tests/game-catalog.test.js` enforces for the built-in games, plus the verbs the generic
     * engine adds. A generated package that misses any of these is refused by `validatePackage`.
     */
    const REQUIRED_ENGINE_EXPORTS = [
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
     * A seeded, deterministic RNG the validator feeds the engine — never `Math.random`. It is a
     * fixed sequence so two runs with it are byte-identical: that is the reproducible run the D6
     * discipline promises, proven by *running* the engine rather than static-analysing it (P23).
     */
    function seededRng() {
      let i = 1;
      return () => {
        i = (i * 1103515245 + 12345) & 0x7fffffff;
        return i / 0x7fffffff;
      };
    }

    /** Step a generated engine for a fixed number of frames from a fresh seeded rng (pure, D6). */
    function runFrames(engine, frames) {
      let state = engine.createState();
      state = engine.start(state);
      const rng = seededRng();
      for (let index = 0; index < frames; index += 1) state = engine.step(state, MAX_DT, rng);
      return { state };
    }

    /**
     * The package gate: a pure, deterministic function of the package — the analog of
     * promptplay/fields.js `roadmap`/`canGenerate` for the *generation* stage. It decides whether a
     * generated package is valid (green); the generator never decides that about itself. It runs the
     * engine (not a source scan) so "pure and bounded" is a proven fact, not a belief (P23).
     */
    function validatePackage(packageToCheck) {
      const errors = [];
      const pkg = packageToCheck || {};
      const manifest = pkg.manifest;
      const engine = pkg.engine;

      // (1) manifest shape — the D18 fields the catalogue and the hub render.
      if (!isObject(manifest)) {
        errors.push("manifest: missing");
      } else {
        if (manifest.host !== HOST) errors.push("manifest.host: must be 'browser'");
        if (manifest.runtime !== RUNTIME_API) errors.push("manifest.runtime: must be 'browser-1'");
        if (typeof manifest.name !== "string" || manifest.name.trim() === "") errors.push("manifest.name: must be a non-empty string");
        if (typeof manifest.summary !== "string") errors.push("manifest.summary: must be a string");
        if (!isObject(manifest.author)) errors.push("manifest.author: not an object");
        else if (!["user", "builtin"].includes(manifest.author.type)) errors.push("manifest.author.type: not user|builtin");
        if (!isObject(manifest.players)) errors.push("manifest.players: not an object");
        else if (manifest.players.min !== 1 || manifest.players.max !== 1) errors.push("manifest.players: MVP is solo (1/1)");
        if (manifest.mode !== "solo") errors.push("manifest.mode: MVP is solo");
      }

      // (2) engine exports the required verbs, and its manifest does not drift from the package's.
      if (!isObject(engine)) {
        errors.push("engine: missing");
      } else {
        for (const name of REQUIRED_ENGINE_EXPORTS) {
          if (typeof engine[name] !== "function") errors.push(`engine.${name}: not a function`);
        }
        if (engine.manifest && JSON.stringify(engine.manifest) !== JSON.stringify(manifest)) {
          errors.push("engine.manifest: must equal the package manifest (no drift)");
        }
      }

      // (3) pure + bounded (D6/D7) — proven by running the engine, not by scanning it.
      if (isObject(engine) && typeof engine.createState === "function" && typeof engine.step === "function") {
        // Bounded (D7): a finite, positive deadline no larger than the persona's cap.
        const state = engine.createState();
        if (!(Number.isFinite(state.maxSeconds) && state.maxSeconds > 0 && state.maxSeconds <= MATCH_MAX_SECONDS)) {
          errors.push(`engine: matchSeconds must be a positive bound <= ${MATCH_MAX_SECONDS} (D7)`);
        }
        // The engine must advance the clock — otherwise the match can never reach its deadline.
        const started = engine.start(state);
        const stepped = engine.step(started, MAX_DT, seededRng());
        if (stepped.elapsed <= started.elapsed) errors.push("engine: step must advance the clock");
        // Deterministic (D6): two runs from the same seeded rng give the same state — the engine
        // never reads a global clock or Math.random (those live only in mount, D6).
        const a = JSON.stringify(runFrames(engine, 200).state);
        const b = JSON.stringify(runFrames(engine, 200).state);
        if (a !== b) errors.push("engine: not deterministic from a seeded rng (D6)");
      }

      // (4) only-allowed-roots — the package carries no validator-internal state (mirrors the
      // design-llm secondary check: a generated value may never carry a `status`/`isComplete`).
      if (pkg.status !== undefined || pkg.isComplete !== undefined) {
        errors.push("package: must not carry a status or isComplete (the validators decide)");
      }

      return { ok: errors.length === 0, errors };
    }

    /**
     * The confirm gate for generation, mirrored from the loop: a design is generated only when every
     * field is green (promptplay/fields.js `canGenerate`). A not-complete or a red design is refused,
     * exactly as the loop refuses to confirm one — a producer cannot turn a red into a game.
     */
    function canGenerate(spec) {
      return fields.canGenerate(spec);
    }

    /**
     * Turn a confirmed, all-green spec into a `browser-1` game package. Pure and side-effect free.
     *   - refused (with a reason) when the design is not all-green (the confirm gate);
     *   - otherwise the deterministic baseline: `manifest` + a real, bounded, D6-pure engine + `ui`,
     *     labeled `kind: "baseline"` and then checked by `validatePackage` (the gate is decided, not
     *     self-reported by the generator).
     */
    function generatePackage(spec) {
      if (!isObject(spec)) {
        return { ok: false, kind: "refused", reason: "no spec to generate from" };
      }
      // The confirm gate: generation is a confirmed design's privilege, not a draft's.
      if (!canGenerate(spec)) {
        return {
          ok: false,
          kind: "refused",
          reason: "the design is not complete — every field must be green before generating",
        };
      }

      const manifest = buildManifest(spec);
      const engine = buildEngine(spec);
      const ui = buildUi(spec);
      // A generated (user) game is a real, runnable baseline — honestly labeled, not claimed finished.
      const generated = { manifest, engine, ui, kind: BASELINE_KIND };
      const check = validatePackage(generated);
      return { ok: check.ok, kind: BASELINE_KIND, errors: check.errors, package: generated };
    }

    return {
      RUNTIME_API,
      HOST,
      BASELINE_KIND,
      buildManifest,
      buildEngine,
      buildUi,
      validatePackage,
      canGenerate,
      generatePackage,
    };
  },
);

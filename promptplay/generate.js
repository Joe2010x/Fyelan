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
      };
    }

    /**
     * The config the generic engine bakes into its state at `createState` (D6: the pure verbs read
     * only their `state`, never a closure over the clock or a global). `maxSeconds` comes from the
     * spec's pacing; `scoring` from the spec's scoring model; `seeded` from the spec's randomness.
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
      };
    }

    /**
     * The generic engine: a real, bounded, D6-pure `browser-1` game derived from the spec. It is the
     * *baseline* a confirmed design yields on its own (the stub-provider analog); the live provider
     * specializes the mechanic later. The pure verbs read only `(state, dt, rng)` — no `Date.now()`,
     * no `Math.random()` (D6) — so a whole run is reproducible from a seeded `rng` in milliseconds.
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
    function buildEngine(spec) {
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
          endedAt: null,
        };
      }

      function start(state) {
        if (state.phase !== "ready") return state;
        return { ...state, phase: "running" };
      }

      /** Any input while running and not finished scores one point. */
      function tap(state) {
        if (state.phase !== "running" || state.endedAt !== null) return state;
        return { ...state, hits: state.hits + 1, score: state.score + 1 };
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
        return {
          ...state,
          phase: ended ? "over" : "running",
          elapsed: ended ? state.maxSeconds : elapsed,
          score,
          hits,
          endedAt: ended ? state.maxSeconds : null,
        };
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
          durationMs: Math.round((state.endedAt ?? state.elapsed) * 1000),
        };
      }

      /**
       * The only part that needs a DOM: a tap surface + a score readout + the clock. The clock and
       * `Math.random` live here (D6), never in the pure verbs. `win` supplies the RNG the pure engine
       * is fed, so a seeded run (a seeded `win` rng) is reproducible in `node --test`.
       */
      function mount(doc, win) {
        const surface = doc && doc.getElementById ? doc.getElementById("game-surface") : null;
        const scoreEl = doc && doc.getElementById ? doc.getElementById("game-score") : null;
        const restartBtn = doc && doc.getElementById ? doc.getElementById("game-restart") : null;
        const stateEl = { current: createState() };
        const rng = win && win.Math ? win.Math.random : () => 0;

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
        }

        function loop() {
          const s = stateEl.current;
          if (s.phase === "running" && !isFinished(s)) {
            stateEl.current = step(s, MAX_DT, rng);
            if (isFinished(stateEl.current)) updateHud();
          }
          if (win && win.requestAnimationFrame) win.requestAnimationFrame(loop);
        }

        if (surface) surface.addEventListener("pointerdown", () => press());
        if (restartBtn) restartBtn.addEventListener("click", () => restart());
        if (win && win.requestAnimationFrame) win.requestAnimationFrame(loop);
        updateHud();
        return { getState: () => stateEl.current, press, restart };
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

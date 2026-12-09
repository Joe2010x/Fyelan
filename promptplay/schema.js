/**
 * The PromptPlay *design* contract (stage A).
 *
 * A game is designed as a structured `spec` — a schema-validated superset of the game
 * `manifest.json`, extended with a rulebook, presentation and a feasibility verdict. The spec is
 * the only thing the design agent ever produces; it is what stage B (generation) consumes and
 * what the roadmap UI renders. The spec is the "contract", so it is designed first and the LLM
 * plugs in later (it only *proposes* field content; see promptplay/fields.js + loop.js).
 *
 * The MVP scope is single-player, browser-hosted games (runtime "browser-1", D18): Sudoku,
 * Tetris, Dino and the like — no opponent, "one refresh is one round", difficulty selectable.
 * Anything outside that set is a feasibility problem, surfaced by promptplay/persona.js.
 *
 * UMD so this is both `node --test`-able and usable in the browser (the same pattern as
 * scripts/games/catalog.js). The pure parts never touch the DOM.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlaySchema = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  /** The only runtime the MVP design targets; a design that cannot run here is a red field. */
  const RUNTIME_TARGET = "browser-1";

  /**
   * The design checklist: the sixteen elements the roadmap renders, in the order the agent works
   * through them. Each entry points at where in the spec the value lives. This list is the single
   * source of truth for "what a game needs" — adding an element is a row here plus a validator in
   * promptplay/fields.js, never an edit to the loop.
   */
  const FIELD_KEYS = [
    { key: "name", path: ["meta", "name"], writes: ["meta.name"], valueType: "string", i18n: "pp.field.name", priority: 1 },
    { key: "type", path: ["game", "type"], writes: ["game.type"], valueType: "string", i18n: "pp.field.type", priority: 2 },
    { key: "concept", path: ["meta", "summary"], writes: ["meta.summary"], valueType: "string", i18n: "pp.field.concept", priority: 3 },
    { key: "mechanic", path: ["rules", "mechanic"], writes: ["rules.mechanic"], valueType: "string", i18n: "pp.field.mechanic", priority: 4 },
    { key: "board", path: ["game", "board"], writes: ["game.board"], valueType: "object", i18n: "pp.field.board", priority: 5 },
    { key: "input", path: ["game", "input"], writes: ["game.input"], valueType: "string", i18n: "pp.field.input", priority: 6 },
    { key: "rules", path: ["rules", "howToPlay"], writes: ["rules.howToPlay"], valueType: "string", i18n: "pp.field.rules", priority: 7 },
    { key: "winlose", path: ["rules"], writes: ["rules.win", "rules.lose"], valueType: "string", i18n: "pp.field.winlose", priority: 8 },
    { key: "scoring", path: ["rules", "scoring"], writes: ["rules.scoring"], valueType: "object", i18n: "pp.field.scoring", priority: 9 },
    { key: "difficulty", path: ["game", "config", "difficulty"], writes: ["game.config.difficulty"], valueType: "array", i18n: "pp.field.difficulty", priority: 10 },
    { key: "pacing", path: ["limits"], writes: ["limits.matchSeconds"], valueType: "number", i18n: "pp.field.pacing", priority: 11 },
    { key: "screens", path: ["presentation"], writes: ["presentation.intro", "presentation.outro"], valueType: "object", i18n: "pp.field.screens", priority: 12 },
    { key: "sound", path: ["presentation"], writes: ["presentation.intro.sound", "presentation.outro.sound"], valueType: "string", i18n: "pp.field.sound", priority: 13 },
    { key: "randomness", path: ["game", "rng", "seeded"], writes: ["game.rng.seeded"], valueType: "boolean", i18n: "pp.field.randomness", priority: 14 },
    { key: "theme", path: ["presentation", "theme"], writes: ["presentation.theme"], valueType: "string", i18n: "pp.field.theme", priority: 15 },
    // Feasibility is decided by the rubric (promptplay/persona.js), never written by a producer.
    { key: "feasibility", path: ["feasibility"], writes: [], valueType: "none", i18n: "pp.field.feasibility", priority: 16 },
  ];

  /**
   * The leaf paths a provider may write, and the value type each must carry. A field's `path` is
   * where the roadmap reads its status; `writes` is what a producer is allowed to set. They differ
   * on purpose (win & lose are two leaves, not the whole `rules` object), so a model can never
   * overwrite a neighbouring answer by writing a parent object.
   */
  const WRITABLE_PATHS = {};
  for (const field of FIELD_KEYS) {
    for (const path of field.writes) WRITABLE_PATHS[path] = field.valueType;
  }
  // The mechanic kind is a label the generation layer reads (not a checklist field), so it is
  // writable by a preset/model but never affects a field's status.
  WRITABLE_PATHS["rules.mechanicKind"] = "string";
  // The numbers behind the win condition (D41). Written as one object (it has no checklist field of
  // its own), so a producer can never overwrite a neighbouring answer through it.
  WRITABLE_PATHS["rules.goal"] = "object";

  /**
   * A fresh, structurally valid spec with only the *structural* defaults set. Decidable fields
   * (theme, sound, difficulty, pacing, …) start empty so the roadmap shows them as "not decided"
   * rather than silently "done"; a default is *applied* by the agent, never assumed.
   */
  function emptyDesign() {
    return {
      meta: {
        id: "",
        name: "",
        summary: "",
        category: "solo", // MVP: single-player only
        subType: "",
        author: { type: "user", id: "", level: 1, stars: 0 },
        createdAt: "",
      },
      game: {
        type: "single-player", // MVP-locked; the agent may not change this in scope
        vsAI: false,
        realtime: true,
        board: { layout: "", size: 0 },
        input: "",
        rng: { seeded: true },
        config: { difficulty: [] },
      },
      rules: {
        mechanic: "",
        mechanicKind: "",
        howToPlay: "",
        win: "",
        lose: "",
        scoring: { model: "", rules: "" },
        // The *numbers* behind the win condition (D41). Optional and structured on purpose: a
        // deterministic review cannot check "collect 10 gems across 5 levels" from prose. `kind` is
        // what winning means mechanically; `target` how much of it is needed; `perLevel`/`levels`
        // how much is available. All zero/empty = not stated, and the review stays quiet.
        goal: { kind: "", target: 0, perLevel: 0, levels: 0 },
      },
      presentation: {
        intro: { screen: "", sound: "" },
        outro: { screen: "", sound: "" },
        ui: { layout: "" },
        theme: "",
      },
      limits: {
        matchSeconds: 0,
        rematchSeconds: 5,
        restartOnRefresh: true,
      },
      feasibility: { runnableInBrowser1: true, reasons: [], needs: [] },
    };
  }

  /**
   * A complete reference design (a simple single-player Sudoku), used by tests and as an example.
   * It is a spec every field validator accepts as green — the shape stage B would generate from.
   */
  function sampleDesign() {
    const spec = emptyDesign();
    spec.meta.id = "sudoku-20261207-0001";
    spec.meta.name = "Sudoku";
    spec.meta.summary = "Fill the 9×9 grid so every row, column and box holds 1–9 once.";
    spec.meta.subType = "puzzle";
    spec.meta.author = { type: "user", id: "u-1", level: 1, stars: 0 };
    spec.meta.createdAt = "2026-12-07T00:00:00.000Z";
    spec.game.vsAI = false;
    spec.game.realtime = true;
    spec.game.board = { layout: "grid", size: 9 };
    spec.game.input = "click";
    spec.game.rng = { seeded: true };
    spec.game.config = { difficulty: ["easy", "medium", "hard"] };
    spec.rules.mechanic = "Place a digit in an empty cell.";
    spec.rules.mechanicKind = "grid-deduction";
    spec.rules.howToPlay = "Fill every empty cell with 1–9, one per row, column and 3×3 box.";
    spec.rules.win = "The whole grid is filled and every row, column and box is a valid 1–9.";
    spec.rules.lose = "A cell is filled with a value that breaks a row, column or box.";
    spec.rules.scoring = { model: "score", rules: "Fewer wrong placements, and faster solves, score higher." };
    spec.presentation.intro = { screen: "default", sound: "default" };
    spec.presentation.outro = { screen: "default", sound: "default" };
    spec.presentation.ui = { layout: "grid" };
    spec.presentation.theme = "auto";
    spec.limits.matchSeconds = 900;
    spec.limits.rematchSeconds = 5;
    spec.limits.restartOnRefresh = true;
    spec.feasibility = { runnableInBrowser1: true, reasons: [], needs: ["seed the puzzle from a seed"] };
    return spec;
  }

  function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  /**
   * Structural validation: the spec must be *well-formed* (right types, allowed values, sane
   * ranges). Deliberately lenient about *completeness* — a fresh emptyDesign() passes, and a
   * half-filled spec passes; incompleteness and infeasibility are a field's status (yellow/red),
   * decided by promptplay/fields.js, not a structural failure. Mirrors the spirit of
   * game/registry.js but returns errors instead of throwing so the roadmap can show a red reason.
   */
  function validateShape(spec) {
    const errors = [];
    if (!isObject(spec)) {
      return { ok: false, errors: ["spec: not an object"] };
    }

    const meta = spec.meta;
    if (!isObject(meta)) errors.push("meta: not an object");
    else {
      if (typeof meta.id !== "string") errors.push("meta.id: must be a string");
      if (typeof meta.name !== "string") errors.push("meta.name: must be a string");
      if (typeof meta.summary !== "string") errors.push("meta.summary: must be a string");
      if (typeof meta.category !== "string") errors.push("meta.category: must be a string");
      if (typeof meta.subType !== "string") errors.push("meta.subType: must be a string");
      if (!isObject(meta.author)) errors.push("meta.author: not an object");
      else {
        if (!["user", "builtin"].includes(meta.author.type)) errors.push("meta.author.type: not user|builtin");
        if (typeof meta.author.id !== "string") errors.push("meta.author.id: must be a string");
        if (!Number.isInteger(meta.author.level) || meta.author.level < 1) errors.push("meta.author.level: integer >= 1");
        if (!Number.isInteger(meta.author.stars) || meta.author.stars < 0) errors.push("meta.author.stars: integer >= 0");
      }
      if (typeof meta.createdAt !== "string") errors.push("meta.createdAt: must be a string");
    }

    const game = spec.game;
    if (!isObject(game)) errors.push("game: not an object");
    else {
      if (typeof game.type !== "string") errors.push("game.type: must be a string");
      if (typeof game.vsAI !== "boolean") errors.push("game.vsAI: must be a boolean");
      if (typeof game.realtime !== "boolean") errors.push("game.realtime: must be a boolean");
      if (!isObject(game.board)) errors.push("game.board: not an object");
      else {
        if (typeof game.board.layout !== "string") errors.push("game.board.layout: must be a string");
        if (!Number.isInteger(game.board.size) || game.board.size < 0) errors.push("game.board.size: integer >= 0");
      }
      if (typeof game.input !== "string") errors.push("game.input: must be a string");
      if (!isObject(game.rng)) errors.push("game.rng: not an object");
      else if (typeof game.rng.seeded !== "boolean") errors.push("game.rng.seeded: must be a boolean");
      if (!isObject(game.config)) errors.push("game.config: not an object");
      else if (!Array.isArray(game.config.difficulty)) errors.push("game.config.difficulty: must be an array");
    }

    const rules = spec.rules;
    if (!isObject(rules)) errors.push("rules: not an object");
    else {
      for (const key of ["mechanic", "howToPlay", "win", "lose"]) {
        if (typeof rules[key] !== "string") errors.push(`rules.${key}: must be a string`);
      }
      if (!isObject(rules.scoring)) errors.push("rules.scoring: not an object");
      else {
        if (typeof rules.scoring.model !== "string") errors.push("rules.scoring.model: must be a string");
        if (typeof rules.scoring.rules !== "string") errors.push("rules.scoring.rules: must be a string");
      }
      // `rules.goal` is optional: a draft saved before it existed is still valid (D41), and a design
      // that never stated its numbers is a design, not a broken file.
      if (rules.goal !== undefined) {
        if (!isObject(rules.goal)) errors.push("rules.goal: not an object");
        else {
          if (!["", "collect", "clear", "score", "survive"].includes(rules.goal.kind)) {
            errors.push("rules.goal.kind: not a known goal");
          }
          for (const key of ["target", "perLevel", "levels"]) {
            if (!Number.isInteger(rules.goal[key]) || rules.goal[key] < 0) {
              errors.push(`rules.goal.${key}: integer >= 0`);
            }
          }
        }
      }
    }

    const presentation = spec.presentation;
    if (!isObject(presentation)) errors.push("presentation: not an object");
    else {
      for (const which of ["intro", "outro"]) {
        if (!isObject(presentation[which])) errors.push(`presentation.${which}: not an object`);
        else {
          if (typeof presentation[which].screen !== "string") errors.push(`presentation.${which}.screen: must be a string`);
          if (typeof presentation[which].sound !== "string") errors.push(`presentation.${which}.sound: must be a string`);
        }
      }
      if (!isObject(presentation.ui)) errors.push("presentation.ui: not an object");
      else if (typeof presentation.ui.layout !== "string") errors.push("presentation.ui.layout: must be a string");
      if (typeof presentation.theme !== "string") errors.push("presentation.theme: must be a string");
    }

    const limits = spec.limits;
    if (!isObject(limits)) errors.push("limits: not an object");
    else {
      if (!Number.isInteger(limits.matchSeconds) || limits.matchSeconds < 0) errors.push("limits.matchSeconds: integer >= 0");
      if (!Number.isInteger(limits.rematchSeconds) || limits.rematchSeconds < 0) errors.push("limits.rematchSeconds: integer >= 0");
      if (typeof limits.restartOnRefresh !== "boolean") errors.push("limits.restartOnRefresh: must be a boolean");
    }

    const feasibility = spec.feasibility;
    if (!isObject(feasibility)) errors.push("feasibility: not an object");
    else {
      if (typeof feasibility.runnableInBrowser1 !== "boolean") errors.push("feasibility.runnableInBrowser1: must be a boolean");
      if (!Array.isArray(feasibility.reasons)) errors.push("feasibility.reasons: must be an array");
      if (!Array.isArray(feasibility.needs)) errors.push("feasibility.needs: must be an array");
    }

    return { ok: errors.length === 0, errors };
  }

  /** A deep clone so a caller can never mutate a returned empty/sample spec in place. */
  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  return {
    RUNTIME_TARGET,
    FIELD_KEYS,
    WRITABLE_PATHS,
    emptyDesign,
    sampleDesign,
    validateShape,
    clone,
  };
});



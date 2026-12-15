/**
 * Per-mechanic build notes (D59): what a good engine for a classic game must actually do.
 *
 * The contract is generic on purpose — the model writes the engine from the design brief. But a
 * live transcript showed the generic contract leaves too much to guesswork: a Sudoku came back
 * without place/erase verbs, with the game logic hidden inside DOM closures, and with a grid that
 * was rebuilt every frame. These notes are *guidance for the model* (not templates, no code is
 * generated here — D51's rule that the engine is model-written stays): layout, interaction and
 * rendering for the mechanics the catalogue knows. They travel with the codegen prompt as
 * `buildNotes`; a mechanic without notes simply gets none.
 *
 * UMD; depends on nothing but the spec's shape.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayRecipes = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const RECIPES = {
    "grid-deduction": {
      layout: "A static 9×9 grid of 81 cell buttons sized by config.look (cell.px, gapPx, surface.maxWidthPx); draw the nine 3×3 boxes from config.look.group.rows/cols with a border of config.look.group.borderPx on the box edges (write complete CSS values like `2px solid #000`) and alternating shading when config.look.group.shade is true. Put the difficulty selector (config.difficulty) ABOVE the grid. Do NOT build a permanently visible digit pad: create a square 1–9 + erase popover once, hidden by default, and show it positioned just below the selected editable cell.",
      interaction: "createState() returns a fully initialised, playable state: real board/solution/givens arrays for the first difficulty (never null/empty placeholders), so every pure verb works without mount having run. tap(state, x, y) selects a non-given cell and gives the selected cell coordinates (it clears the selection and never opens the pad when a given cell is tapped); place(state, digit) writes the digit into the selected non-given cell; erase(state) clears it; withDifficulty(state, level) starts a fresh, fully initialised puzzle for easy/medium/hard. Use a seeded PRNG in the pure code — never Math.random inside tap/place/erase/withDifficulty/summary (the sandbox replays twice and rejects a non-deterministic engine); mount sets state.seed from win.Math.random and calls withDifficulty to reshuffle, and withDifficulty keeps state.seed. Generate the puzzle by deterministically shuffling a valid solution and removing cells while keeping a unique solution — givens must be randomly scattered across the whole grid (never a modulo or row-major pattern), each difficulty must keep a playable number of clues (easy ~40, medium ~30, hard ~24; never an empty grid), and the three difficulties must differ. A wrong digit counts a mistake and is highlighted red; do not end the run on a single wrong digit unless the spec's lose rule says so. A full valid grid sets phase 'over' and won: true.",
      rendering: "Keep references to the 81 cell nodes and the popover buttons; render() only updates textContent, style and visibility. Highlight the selected cell and its row/column/3×3 box, style given digits and entered digits differently, show mistakes and time in #game-score, and show an explicit win/lose message on game over. Build the DOM once in mount() — never inside requestAnimationFrame; restart() and a difficulty change must keep the frame loop running after a finished match.",
    },
    "sliding-blocks": {
      layout: "A 4×5 board from config.look.cell.px: one 2×2 goal block, four 1×2 pieces, one 2×1 piece, four 1×1 pieces and two empty cells; mark the exit at the bottom middle two cells with config.look.labels.exit.",
      interaction: "tap(state, x, y) moves the piece at (x, y) when exactly one legal step exists, or pulls the only piece that can slide into an empty cell; a drag maps to one step. move(state, pieceId, dx, dy) is the pure step; the 2×2 block reaching the exit wins (phase 'over', won: true).",
      rendering: "Build the cell and piece nodes once and update their style/text per state; the frame loop only repaints.",
    },
    "falling-blocks": {
      layout: "A grid from config.board.size and config.look.cell.px with a next-piece preview and the score.",
      interaction: "softDrop(state), move(state, dx) and rotate(state) are the pure verbs; a completed row clears and scores; the match ends at maxSeconds.",
      rendering: "One fixed grid of cell nodes; render() recolours cells only — never re-creates them per frame.",
    },
  };

  function kindOf(spec) {
    const kind = spec && spec.rules ? spec.rules.mechanicKind : "";
    return typeof kind === "string" ? kind.trim() : "";
  }

  /** The build notes for a design's mechanic, as one prompt paragraph (empty when unknown). */
  function forCodegen(spec) {
    const recipe = RECIPES[kindOf(spec)];
    if (!recipe) return "";
    return [recipe.layout, recipe.interaction, recipe.rendering].filter(Boolean).join(" ");
  }

  return { RECIPES, forCodegen };
});

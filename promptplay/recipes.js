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
      layout: "Bind the frame-owned chrome FIRST: `const view = ui.shell({ doc, labels, levels: config.difficulty, value: state.level, onChange, onRestart })` — it renders the difficulty selector into the top bar (#pp-difficulty), the HUD into #game-score, the status line into #pp-status, the restart button into the footer and the win/lose card into #pp-overlay, so never build those yourself (a difficulty control outside #pp-difficulty fails ui_shell_missing). Build the 9×9 grid with the ui kit: `ui.grid({ doc, rows: 9, cols: 9, groupCols: config.look.group.cols, groupRows: config.look.group.rows, cellPx: config.look.cell.px, gapPx: config.look.cell.gapPx, groupBorderPx: config.look.group.borderPx, shade: config.look.group.shade, maxWidthPx: config.look.surface.maxWidthPx, onCell })` — the kit puts the thick border ONLY on the 3×3 box edges and alternates the shade; never hand-write borders and never give every cell the group border width. Create the square 1–9 + erase pad once with `ui.popover({ doc, digits, onDigit, onErase })` (hidden by default; show it under the selected editable cell; never on a given cell) and append its root to the grid root. Append the grid root to view.stage (#game-surface) — the stage holds the board only.",
      interaction: "createState() returns a fully initialised, playable state: real board/solution/givens arrays for the first difficulty (never null/empty placeholders), so every pure verb works without mount having run. tap(state, x, y) selects a non-given cell and gives the selected cell coordinates (it clears the selection and never opens the pad when a given cell is tapped); place(state, digit) writes the digit into the selected non-given cell; erase(state) clears it; withDifficulty(state, level) starts a fresh, fully initialised puzzle for easy/medium/hard. Use a seeded PRNG in the pure code — never Math.random inside tap/place/erase/withDifficulty/summary (the sandbox replays twice and rejects a non-deterministic engine); mount sets state.seed from win.Math.random and calls withDifficulty to reshuffle, and withDifficulty keeps state.seed. Generate the puzzle by deterministically shuffling a valid solution and removing cells while keeping a unique solution — givens must be randomly scattered across the whole grid (never a modulo or row-major pattern), each difficulty must keep a playable number of clues (easy ~40, medium ~30, hard ~24; never an empty grid), and the three difficulties must differ. A wrong digit counts a mistake and is highlighted red; do not end the run on a single wrong digit unless the spec's lose rule says so. A full valid grid sets phase 'over' and won: true.",
      rendering: "Keep the ui.grid cells and ui.popover buttons; render() only updates textContent, style and visibility. Highlight the selected cell, style given digits and entered digits differently, write the HUD with view.hud.set({ score, time, mistakes, level }) and announce the end of the match with view.setResult({ outcome: 'win' | 'lose', detail }) — and view.hideResult() + view.status.set('') while it is running; never hand-build a status line or a result card. Build the DOM once in mount() with the ui kit — never inside requestAnimationFrame and never by clearing/re-creating nodes; restart() must reset the state, hide the card and re-arm the frame loop, and a difficulty change must keep the loop running.",
    },
    "sliding-blocks": {
      layout: "Bind the frame chrome with `const view = ui.shell({ doc, labels, levels: config.difficulty, value: state.level, onChange, onRestart })` — the HUD, status line, restart button and win/lose card come from the frame, never build them yourself. A 4×5 board from config.look.cell.px: one 2×2 goal block, four 1×2 pieces, one 2×1 piece, four 1×1 pieces and two empty cells; mark the exit at the bottom middle two cells with config.look.labels.exit. Build the 20 board cells and the pieces in mount (ui.grid({ rows: 5, cols: 4, onCell }) or 20+ cell nodes) and append them to view.stage — the sandbox checks that the surface really holds the rendered board.",
      interaction: "tap(state, x, y) moves the piece at (x, y) when exactly one legal step exists, or pulls the only piece that can slide into an empty cell; a drag maps to one step. move(state, pieceId, dx, dy) is the pure step; the 2×2 block reaching the exit wins (phase 'over', won: true).",
      rendering: "Build the cell and piece nodes once and update their style/text per state; the frame loop only repaints. Write the moves with view.hud.set({ moves, time }), show the result with view.setResult({ outcome: 'win' | 'lose', detail }), and hide it again on restart — restart() must reset the state and re-arm the frame loop.",
    },
    "falling-blocks": {
      layout: "Bind the frame chrome with `const view = ui.shell({ doc, labels, levels: config.difficulty, value: state.level, onChange, onRestart })` — the HUD, status line, restart button and win/lose card come from the frame, never build them yourself. A grid from config.board.size and config.look.cell.px with a next-piece preview. Render the 10×20 board in mount — ui.grid({ rows: 20, cols: 10, ... }) or 200 cell nodes — and write the lines/score with view.hud.set({ lines, score, level, time }) on the first render: the sandbox rejects a blank surface (ui_grid_missing) or an empty score line (ui_score_missing).",
      interaction: "softDrop(state), move(state, dx) and rotate(state) are the pure verbs; a completed row clears and scores; the match ends at maxSeconds.",
      rendering: "One fixed grid of cell nodes; render() recolours cells only — never re-creates them per frame. Show the top-out with view.setResult({ outcome: 'lose', detail }), hide it on restart, and make restart() reset the state and re-arm the frame loop.",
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

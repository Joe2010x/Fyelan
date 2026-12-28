/**
 * A deterministic glyph for a game's mechanic — no image generation, no storage.
 *
 * A listing stores `spec.rules.mechanicKind` (or the author's own icon key). The profile, the public
 * card and the game page all map it through this one table, so a new mechanic needs one line here and
 * nothing else. UMD so `node --test` can check the fallback without a DOM.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanGameIcons = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const FALLBACK = "🎮";
  const GLYPHS = {
    klotski: "🧩",
    puzzle: "🧩",
    falling: "🧱",
    blocks: "🧱",
    tetris: "🧱",
    snake: "🐍",
    sudoku: "🔢",
    "grid-deduction": "🔢",
    race: "🏁",
    maze: "🌀",
    memory: "🃏",
    card: "🃏",
    quiz: "❓",
    shooter: "🚀",
    runner: "🏃",
    tap: "👆",
    word: "🔤",
    match: "🔗",
    platformer: "🦘",
    dino: "🦖",
    gomoku: "⚫",
    mastermind: "🔐",
    "2048": "🔢",
    snake: "🐍",
    connect4: "🔴",
    battleship: "🚢",
  };

  function glyph(id) {
    return GLYPHS[String(id || "").toLowerCase()] || FALLBACK;
  }

  return { FALLBACK, GLYPHS, glyph };
});

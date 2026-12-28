/**
 * The client-side games catalogue: the one list `/play` renders from.
 *
 * Two kinds of game live here, told apart by `host`:
 *   - `host: "room"`     — a server game: the rules run in the portable runtime (`game/`) and
 *                          players join a room at the runtime URL. The hub only links to it.
 *   - `host: "browser"`  — a built-in fallback game: `manifest` + a pure engine that runs
 *                          entirely in the browser (`scripts/games/<id>/`). No runtime, no docker,
 *                          no network — these are what keep `/play` usable when everything else is
 *                          down (see docs/promptplay-platform.md §4 "Client runtime").
 *
 * Adding a browser game is: drop a package under `scripts/games/<id>/` and add one entry here.
 * The catalogue is a menu, not a loader: it never imports a game engine, it only carries pointers.
 *
 * Require-able from `node --test` (it touches no DOM at load), so the catalogue can be validated
 * as it grows toward the 10–20 built-in games the fallback tier is meant to hold.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanGames = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const games = [
    {
      id: "mastermind",
      host: "room",
      runtime: "1",
      href: "/r",
      i18n: {
        title: "play.mastermind.title",
        lead: "play.mastermind.lead",
        cta: "play.mastermind.cta",
        tag: "play.mastermind.tag",
      },
    },
    {
      id: "connect4",
      host: "room",
      runtime: "1",
      href: "/r",
      i18n: {
        title: "play.connect4.title",
        lead: "play.connect4.lead",
        cta: "play.connect4.cta",
        tag: "play.connect4.tag",
      },
    },
    {
      id: "battleship",
      host: "room",
      runtime: "1",
      href: "/r",
      i18n: {
        title: "play.battleship.title",
        lead: "play.battleship.lead",
        cta: "play.battleship.cta",
        tag: "play.battleship.tag",
      },
    },
    {
      id: "dino",
      host: "browser",
      runtime: "browser-1",
      href: "/dino",
      // Kept identical to `manifest` in scripts/games/dino/dino.js; tests/game-catalog.test.js
      // fails if the two drift, the same way the workflow test guards the two `ws` versions.
      manifest: {
        id: "dino",
        host: "browser",
        runtime: "browser-1",
        name: "Dino Run",
        summary: "Jump over obstacles and chase a high score in a solo browser run.",
        author: { type: "builtin", id: "fyelan" },
        players: { min: 1, max: 1 },
        mode: "solo",
      },
      i18n: {
        title: "play.dino.title",
        lead: "play.dino.lead",
        cta: "play.dino.cta",
        tag: "play.dino.tag",
      },
    },
    {
      id: "2048",
      host: "browser",
      runtime: "browser-1",
      href: "/2048",
      manifest: {
        id: "2048",
        host: "browser",
        runtime: "browser-1",
        name: "2048",
        summary: "Slide and merge tiles to reach 2048 — a solo puzzle that runs entirely in your browser.",
        author: { type: "builtin", id: "fyelan" },
        players: { min: 1, max: 1 },
        mode: "solo",
      },
      i18n: {
        title: "play.2048.title",
        lead: "play.2048.lead",
        cta: "play.2048.cta",
        tag: "play.2048.tag",
      },
    },
    {
      id: "snake",
      host: "browser",
      runtime: "browser-1",
      href: "/snake",
      manifest: {
        id: "snake",
        host: "browser",
        runtime: "browser-1",
        name: "Snake",
        summary: "Guide a snake to eat food and grow without hitting the wall or itself.",
        author: { type: "builtin", id: "fyelan" },
        players: { min: 1, max: 1 },
        mode: "solo",
      },
      i18n: {
        title: "play.snake.title",
        lead: "play.snake.lead",
        cta: "play.snake.cta",
        tag: "play.snake.tag",
      },
    },
    {
      id: "gomoku",
      host: "browser",
      runtime: "browser-1",
      href: "/gomoku",
      // Kept identical to `manifest` in scripts/games/gomoku/gomoku.js (test-guarded, like dino).
      manifest: {
        id: "gomoku",
        host: "browser",
        runtime: "browser-1",
        name: "Gomoku",
        summary: "Get five stones in a row against a rule-based AI — easy, medium or hard, all in your browser.",
        author: { type: "builtin", id: "fyelan" },
        players: { min: 1, max: 1 },
        mode: "solo",
      },
      i18n: {
        title: "play.gomoku.title",
        lead: "play.gomoku.lead",
        cta: "play.gomoku.cta",
        tag: "play.gomoku.tag",
      },
    },
  ];

  function listGames() {
    return games.map((game) => ({ ...game }));
  }

  function getGame(id) {
    return games.find((game) => game.id === id) || null;
  }

  return { games, listGames, getGame };
});

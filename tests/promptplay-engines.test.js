const test = require("node:test");
const assert = require("node:assert/strict");
const schema = require("../promptplay/schema.js");
const generate = require("../promptplay/generate.js");

/**
 * The real mechanic engines behind `rules.mechanicKind`: a confirmed design now generates a game
 * that can actually be played (Klotski / falling blocks), not only the tap baseline. The pure verbs
 * are exercised here without a DOM; the mount is the browser half (covered by the page test).
 */
function specFor(mechanic) {
  const spec = schema.sampleDesign();
  spec.rules.mechanicKind = mechanic;
  return spec;
}

function seededRng(seed = 7) {
  let i = seed;
  return () => {
    i = (i * 1103515245 + 12345) & 0x7fffffff;
    return i / 0x7fffffff;
  };
}

function packageFor(mechanic) {
  const result = generate.generatePackage(specFor(mechanic));
  assert.equal(result.ok, true, result.errors.join("; "));
  return result.package;
}

test("a sliding-blocks design generates the Klotski engine, not the tap baseline", () => {
  const pkg = packageFor("sliding-blocks");
  assert.equal(pkg.manifest.mechanic, "sliding-blocks");
  const state = pkg.engine.createState();
  assert.equal(state.pieces.length, 10);
  assert.equal(state.phase, "ready");
  assert.equal(typeof pkg.engine.move, "function", "the engine exposes the pure move verb");
});

test("Klotski: a block slides into an empty cell and an illegal move changes nothing", () => {
  const engine = packageFor("sliding-blocks").engine;
  let state = engine.start(engine.createState());
  // The bottom-left soldier can slide right into the empty cell at (1,4).
  state = engine.move(state, "soldier-3", 1, 0);
  assert.equal(state.moves, 1);
  assert.equal(state.pieces.find((piece) => piece.id === "soldier-3").x, 1);
  // The king cannot move down: Guan Yu blocks row 2.
  const before = state;
  state = engine.move(state, "caocao", 0, 1);
  assert.equal(state.moves, before.moves, "an illegal move is a no-op, never a silent teleport");
  // A click on a block is the same first-legal-step verb.
  const clicked = engine.tap(state, 0, 4);
  assert.ok(clicked.moves === state.moves || clicked.moves === state.moves + 1);
});

test("Klotski: the 2×2 block reaching the exit wins", () => {
  const engine = packageFor("sliding-blocks").engine;
  let state = engine.start(engine.createState());
  // A minimal near-win state: the king one row above the exit, nothing in the way.
  state = { ...state, pieces: [{ id: "caocao", label: "曹", w: 2, h: 2, x: 1, y: 2 }] };
  state = engine.move(state, "caocao", 0, 1);
  assert.equal(state.won, true);
  assert.equal(state.phase, "over");
  assert.equal(engine.isFinished(state), true);
  assert.ok(engine.score(state) > 0);
});

test("Klotski: an ambiguous click does nothing, and a drag direction is honoured", () => {
  const engine = packageFor("sliding-blocks").engine;
  let state = engine.start(engine.createState());
  // A lone soldier in the middle has four legal steps: a click must not guess one.
  state = { ...state, pieces: [{ id: "soldier-1", label: "兵", w: 1, h: 1, x: 1, y: 1 }] };
  const clicked = engine.tap(state, 1, 1);
  assert.equal(clicked.moves, 0, "four legal directions → no click move");
  const right = engine.move(state, "soldier-1", 1, 0);
  assert.equal(right.pieces[0].x, 2);
  assert.equal(right.moves, 1);
});

test("Klotski: clicking an empty cell pulls the only block that can enter it", () => {
  const engine = packageFor("sliding-blocks").engine;
  let state = engine.start(engine.createState());
  state = { ...state, pieces: [{ id: "soldier-1", label: "兵", w: 1, h: 1, x: 0, y: 0 }] };
  const moved = engine.tap(state, 1, 0);
  assert.equal(moved.pieces[0].x, 1);
  assert.equal(moved.moves, 1);
});

test("Klotski is bounded and deterministic", () => {
  const engine = packageFor("sliding-blocks").engine;
  let state = engine.start(engine.createState());
  let guard = 0;
  while (!engine.isFinished(state) && guard < 100000) {
    state = engine.step(state, 0.05);
    guard += 1;
  }
  assert.equal(state.maxSeconds, 900, "the spec's pacing bounds the match");
  assert.equal(Math.round(state.endedAt * 1000), 900_000);

  const run = () => {
    let s = engine.start(engine.createState());
    s = engine.tap(s, 0, 4);
    s = engine.tap(s, 0, 4);
    s = engine.tap(s, 1, 3);
    return s;
  };
  assert.deepEqual(run(), run());
});

test("a Sudoku design generates the Sudoku engine, not the tap baseline", () => {
  const pkg = packageFor("grid-deduction");
  assert.equal(pkg.engineKind, "sudoku");
  assert.equal(pkg.manifest.mechanic, "grid-deduction");
  const state = pkg.engine.createState();
  assert.equal(state.board.length, 9);
  assert.equal(state.difficulty, "easy");
  assert.equal(state.board.flat().filter(Boolean).length, 42, "easy reveals the classic puzzle's blanks");
});

test("Sudoku: a correct digit fills the cell, a wrong one costs a mistake, three end the run", () => {
  const engine = packageFor("grid-deduction").engine;
  let state = engine.start(engine.createState());
  state = engine.withDifficulty(state, "medium"); // medium row 0, col 2 is blank; its solution is 4
  state = engine.tap(state, 2, 0);
  state = engine.place(state, 4);
  assert.equal(state.board[0][2], 4);
  assert.equal(state.mistakes, 0);

  state = engine.tap(state, 3, 0); // row 0, col 3: solution 6
  state = engine.place(state, 1);
  assert.equal(state.mistakes, 1);
  assert.deepEqual(state.wrongAt, { x: 3, y: 0 });
  assert.equal(state.phase, "running");

  state = engine.tap(state, 3, 0);
  state = engine.place(state, 1);
  state = engine.tap(state, 3, 0);
  state = engine.place(state, 1);
  assert.equal(state.phase, "over");
  assert.equal(state.won, false);
});

test("Sudoku: filling every blank wins, and the match is bounded", () => {
  const engine = packageFor("grid-deduction").engine;
  const solution = [
    [5, 3, 4, 6, 7, 8, 9, 1, 2],
    [6, 7, 2, 1, 9, 5, 3, 4, 8],
    [1, 9, 8, 3, 4, 2, 5, 6, 7],
    [8, 5, 9, 7, 6, 1, 4, 2, 3],
    [4, 2, 6, 8, 5, 3, 7, 9, 1],
    [7, 1, 3, 9, 2, 4, 8, 5, 6],
    [9, 6, 1, 5, 3, 7, 2, 8, 4],
    [2, 8, 7, 4, 1, 9, 6, 3, 5],
    [3, 4, 5, 2, 8, 6, 1, 7, 9],
  ];
  let state = engine.start(engine.createState());
  for (let y = 0; y < 9; y += 1) {
    for (let x = 0; x < 9; x += 1) {
      if (state.given[y][x]) continue;
      state = engine.tap(state, x, y);
      state = engine.place(state, solution[y][x]);
    }
  }
  assert.equal(state.won, true);
  assert.equal(state.phase, "over");
  assert.ok(engine.score(state) > 0);

  let timed = engine.start(engine.createState());
  let guard = 0;
  while (!engine.isFinished(timed) && guard < 200000) {
    timed = engine.step(timed, 0.05);
    guard += 1;
  }
  assert.equal(timed.maxSeconds, 900);
  assert.equal(Math.round(timed.endedAt * 1000), 900_000);
});

test("a falling-blocks design generates a playable falling engine", () => {
  const pkg = packageFor("falling-blocks");
  assert.equal(pkg.manifest.mechanic, "falling-blocks");
  const engine = pkg.engine;
  let state = engine.start(engine.createState());
  assert.equal(state.active, null, "the piece spawns on the first stepped frame");
  state = engine.step(state, 0.05, seededRng());
  assert.ok(state.active, "a piece is falling");
  assert.equal(state.board.length, 20);
  assert.equal(state.board[0].length, 10);
});

test("falling blocks: move, rotate and soft drop are legal-only", () => {
  const engine = packageFor("falling-blocks").engine;
  const base = engine.step(engine.start(engine.createState()), 0.05, seededRng());

  const shifted = engine.move(base, -1);
  assert.equal(shifted.active.x, base.active.x - 1);
  const rotated = engine.tap(base);
  assert.equal(rotated.active.rot, (base.active.rot + 1) % 4);
  const dropped = engine.softDrop(base, seededRng());
  assert.ok(dropped.active.y >= base.active.y);
  // Left of the wall is not legal: the piece stays put instead of leaving the board.
  const pinned = engine.move({ ...base, active: { ...base.active, x: 0 } }, -1);
  assert.equal(pinned.active.x, 0);
});

test("falling blocks are bounded and deterministic from a seeded rng", () => {
  const engine = packageFor("falling-blocks").engine;
  const run = () => {
    let state = engine.start(engine.createState());
    const rng = seededRng();
    for (let i = 0; i < 400; i += 1) state = engine.step(state, 0.05, rng);
    return state;
  };
  const first = run();
  const second = run();
  assert.deepEqual(first, second);

  let end = engine.start(engine.createState());
  let guard = 0;
  while (!engine.isFinished(end) && guard < 200000) {
    end = engine.step(end, 0.05, seededRng());
    guard += 1;
  }
  assert.equal(engine.isFinished(end), true, "the match ends on its own (D7)");
  assert.ok(end.endedAt <= end.maxSeconds, "a top-out or the deadline ends it, never later");
});

test("Sudoku draw: the nine 3×3 boxes are visibly grouped by a thicker border and alternating shade (D55)", () => {
  const engine = packageFor("grid-deduction").engine;
  const created = [];
  const nodes = new Map();
  for (const id of ["game-surface", "game-score", "game-restart"]) {
    nodes.set(id, {
      id, textContent: "", style: {}, attrs: {}, listeners: {},
      children: [], append(...kids) { this.children.push(...kids); },
      setAttribute(key, value) { this.attrs[key] = value; },
      addEventListener(type, fn) { this.listeners[type] = fn; },
    });
  }
  const doc = {
    getElementById: (id) => nodes.get(id) || null,
    createElement: (tag) => {
      const node = {
        tagName: String(tag).toUpperCase(), textContent: "", style: {}, attrs: {}, listeners: {},
        children: [], append(...kids) { this.children.push(...kids); },
        setAttribute(key, value) { this.attrs[key] = value; },
        addEventListener(type, fn) { this.listeners[type] = fn; },
      };
      created.push(node);
      return node;
    },
  };
  const win = { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} };
  const mounted = engine.mount(doc, win, {});
  assert.ok(mounted && typeof mounted.stop === "function");

  // Node 0 is the grid container; the next 81 created nodes are the cells (row-major), so
  // (x=2,y=0) closes the first 3×3 box.
  const cell = (x, y) => created[1 + y * 9 + x];
  const style = (node) => node.attrs.style || "";
  assert.match(style(cell(2, 0)), /border-right:2px solid/, "the box edge is a heavier border");
  assert.match(style(cell(0, 2)), /border-bottom:2px solid/);
  assert.equal(/border-right:2px/.test(style(cell(1, 0))), false, "a cell inside a box has no heavy edge");
  // Two adjacent boxes are shaded differently (alternating background).
  const bg = (node) => (style(node).match(/background:([^;]+)/) || [])[1] || "";
  assert.notEqual(bg(cell(0, 0)), bg(cell(3, 0)), "adjacent 3×3 boxes alternate their shade");
  mounted.stop();
});

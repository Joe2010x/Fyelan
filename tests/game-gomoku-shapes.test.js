const test = require("node:test");
const assert = require("node:assert/strict");

const shapes = require("../games/gomoku/shapes.js");

const DIRS = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
];

function at(shape, r, c) {
  if (r < 0 || r >= shape.rows || c < 0 || c >= shape.cols) return false;
  return shape.mask[r * shape.cols + c] === true;
}

/** The longest unbroken run of playable cells in any of the four line directions. */
function longestLine(shape) {
  let longest = 0;
  for (const [dr, dc] of DIRS) {
    for (let r = 0; r < shape.rows; r += 1) {
      for (let c = 0; c < shape.cols; c += 1) {
        if (!at(shape, r, c)) continue;
        if (at(shape, r - dr, c - dc)) continue; // only count from the start of a run
        let run = 0;
        while (at(shape, r + run * dr, c + run * dc)) run += 1;
        if (run > longest) longest = run;
      }
    }
  }
  return longest;
}

/** How many playable cells one flood fill from the first cell reaches (orthogonal steps only). */
function reachable(shape) {
  const first = shape.mask.findIndex((open) => open);
  const seen = new Set([first]);
  const queue = [first];
  while (queue.length > 0) {
    const index = queue.shift();
    const r = Math.floor(index / shape.cols);
    const c = index - r * shape.cols;
    const neighbours = [
      [r, c + 1],
      [r, c - 1],
      [r + 1, c],
      [r - 1, c],
    ];
    for (const [nr, nc] of neighbours) {
      if (!at(shape, nr, nc)) continue;
      const next = nr * shape.cols + nc;
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen.size;
}

test("the room ships twenty to thirty distinct board shapes", () => {
  assert.ok(shapes.SHAPES.length >= 20, `only ${shapes.SHAPES.length} shapes`);
  assert.ok(shapes.SHAPES.length <= 30, `${shapes.SHAPES.length} shapes is too many to pick from`);

  const ids = shapes.SHAPES.map((shape) => shape.id);
  assert.deepEqual([...new Set(ids)], ids, "every shape id is unique");
  assert.ok(ids.includes(shapes.DEFAULT_SHAPE), "the default shape exists");
  assert.ok(ids.includes("square-15"), "the classic square stays available");
});

test("every shape is a playable board: big enough, connected, and able to hold five in a row", () => {
  for (const shape of shapes.SHAPES) {
    assert.ok(shape.rows >= 15 && shape.cols >= 15, `${shape.id} is ${shape.rows}×${shape.cols}`);
    assert.ok(shape.rows <= 23 && shape.cols <= 23, `${shape.id} is too large for one screen`);
    assert.ok(shape.cells >= 100, `${shape.id} only has ${shape.cells} playable cells`);
    assert.equal(shape.mask.length, shape.rows * shape.cols, `${shape.id} mask covers the grid`);
    assert.equal(
      shape.mask.filter(Boolean).length,
      shape.cells,
      `${shape.id} counts the cells its mask opens`,
    );
    assert.equal(reachable(shape), shape.cells, `${shape.id} is one connected region`);
    assert.ok(longestLine(shape) >= 5, `${shape.id} cannot fit five in a row`);
  }
});

test("a shape is looked up by id, and an unknown id is simply absent", () => {
  const diamond = shapes.shapeById("diamond-21");
  assert.equal(diamond.rows, 21);
  assert.equal(diamond.mask[0], false, "the corner is outside the diamond");
  assert.equal(diamond.mask[10 * 21 + 10], true, "the middle is inside it");
  assert.equal(shapes.shapeById("nope"), null);
  assert.equal(shapes.shapeById(undefined), null);
});

test("the catalogue only carries the summary, never the mask", () => {
  const listed = shapes.listShapes();
  assert.equal(listed.length, shapes.SHAPES.length);
  assert.deepEqual(Object.keys(listed[0]).sort(), ["cells", "cols", "id", "name", "rows"]);
  assert.equal(JSON.parse(JSON.stringify(listed)).length, listed.length);
});

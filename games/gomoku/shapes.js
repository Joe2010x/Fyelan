/**
 * The board shapes a Gomoku room can play on.
 *
 * A shape is a rectangular grid (`rows` × `cols`) with a playable-cell mask: the engine keeps a
 * flat `board` array of `rows * cols` numbers and marks a cell that is not part of the shape as
 * `BLOCKED` (-1). That keeps every index computable as `row * cols + col` — the same arithmetic
 * the square board always used — while the outline can be anything.
 *
 * The table is pure and deterministic (D6): a shape is picked by its id and never rolled from
 * randomness, so a match can be replayed from its config. Ids are what the room stores, so they
 * must never change once shipped; `tests/game-gomoku-shapes.test.js` guards that.
 */

/** A full rectangle of `rows` × `cols` playable cells. */
function rect(rows, cols) {
  return { rows, cols, within: () => true };
}

/**
 * A mask described around the grid's centre: `test(dr, dc)` gets the distance from the middle in
 * both directions (half-integers for an even side, so symmetric shapes stay symmetric).
 */
function centred(rows, cols, test) {
  const cy = (rows - 1) / 2;
  const cx = (cols - 1) / 2;
  return { rows, cols, within: (r, c) => test(r - cy, c - cx) };
}

/** A heart, from the classic implicit curve `(x² + y² − 1)³ − x²y³ ≤ 0` with y pointing up. */
function heart(dr, dc) {
  const x = dc / 9;
  const y = -dr / 9 + 0.15;
  return (x * x + y * y - 1) ** 3 - x * x * y ** 3 <= 0;
}

/** The 27 shapes, ordered from the plainest to the strangest. */
const DEFINITIONS = [
  { id: "square-15", name: "Classic 15 × 15", ...rect(15, 15) },
  { id: "square-17", name: "Classic 17 × 17", ...rect(17, 17) },
  { id: "square-19", name: "Classic 19 × 19", ...rect(19, 19) },
  { id: "square-21", name: "Grand 21 × 21", ...rect(21, 21) },
  { id: "wide-17x21", name: "Wide 17 × 21", ...rect(17, 21) },
  { id: "tall-21x17", name: "Tall 21 × 17", ...rect(21, 17) },
  { id: "wide-19x23", name: "Wide 19 × 23", ...rect(19, 23) },
  { id: "tall-23x19", name: "Tall 23 × 19", ...rect(23, 19) },
  {
    id: "diamond-21",
    name: "Diamond 21",
    ...centred(21, 21, (dr, dc) => Math.abs(dr) + Math.abs(dc) <= 10),
  },
  {
    id: "diamond-19",
    name: "Diamond 19",
    ...centred(19, 19, (dr, dc) => Math.abs(dr) + Math.abs(dc) <= 9),
  },
  {
    id: "circle-21",
    name: "Round 21",
    ...centred(21, 21, (dr, dc) => dr * dr + dc * dc <= 100.5),
  },
  {
    id: "circle-19",
    name: "Round 19",
    ...centred(19, 19, (dr, dc) => dr * dr + dc * dc <= 81.5),
  },
  {
    id: "plus-21",
    name: "Plus 21",
    ...centred(21, 21, (dr, dc) => Math.abs(dr) <= 3 || Math.abs(dc) <= 3),
  },
  {
    id: "cross-21",
    name: "Cross 21",
    ...centred(21, 21, (dr, dc) => Math.abs(Math.abs(dr) - Math.abs(dc)) <= 1),
  },
  {
    id: "ring-21",
    name: "Ring 21",
    ...centred(21, 21, (dr, dc) => !(Math.abs(dr) <= 5 && Math.abs(dc) <= 5)),
  },
  {
    id: "frame-21",
    name: "Frame 21",
    ...centred(21, 21, (dr, dc) => !(Math.abs(dr) <= 8 && Math.abs(dc) <= 8)),
  },
  {
    id: "hourglass-21",
    name: "Hourglass 21",
    ...centred(21, 21, (dr, dc) => Math.abs(dc) <= 1 + Math.floor(Math.abs(dr) * 0.9)),
  },
  {
    id: "hexagon-21",
    name: "Hexagon 21",
    ...centred(21, 21, (dr, dc) => Math.max(Math.abs(dr), Math.abs(dc)) <= 10 && Math.abs(dr) + Math.abs(dc) <= 14),
  },
  {
    id: "octagon-21",
    name: "Octagon 21",
    ...centred(21, 21, (dr, dc) => Math.max(Math.abs(dr), Math.abs(dc)) <= 10 && Math.abs(dr) + Math.abs(dc) <= 16),
  },
  {
    id: "triangle-21",
    name: "Pyramid Peak 21",
    ...centred(21, 21, (dr, dc) => Math.abs(dc) <= (dr + 10) / 2),
  },
  {
    id: "pyramid-21",
    name: "Pyramid Base 21",
    ...centred(21, 21, (dr, dc) => Math.abs(dc) <= (10 - dr) / 2),
  },
  { id: "heart-21", name: "Heart 21", ...centred(21, 21, (dr, dc) => heart(dr, dc)) },
  {
    id: "star-21",
    name: "Star 21",
    ...centred(21, 21, (dr, dc) => Math.abs(dr) ** 0.62 + Math.abs(dc) ** 0.62 <= 10 ** 0.62),
  },
  {
    id: "bowtie-21",
    name: "Bowtie 21",
    ...centred(21, 21, (dr, dc) => Math.abs(dr) <= Math.abs(dc)),
  },
  {
    id: "h-21",
    name: "Letter H 21",
    ...centred(21, 21, (dr, dc) => {
      const side = Math.abs(dc) >= 6 && Math.abs(dc) <= 10;
      const bar = Math.abs(dr) <= 2 && Math.abs(dc) <= 10;
      return side || bar;
    }),
  },
  {
    id: "u-21",
    name: "Letter U 21",
    ...centred(21, 21, (dr, dc) => {
      const side = Math.abs(dc) >= 6 && Math.abs(dc) <= 10;
      const base = dr >= 5 && Math.abs(dc) <= 10;
      return side || base;
    }),
  },
  {
    id: "t-21",
    name: "Letter T 21",
    ...centred(21, 21, (dr, dc) => {
      const top = dr <= -6 && Math.abs(dc) <= 10;
      const stem = Math.abs(dc) <= 2;
      return top || stem;
    }),
  },
  {
    id: "l-21",
    name: "Letter L 21",
    ...centred(21, 21, (dr, dc) => {
      const side = dc >= 6 && dc <= 10;
      const base = dr >= 7;
      return side || base;
    }),
  },
];

/** The shape a fresh room starts on, and the fallback when a stored id is unknown. */
const DEFAULT_SHAPE = DEFINITIONS[0].id;

function build(definition) {
  const mask = new Array(definition.rows * definition.cols);
  let cells = 0;
  for (let r = 0; r < definition.rows; r += 1) {
    for (let c = 0; c < definition.cols; c += 1) {
      const open = Boolean(definition.within(r, c));
      mask[r * definition.cols + c] = open;
      if (open) cells += 1;
    }
  }
  return Object.freeze({
    id: definition.id,
    name: definition.name,
    rows: definition.rows,
    cols: definition.cols,
    cells,
    mask,
  });
}

const SHAPES = DEFINITIONS.map(build);
const BY_ID = new Map(SHAPES.map((shape) => [shape.id, shape]));

/** The full shape (with its mask), or `null` for an unknown id. */
function shapeById(id) {
  return BY_ID.get(id) ?? null;
}

/** What the catalogue and the settings picker need: no masks, just the outline. */
function listShapes() {
  return SHAPES.map(({ id, name, rows, cols, cells }) => ({ id, name, rows, cols, cells }));
}

module.exports = { DEFAULT_SHAPE, SHAPES, shapeById, listShapes };

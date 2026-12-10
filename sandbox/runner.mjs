/**
 * The sandbox child (D49): import one generated engine module, replay the fixed build script and
 * print one JSON line.
 *
 * It is deliberately tiny and dependency-free: the parent (`execute.js`) owns the temp directory, the
 * timeout, the memory cap and the output cap; Node's permission model denies fs outside that temp dir
 * and denies child processes/workers/addons. The replay mirrors `promptplay/build.js` exactly, so a
 * sandbox hash can be compared with the build's golden hash.
 */
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const [engineFile, requestJson] = process.argv.slice(2);
if (!engineFile) {
  console.error("sandbox runner: missing engine file");
  process.exit(2);
}

let request = {};
try {
  request = requestJson ? JSON.parse(requestJson) : {};
} catch {
  request = {};
}
const seed = Number.isInteger(request.seed) ? request.seed : 7;

/** The same fixed-seed LCG as promptplay/build.js. */
function seeded(value = 7) {
  let index = value;
  return () => {
    index = (index * 1103515245 + 12345) & 0x7fffffff;
    return index / 0x7fffffff;
  };
}

const mod = await import(pathToFileURL(engineFile).href);

const mechanic = typeof mod.place === "function"
  ? "sudoku"
  : typeof mod.softDrop === "function"
    ? "falling-blocks"
    : typeof mod.move === "function" ? "sliding-blocks" : "tap";

let state = mod.start(mod.createState());
let frames = 0;
if (mechanic === "sudoku") {
  state = mod.withDifficulty(state, "medium");
  state = mod.tap(state, 2, 0);
  state = mod.place(state, 4);
  state = mod.tap(state, 3, 0);
  state = mod.place(state, 6);
  for (let index = 0; index < 10; index += 1) {
    state = mod.step(state, 0.05);
    frames += 1;
  }
} else if (mechanic === "falling-blocks") {
  const rng = seeded(seed);
  for (let index = 0; index < 200; index += 1) {
    state = mod.step(state, 0.05, rng);
    frames += 1;
  }
} else if (mechanic === "sliding-blocks") {
  state = mod.move(state, "soldier-1", 0, 1);
  state = mod.move(state, "soldier-1", 1, 0);
  state = mod.tap(state, 2, 4);
  for (let index = 0; index < 10; index += 1) {
    state = mod.step(state, 0.05);
    frames += 1;
  }
} else {
  state = mod.tap(state);
  state = mod.tap(state);
  for (let index = 0; index < 10; index += 1) {
    state = mod.step(state, 0.05, seeded(3));
    frames += 1;
  }
}

const hash = createHash("sha256").update(JSON.stringify(state)).digest("hex");
const summary = typeof mod.summary === "function" ? mod.summary(state) : null;
console.log(JSON.stringify({ mechanic, frames, hash, summary }));

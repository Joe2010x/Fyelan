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
import { createRequire } from "node:module";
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

/**
 * The contract + validator live in `promptplay/` in the repo and in `contract/` in the image. The
 * runner loads whichever exists; a missing contract is a hard error (a validation that cannot
 * validate must not claim success).
 */
function loadContract() {
  const require = createRequire(import.meta.url);
  const candidates = ["../promptplay/", "../contract/"];
  let lastError = null;
  for (const base of candidates) {
    try {
      const contract = require(`${base}contract.js`);
      const generate = require(`${base}generate.js`);
      const mountSmoke = require(`${base}mountsmoke.js`);
      return { contract, generate, mountSmoke };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("contract unavailable");
}

function hashOf(state) {
  return createHash("sha256").update(JSON.stringify(state)).digest("hex");
}

const mod = await import(pathToFileURL(engineFile).href);

if (request.mode === "validate") {
  let check;
  try {
    const { contract, generate, mountSmoke } = loadContract();
    check = generate.validatePackage({ manifest: request.manifest || mod.manifest, engine: mod });
    let played = null;
    let hash = null;
    let summary = null;
    try {
      played = contract.replayCompiled(mod);
      hash = hashOf(played.state);
      summary = typeof mod.summary === "function" ? mod.summary(played.state) : null;
    } catch (error) {
      check = { ok: false, errors: [...(check.errors || []), `replay: ${String((error && error.message) || error)}`] };
    }
    // The mount smoke (D59): mount the engine in a tiny fake DOM, pump frames and check that the
    // rendered nodes survive (no per-frame rebuild) and that stop() ends the loop. The pure replay
    // never runs mount, so this is the check that catches a UI-shaped bad build.
    let smoke = null;
    if (check.ok && mod && typeof mod.mount === "function" && mountSmoke && typeof mountSmoke.run === "function") {
      try {
        smoke = mountSmoke.run(mod, request.manifest || mod.manifest || null);
      } catch (error) {
        smoke = { ok: false, errors: [`mount smoke: ${String((error && error.message) || error)}`], stats: null };
      }
      if (!smoke.ok) check = { ok: false, errors: [...(check.errors || []), ...smoke.errors] };
    }
    console.log(JSON.stringify({
      ok: check.ok === true,
      errors: check.errors || [],
      hash,
      summary,
      frames: played ? played.frames : 0,
      mechanic: "compiled",
      cellVerbs: played ? played.cellVerbs === true : false,
      mount: smoke ? smoke.stats : null,
    }));
  } catch (error) {
    console.log(JSON.stringify({
      ok: false,
      errors: [String((error && error.message) || error)],
      hash: null,
      summary: null,
      frames: 0,
      mechanic: "compiled",
    }));
  }
  process.exit(0);
}

if (request.script === "compiled-v1") {
  const { contract } = loadContract();
  const played = contract.replayCompiled(mod);
  const summary = typeof mod.summary === "function" ? mod.summary(played.state) : null;
  console.log(JSON.stringify({ mechanic: "compiled", frames: played.frames, hash: hashOf(played.state), summary }));
  process.exit(0);
}

/** The same fixed-seed LCG as promptplay/build.js. */
function seeded(value = 7) {
  let index = value;
  return () => {
    index = (index * 1103515245 + 12345) & 0x7fffffff;
    return index / 0x7fffffff;
  };
}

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

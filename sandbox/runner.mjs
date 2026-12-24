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
import { readFileSync } from "node:fs";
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
      const errcodes = require(`${base}errcodes.js`);
      const uikit = require(`${base}uikit.js`);
      const uichecks = require(`${base}uichecks.js`);
      return { contract, generate, mountSmoke, errcodes, uikit, uichecks };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("contract unavailable");
}

function hashOf(state) {
  return createHash("sha256").update(JSON.stringify(state)).digest("hex");
}

let mod = null;
try {
  mod = await import(pathToFileURL(engineFile).href);
} catch (error) {
  const message = `engine failed to load: ${String((error && error.message) || error)}`;
  if (request.mode === "validate") {
    // A syntax/import error is a structured failure like any other, not a crashed child.
    console.log(JSON.stringify({
      ok: false,
      errors: [message],
      codes: ["engine_import_failed"],
      failures: [{ code: "engine_import_failed", message }],
      hash: null,
      summary: null,
      frames: 0,
      mechanic: "compiled",
    }));
    process.exit(0);
  }
  console.error(message);
  process.exit(1);
}

if (request.mode === "validate") {
  // The runner may read the engine file (the temp dir is the one allowed path); the source lines
  // are needed to turn a stack line number into the generated code snippet.
  let sourceText = typeof request.source === "string" ? request.source : "";
  if (sourceText === "") {
    try {
      sourceText = readFileSync(engineFile, "utf8");
    } catch {
      sourceText = "";
    }
  }
  const sourceLines = sourceText.split("\n");
  const E = {
    CONTRACT_MISSING_FUNCTION: "contract_missing_function",
    CONTRACT_INVALID: "contract_invalid",
    ENGINE_NOT_DETERMINISTIC: "engine_not_deterministic",
    REPLAY_FAILED: "replay_failed",
    SUMMARY_FAILED: "summary_failed",
    MOUNT_SMOKE_FAILED: "mount_smoke_failed",
    SANDBOX_INTERNAL: "sandbox_internal_error",
  };
  const failures = [];
  const errors = [];
  const addFailure = (code, message, extra = {}) => {
    failures.push({ code, message, ...extra });
  };
  /** The first engine.mjs stack frame, mapped to the generated source line and snippet. */
  const locOf = (stack) => {
    if (typeof stack !== "string") return null;
    const match = stack.match(/engine\.mjs:(\d+):\d+/);
    if (!match) return null;
    const line = Number(match[1]);
    const snippet = sourceLines[line - 1];
    return { line, snippet: typeof snippet === "string" ? snippet.trim().slice(0, 160) : null };
  };
  const withLine = (message, stack) => {
    const at = locOf(stack);
    return at ? `${message} (engine line ${at.line}: ${JSON.stringify(at.snippet || "")})` : message;
  };
  try {
    const { contract, generate, mountSmoke, errcodes, uikit, uichecks } = loadContract();
    const C = errcodes && errcodes.CODES ? errcodes.CODES : null;
    const code = (key, fallback) => (C && C[key]) || fallback;
    let check = { ok: true, errors: [] };
    try {
      check = generate.validatePackage({ manifest: request.manifest || mod.manifest, engine: mod });
    } catch (error) {
      // validatePackage runs the engine's pure verbs (createState/start/step). A generated engine
      // that uses a mount-only name (`ui`, `doc`, `win`) in one of them throws here — that is a
      // contract failure with a generated line, not a sandbox malfunction (`sandbox_internal_error`).
      const raw = String((error && error.message) || error);
      const message = withLine(`validatePackage threw: ${raw}`, error && error.stack);
      errors.push(message);
      addFailure(code("CONTRACT_INVALID", E.CONTRACT_INVALID), message, {
        ...(locOf(error && error.stack) || { line: null, snippet: null }),
      });
      check = { ok: false, errors: [] };
    }
    for (const message of check.errors || []) {
      const kind = /not a function/.test(message)
        ? code("CONTRACT_MISSING_FUNCTION", E.CONTRACT_MISSING_FUNCTION)
        : /deterministic/i.test(message) ? code("ENGINE_NOT_DETERMINISTIC", E.ENGINE_NOT_DETERMINISTIC) : code("CONTRACT_INVALID", E.CONTRACT_INVALID);
      errors.push(message);
      addFailure(kind, message);
    }

    let played = null;
    let hash = null;
    let summary = null;
    try {
      played = contract.replayCompiled(mod);
      hash = hashOf(played.state);
      // Two replays must agree: a pure verb (withDifficulty/place/erase/…) that calls Math.random
      // or reads global state fails here instead of silently producing a different game each run.
      const again = contract.replayCompiled(mod);
      if (hashOf(again.state) !== hash) {
        const message = "engine: replay is not deterministic — a pure verb (withDifficulty/place/erase) used Math.random or mutable global state";
        errors.push(message);
        addFailure(code("ENGINE_NOT_DETERMINISTIC", E.ENGINE_NOT_DETERMINISTIC), message);
      }
    } catch (error) {
      const raw = String((error && error.message) || error);
      const message = withLine(raw, error && error.stack);
      const verbMatch = raw.match(/^([A-Za-z_$][\w$]*)\(/);
      errors.push(`replay: ${message}`);
      addFailure(code("REPLAY_FAILED", E.REPLAY_FAILED), message, {
        verb: verbMatch ? verbMatch[1] : null,
        ...(locOf(error && error.stack) || { line: null, snippet: null }),
      });
    }
    if (played) {
      try {
        summary = typeof mod.summary === "function" ? mod.summary(played.state) : null;
      } catch (error) {
        const raw = String((error && error.message) || error);
        const message = withLine(raw, error && error.stack);
        errors.push(`summary: ${message}`);
        addFailure(code("SUMMARY_FAILED", E.SUMMARY_FAILED), message, {
          ...(locOf(error && error.stack) || { line: null, snippet: null }),
        });
      }
    }
    // The mount smoke (D59): mount the engine in a tiny fake DOM, pump frames and check that the
    // rendered nodes survive (no per-frame rebuild) and that stop() ends the loop. The pure replay
    // never runs mount, so this is the check that catches a UI-shaped bad build.
    let smoke = null;
    if (failures.length === 0 && mod && typeof mod.mount === "function" && mountSmoke && typeof mountSmoke.run === "function") {
      try {
        smoke = mountSmoke.run(mod, request.manifest || mod.manifest || null, {
          ui: uikit,
          config: mod.config || null,
          checks: uichecks && typeof uichecks.run === "function"
            ? (ctx) => uichecks.run({ ...ctx, engine: mod })
            : null,
          // The click script (D63) runs after the convention checks passed: an editable cell opens
          // the pad, a digit click writes the digit, a given cell never opens the pad.
          interact: uichecks && typeof uichecks.interact === "function"
            ? (ctx) => uichecks.interact({ ...ctx, engine: mod })
            : null,
        });
      } catch (error) {
        smoke = {
          ok: false,
          errors: [`mount smoke: ${String((error && error.message) || error)}`],
          details: [{ message: String((error && error.message) || error), stack: error && error.stack ? String(error.stack) : null }],
          stats: null,
        };
      }
      if (!smoke.ok) {
        const smokeErrors = Array.isArray(smoke.errors) ? smoke.errors : [];
        const smokeDetails = Array.isArray(smoke.details) ? smoke.details : [];
        smokeErrors.forEach((message, index) => {
          const detail = smokeDetails[index] || {};
          const stack = detail.stack;
          const full = withLine(String(message), stack);
          errors.push(full);
          const failureCode = detail.code || code("MOUNT_SMOKE_FAILED", E.MOUNT_SMOKE_FAILED);
          addFailure(failureCode, full, {
            ...(locOf(stack) || { line: null, snippet: null }),
          });
        });
      }
    }
    const codes = [...new Set(failures.map((failure) => failure.code))];
    console.log(JSON.stringify({
      ok: errors.length === 0,
      errors,
      codes,
      failures,
      hash,
      summary,
      frames: played ? played.frames : 0,
      mechanic: "compiled",
      cellVerbs: played ? played.cellVerbs === true : false,
      mount: smoke ? smoke.stats : null,
    }));
  } catch (error) {
    const message = String((error && error.message) || error);
    console.log(JSON.stringify({
      ok: false,
      errors: [message],
      codes: [E.SANDBOX_INTERNAL],
      failures: [{ code: E.SANDBOX_INTERNAL, message }],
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

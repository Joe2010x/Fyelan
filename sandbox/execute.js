/**
 * The sandbox executor (D49): run a generated engine in a child process, under Node's permission
 * model, with bounded memory, a hard wall-clock timeout and a capped output.
 *
 * This is P2a, not the full tier-3 container: the *process* is restricted (no fs outside its temp
 * directory, no child processes/workers/addons) and it lives inside the hardened `sandbox` container
 * (read-only root, no external network). It is deliberately not `eval` in the Worker — Workers cannot
 * run generated code at all. A per-run container remains P2b.
 *
 * The child protocol: the engine module is written to a private temp dir; `runner.mjs` imports it,
 * replays the same fixed script as `promptplay/build.js` (so the hash is comparable) and prints one
 * JSON line. Anything else — a throw, an fs attempt, a loop — becomes an error, never a hung request.
 */
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MAX_SOURCE_BYTES = 256 * 1024;
const MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_STDERR_BYTES = 8 * 1024;
const DEFAULT_TIMEOUT_MS = 2500;

/** Kill a child without ever throwing (it may already be gone). */
function kill(child) {
  try {
    child.kill("SIGKILL");
  } catch {
    // already gone
  }
}

/**
 * Run one engine source. Resolves (never rejects) with
 * `{ ok, result?, error?, detail?, durationMs }`; the caller maps that to a response.
 */
function runEngine({ source, seed = 7, timeoutMs = DEFAULT_TIMEOUT_MS, mode = "run", manifest = null, script = null } = {}) {
  return new Promise((resolve) => {
    if (typeof source !== "string" || source.trim() === "") {
      resolve({ ok: false, error: "no_source", durationMs: 0 });
      return;
    }
    if (Buffer.byteLength(source, "utf8") > MAX_SOURCE_BYTES) {
      resolve({ ok: false, error: "source_too_large", durationMs: 0 });
      return;
    }

    let dir;
    let real;
    try {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "fyelan-sandbox-"));
      // macOS resolves /tmp to /private/tmp; Node's permission model checks the real path.
      real = fs.realpathSync(dir);
    } catch (error) {
      resolve({ ok: false, error: "sandbox_setup_failed", detail: String(error && error.message), durationMs: 0 });
      return;
    }

    const engineFile = path.join(real, "engine.mjs");
    const runnerFile = path.join(__dirname, "runner.mjs");
    // The validator/contract are read-only code shipped with the image (or the repo during tests).
    const contractDirs = [
      path.resolve(__dirname, "..", "promptplay"),
      path.resolve(__dirname, "..", "contract"),
    ].filter((dir) => {
      try {
        return fs.existsSync(dir);
      } catch {
        return false;
      }
    });
    const started = Date.now();
    let settled = false;
    let killed = false;
    let timer = null;
    let out = "";
    let err = "";

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // a temp dir we cannot remove is not worth failing the run
      }
      resolve({ ...result, durationMs: Date.now() - started });
    };

    let child;
    try {
      fs.writeFileSync(engineFile, source, { mode: 0o600 });
      child = spawn(
        process.execPath,
        [
          "--permission",
          `--allow-fs-read=${real}`,
          `--allow-fs-read=${fs.realpathSync(runnerFile)}`,
          ...contractDirs.map((dir) => `--allow-fs-read=${dir}`),
          "--max-old-space-size=64",
          runnerFile,
          engineFile,
          JSON.stringify({ seed: Number.isInteger(seed) ? seed : 7, mode, manifest, script }),
        ],
        {
          cwd: real,
          // A minimal environment: the child needs nothing but its own process.
          env: { PATH: process.env.PATH || "", HOME: real },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
    } catch (error) {
      finish({ ok: false, error: "sandbox_spawn_failed", detail: String(error && error.message) });
      return;
    }

    const timerId = setTimeout(() => {
      killed = true;
      kill(child);
    }, timeoutMs);
    timer = timerId;

    child.stdout.on("data", (chunk) => {
      out += chunk.toString();
      if (Buffer.byteLength(out, "utf8") > MAX_OUTPUT_BYTES) {
        killed = true;
        kill(child);
      }
    });
    child.stderr.on("data", (chunk) => {
      err += chunk.toString();
      if (err.length > MAX_STDERR_BYTES) err = err.slice(0, MAX_STDERR_BYTES);
    });
    child.on("error", (error) => {
      finish({ ok: false, error: "sandbox_spawn_failed", detail: String(error && error.message) });
    });
    child.on("close", (code, signal) => {
      if (killed) {
        finish({ ok: false, error: "timeout_or_overflow" });
        return;
      }
      if (code !== 0) {
        finish({ ok: false, error: "engine_failed", detail: err.slice(0, 2000) });
        return;
      }
      try {
        const result = JSON.parse(out.trim());
        finish({ ok: true, result });
      } catch {
        finish({ ok: false, error: "bad_result", detail: out.slice(0, 2000) });
      }
    });
  });
}

module.exports = {
  runEngine,
  MAX_SOURCE_BYTES,
  MAX_OUTPUT_BYTES,
  DEFAULT_TIMEOUT_MS,
};

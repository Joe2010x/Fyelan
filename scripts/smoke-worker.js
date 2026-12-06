#!/usr/bin/env node
/**
 * Boots `wrangler dev` and checks the two Worker-level behaviours that unit tests cannot reach:
 * `run_worker_first` routing for room links (P2) and `/api/play/config`.
 *
 *   npm run smoke:worker
 *
 * It needs `workerd`, which ships with wrangler as an optional dependency. No Cloudflare login
 * and no network: everything runs locally against the bundled emulation.
 */
const { spawn } = require("node:child_process");
const { join } = require("node:path");

const ROOT = join(__dirname, "..");
const PORT = process.env.SMOKE_PORT || "8799";
const BASE = `http://127.0.0.1:${PORT}`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function reachable() {
  try {
    await fetch(`${BASE}/`, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const child = spawn("npx", ["--no-install", "wrangler", "dev", "--port", PORT], {
    cwd: ROOT,
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let log = "";
  child.stdout.on("data", (chunk) => {
    log += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    log += chunk.toString();
  });

  const stop = () => {
    child.kill("SIGTERM");
  };

  try {
    let up = false;
    for (let attempt = 0; attempt < 120 && !up; attempt += 1) {
      await sleep(500);
      up = await reachable();
    }
    if (!up) throw new Error(`wrangler dev never came up:\n${log.slice(-2000)}`);

    const room = await fetch(`${BASE}/r/AB12C`);
    const html = await room.text();
    const isRoomPage = html.includes("room-message");
    console.log(`GET /r/AB12C          ${room.status} ${isRoomPage ? "room page" : "WRONG PAGE"}`);

    const slash = await fetch(`${BASE}/r/AB12C/`);
    console.log(`GET /r/AB12C/         ${slash.status}`);

    const config = await fetch(`${BASE}/api/play/config`);
    console.log(`GET /api/play/config  ${config.status} ${await config.text()}`);

    const privacy = await fetch(`${BASE}/privacy`);
    console.log(`GET /privacy          ${privacy.status}`);

    if (room.status !== 200 || !isRoomPage || config.status !== 200 || privacy.status !== 200) {
      throw new Error("the worker routing is not behaving as documented");
    }
    console.log("ok");
  } finally {
    stop();
    await sleep(300);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});

/**
 * Self-proof that the runtime is boxed in — run **inside** the image, never on a laptop.
 *
 *   docker run --rm --read-only --user 65532:65532 <image> node game/containment.js
 *
 * Borrowed from VultreAgentRuntime's `containment_check.py`: instead of believing the sandbox is
 * right, the image asserts it and exits non-zero when it is not. `inspect()` is pure so the rules
 * are unit-tested (`tests/containment.test.js`) and the same code runs in CI.
 *
 * Note on the read-only probe: `access("/", W_OK)` is useless here, because an unprivileged uid
 * cannot write `/` even on a writable filesystem — the check would always "pass". The mount flags
 * are read from `/proc/mounts` instead, and an unreadable `/proc/mounts` counts as *unverified*,
 * which fails closed.
 */
const { readFileSync } = require("node:fs");
const { existsSync } = require("node:fs");

/** Any variable whose name looks like a credential must not be reachable from the runtime. */
const SECRET_PATTERN = /(SECRET|TOKEN|PASSWORD|CREDENTIAL|API_?KEY)/i;

function inspect({ uid, rootReadOnly, dockerSocket, port, env = {} }) {
  const problems = [];

  if (uid === 0) problems.push("running as root");
  if (rootReadOnly === null || rootReadOnly === undefined) {
    problems.push("could not verify the root filesystem");
  } else if (rootReadOnly === false) {
    problems.push("the root filesystem is writable");
  }
  if (dockerSocket) problems.push("a docker socket is visible");
  if (!port) problems.push("PORT is not set, the runtime would not be reachable");

  for (const name of Object.keys(env)) {
    if (SECRET_PATTERN.test(name)) problems.push(`credential-looking variable ${name} is visible`);
  }

  return { ok: problems.length === 0, problems };
}

/** `true` when `/` is mounted `ro`, `null` when that cannot be determined. */
function rootIsReadOnly() {
  let mounts;
  try {
    mounts = readFileSync("/proc/mounts", "utf8");
  } catch {
    return null;
  }

  for (const line of mounts.split("\n")) {
    const fields = line.split(" ");
    if (fields.length < 4) continue;
    if (fields[1] !== "/") continue;
    return fields[3].split(",").includes("ro");
  }
  return null;
}

function probe() {
  return {
    uid: typeof process.getuid === "function" ? process.getuid() : 0,
    rootReadOnly: rootIsReadOnly(),
    dockerSocket: existsSync("/var/run/docker.sock"),
    port: Number(process.env.PORT || 0),
    env: { ...process.env },
  };
}

function main() {
  const result = inspect(probe());
  if (!result.ok) {
    for (const problem of result.problems) console.error(`containment: ${problem}`);
    process.exit(1);
  }
  console.log("containment: non-root, read-only root, no docker socket, no credentials");
  console.log("containment: the runtime is contained");
}

if (require.main === module) main();

module.exports = { SECRET_PATTERN, inspect, probe, rootIsReadOnly };


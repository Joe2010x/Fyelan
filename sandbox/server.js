/**
 * The sandbox service (D49): the only process allowed to run a generated engine.
 *
 * `POST /run` (Bearer `SANDBOX_TOKEN`) takes `{ source, seed? }`, runs it in a restricted child
 * process (`execute.js`), and returns the replay hash. It never evals in the Worker and never touches
 * a database; the source comes from the Worker, which fetched it from a published artifact.
 *
 * Hardening lives in the container (`docker/compose.yaml`): read-only root, tmpfs `/tmp`, no external
 * network, cap-drop, non-root, memory/pids limits. The process sandbox is defense in depth; a
 * per-run container is P2b.
 */
const crypto = require("node:crypto");
const { createServer } = require("node:http");
const { runEngine } = require("./execute.js");

const configuredPort = process.env.PORT;
const PORT = configuredPort === undefined || configuredPort === "" ? 8082 : Number(configuredPort);
const HOST = process.env.HOST || "0.0.0.0";
const TOKEN = process.env.SANDBOX_TOKEN || "";
const MAX_BODY_BYTES = 512 * 1024;

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(text);
}

/** Constant-time token check; an unset token disables runs entirely (the container must set one). */
function tokenOk(req) {
  const header = req.headers.authorization || "";
  const expected = `Bearer ${TOKEN}`;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    const cleanup = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > limit) {
        cleanup();
        req.pause();
        reject(Object.assign(new Error("too_large"), { code: "too_large" }));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      cleanup();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://localhost");
  // Caddy strips /sandbox via `handle_path`; accepting the prefixed path too keeps the service
  // correct behind a proxy that does not strip (and makes a direct curl unambiguous).
  const pathname = url.pathname.replace(/^\/sandbox(?=\/|$)/, "") || "/";

  if (req.method === "GET" && pathname === "/healthz") {
    json(res, 200, { ok: true, sandbox: true });
    return;
  }

  if (req.method === "POST" && (pathname === "/run" || pathname === "/validate")) {
    if (!TOKEN) {
      json(res, 503, { error: "sandbox_disabled" });
      return;
    }
    if (!tokenOk(req)) {
      json(res, 401, { error: "unauthorized" });
      return;
    }
    let raw;
    try {
      raw = await readBody(req, MAX_BODY_BYTES);
    } catch (error) {
      json(res, error.code === "too_large" ? 413 : 400, { error: error.code === "too_large" ? "too_large" : "bad_body" });
      return;
    }
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      json(res, 400, { error: "bad_json" });
      return;
    }
    const source = body && body.source;
    const seed = Number.isInteger(body && body.seed) ? body.seed : 7;
    const validate = pathname === "/validate";
    const result = await runEngine({
      source,
      seed,
      mode: validate ? "validate" : "run",
      manifest: validate && body && body.manifest ? body.manifest : null,
      script: validate ? "compiled-v1" : body && body.script === "compiled-v1" ? "compiled-v1" : null,
    });
    if (!result.ok) {
      const status = result.error === "no_source" || result.error === "source_too_large"
        ? 400
        : result.error === "timeout_or_overflow"
          ? 504
          : result.error === "engine_failed" || result.error === "bad_result"
            ? 422
            : 500;
      json(res, status, {
        ok: false,
        error: result.error,
        detail: result.detail,
        durationMs: result.durationMs,
      });
      return;
    }
    json(res, 200, { ok: true, result: result.result, durationMs: result.durationMs });
    return;
  }

  json(res, 404, { error: "not_found" });
});

server.listen(PORT, HOST, () => {
  // One line, no request logging: a source or token must never reach the logs.
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : PORT;
  console.log(`sandbox listening on ${HOST}:${port}`);
});

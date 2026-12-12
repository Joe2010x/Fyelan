/**
 * Room creation guards (M1-4): a hard ceiling on the number of live rooms and a per-address sliding
 * creation window.
 *
 * Why this file exists: `POST /rooms` used to be unlimited and unauthenticated, so one loop of
 * `curl` could fill the VM's memory. These two guards are the cheapest fix that needs no new
 * dependency and no Durable Object / KV (D1): one Map in the runtime's memory.
 *
 * Everything is pure and clock-injected (`check(key, now)` never reads the clock), so tests jump
 * time instead of sleeping — the same rule the room machine follows (D6).
 */

const DEFAULT_MAX_ROOMS = 200;
const DEFAULT_CREATE_LIMIT = 5;
const DEFAULT_CREATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_LIMITER_KEYS = 10_000;

/** `Number("")`, `"abc"` and negatives are not limits; the fallback wins. */
function readNonNegativeInt(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return fallback;
  return Math.trunc(number);
}

/**
 * A sliding-window limiter: `limit` events per `key` inside the last `windowMs`. A missing key still
 * gets one bucket (`"unknown"`), so a test client that has no socket address is still limited.
 *
 * The window is inclusive of the boundary: an event exactly `windowMs` old no longer counts, which
 * is what "after ten minutes" is expected to mean.
 */
function createWindowLimiter({
  limit = DEFAULT_CREATE_LIMIT,
  windowMs = DEFAULT_CREATE_WINDOW_MS,
  maxKeys = MAX_LIMITER_KEYS,
} = {}) {
  const safeLimit = Math.max(1, readNonNegativeInt(limit, DEFAULT_CREATE_LIMIT));
  const safeWindow = Math.max(1, readNonNegativeInt(windowMs, DEFAULT_CREATE_WINDOW_MS));
  const safeMaxKeys = Math.max(1, readNonNegativeInt(maxKeys, MAX_LIMITER_KEYS));
  const buckets = new Map();

  function prune(key, now) {
    const cutoff = now - safeWindow;
    const stamps = buckets.get(key);
    if (!stamps) return [];
    while (stamps.length > 0 && stamps[0] <= cutoff) stamps.shift();
    if (stamps.length === 0) buckets.delete(key);
    return stamps;
  }

  function check(key, now) {
    const bucket = String(key || "unknown");
    const stamps = prune(bucket, now);
    if (stamps.length >= safeLimit) {
      // The oldest stamp is the first one that will expire; until then the caller must wait.
      const retryAfterMs = Math.max(1, stamps[0] + safeWindow - now);
      return { ok: false, retryAfterMs };
    }
    stamps.push(now);
    buckets.set(bucket, stamps);
    if (buckets.size > safeMaxKeys) {
      // Bounded memory: drop the least recently touched bucket. A new address is cheap to re-learn;
      // an unbounded Map would be the same DoS in a slower form.
      const oldest = buckets.keys().next().value;
      if (oldest !== undefined) buckets.delete(oldest);
    }
    return { ok: true, remaining: safeLimit - stamps.length };
  }

  return { check, size: () => buckets.size, reset: () => buckets.clear() };
}

/**
 * The address a creation is attributed to. `X-Forwarded-For` is only read when the runtime is behind
 * a trusted proxy (`TRUST_PROXY=1`): otherwise every request would look like the proxy's own address,
 * and a spoofed header would be free to invent a new identity per request.
 */
function clientAddress(req, { trustProxy = false } = {}) {
  if (trustProxy) {
    const raw = req && req.headers ? req.headers["x-forwarded-for"] : null;
    const first = (Array.isArray(raw) ? raw[0] : String(raw || ""))
      .split(",")[0]
      .trim();
    if (first) return first;
  }
  return (req && req.socket && req.socket.remoteAddress)
    || (req && req.connection && req.connection.remoteAddress)
    || "unknown";
}

module.exports = {
  DEFAULT_MAX_ROOMS,
  DEFAULT_CREATE_LIMIT,
  DEFAULT_CREATE_WINDOW_MS,
  MAX_LIMITER_KEYS,
  readNonNegativeInt,
  createWindowLimiter,
  clientAddress,
};

/**
 * Session verification (M1-5): the runtime asks the site who a socket belongs to.
 *
 * The runtime never reads a session itself and never holds the auth secret (D2): it forwards the
 * caller's `Cookie` or `Authorization` header to `SESSION_VERIFY_URL` and expects
 * `{ user: { id, name } }` or a 401. Only those two headers are forwarded — never the whole request —
 * so a game container cannot leak anything else the browser sent.
 *
 * A guest is not an error: no header means no call, and any failure (401, timeout, bad body) is
 * `null`, which keeps the guest path exactly as it was.
 */
const DEFAULT_TIMEOUT_MS = 2000;

function createSessionVerifier({
  verifyUrl = process.env.SESSION_VERIFY_URL,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const url = typeof verifyUrl === "string" && verifyUrl.trim() !== "" ? verifyUrl.trim() : null;
  const limit = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_TIMEOUT_MS;

  async function verify({ cookie, authorization } = {}) {
    if (!url) return null;
    const headers = { accept: "application/json" };
    if (typeof cookie === "string" && cookie !== "") headers.cookie = cookie;
    if (typeof authorization === "string" && authorization !== "") headers.authorization = authorization;
    if (!headers.cookie && !headers.authorization) return null;

    try {
      const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(limit)
        : undefined;
      const response = await fetchImpl(url, { headers, signal });
      if (!response || !response.ok) return null;
      const body = await response.json().catch(() => null);
      const user = body && body.user;
      if (!user || typeof user.id !== "string" || user.id === "") return null;
      return {
        id: user.id,
        name: typeof user.name === "string" && user.name !== "" ? user.name : null,
      };
    } catch {
      return null;
    }
  }

  return { configured: Boolean(url), verify };
}

module.exports = { DEFAULT_TIMEOUT_MS, createSessionVerifier };

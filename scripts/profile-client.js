/**
 * The browser side of the profile record API.
 *
 * A finished game calls `FyelanProfile.record({ gameId, result, score, detail })`. Reporting is
 * fire-and-forget: a game must never block on, or fail because of, the profile API (D14, D21).
 * The account page reads `summaryUrl()` directly through its own request helper.
 *
 * Pure and UMD-wrapped: usable from `node --test` and as a plain `<script>` on the site.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanProfile = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const GAME_IDS = ["mastermind", "gomoku", "dino"];
  // `run` = a finished solo score run (dino). It counts as "played" but never as a win or a loss,
  // so it cannot distort a win rate that only makes sense between two players.
  const RESULTS = ["win", "loss", "draw", "run"];
  const MAX_DETAIL = 120;
  const MAX_CLIENT_ID = 64;

  function trimSlash(origin) {
    return String(origin || "").replace(/\/+$/, "");
  }

  function resultsUrl(origin) {
    return `${trimSlash(origin)}/api/profile/results`;
  }

  function summaryUrl(origin) {
    return `${trimSlash(origin)}/api/profile/summary`;
  }

  function randomId(random) {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    const rnd = typeof random === "function" ? random : Math.random;
    return `r-${Date.now().toString(36)}-${rnd().toString(36).slice(2, 10)}`;
  }

  /** The server enforces the same rules; this is the cheap client-side guard. */
  function isValidResult(input) {
    if (!input || typeof input !== "object") return false;
    if (!GAME_IDS.includes(input.gameId)) return false;
    if (!RESULTS.includes(input.result)) return false;
    if (input.score !== undefined && input.score !== null) {
      const value = Number(input.score);
      if (!Number.isFinite(value) || value < 0) return false;
    }
    return true;
  }

  function buildPayload(input, clientId) {
    const score = input.score === undefined || input.score === null ? null : Math.floor(Number(input.score));
    const detail = input.detail === undefined || input.detail === null ? null : String(input.detail).slice(0, MAX_DETAIL);
    const id = clientId ? String(clientId).slice(0, MAX_CLIENT_ID) : randomId();
    return { gameId: input.gameId, result: input.result, score, detail, clientId: id };
  }

  function submit(input, options = {}) {
    if (!isValidResult(input)) return Promise.resolve(false);
    const fetchImpl = options.fetchImpl || (typeof fetch === "function" ? fetch : null);
    if (!fetchImpl) return Promise.resolve(false);
    const origin = options.origin || (typeof location !== "undefined" ? location.origin : "");
    const payload = buildPayload(input, options.clientId);
    try {
      return Promise.resolve(
        fetchImpl(resultsUrl(origin), {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
      )
        .then((response) => Boolean(response && response.ok))
        .catch(() => false);
    } catch {
      return Promise.resolve(false);
    }
  }

  function record(input, options) {
    return submit(input, options);
  }

  return { GAME_IDS, RESULTS, resultsUrl, summaryUrl, randomId, isValidResult, buildPayload, submit, record };
});

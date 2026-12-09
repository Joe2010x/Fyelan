/**
 * The design review: the checks a designer makes that no single-field validator can.
 *
 * The sixteen validators (promptplay/fields.js) answer "is this field complete and valid". They cannot
 * answer "does this design hold together" — the classic case being a win condition that is arithmetically
 * impossible, or one that is so slack the game plays itself. This module does exactly that, on the
 * numbers behind the win condition (`rules.goal`, D41), and nothing more:
 *
 *   - it never guesses from prose. If the numbers were not stated, it says nothing;
 *   - it never blocks the design. A finding is advice, shown to the user and offered to the voice, and
 *     the confirm gate stays what it was (green + confirmed, D37). A game with an impossible goal is
 *     still generatable — it is just not a game anyone can win, and the user should know;
 *   - every finding is a stable `id` plus its numbers, so the UI can localise it and a test can assert it.
 *
 * UMD; depends on nothing (it reads plain paths), so `node --test` can exercise it directly.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayReview = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const WARN = "warn";
  const BLOCK = "block";

  /** The kinds of win that need a number to be meaningful. */
  const NUMERIC = new Set(["collect", "clear", "score"]);

  function number(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  /**
   * How much of the goal the design actually offers: `levels × perLevel`, or `perLevel` when the
   * design is a single level. Zero means "not stated" — the review then has nothing to compare.
   */
  function available(goal) {
    const perLevel = number(goal && goal.perLevel);
    if (perLevel <= 0) return 0;
    const levels = number(goal && goal.levels);
    return levels > 1 ? perLevel * levels : perLevel;
  }

  /**
   * The findings for a spec: `{ findings, hasBlockers }`. Each finding is
   * `{ id, severity, fields, ...numbers }` — `id` is the i18n key suffix, never a sentence.
   */
  function assess(spec) {
    const findings = [];
    const rules = (spec && spec.rules) || {};
    const goal = (rules.goal && typeof rules.goal === "object") ? rules.goal : {};
    const kind = typeof goal.kind === "string" ? goal.kind : "";
    const target = number(goal.target);
    const total = available(goal);
    const scoring = (rules.scoring && rules.scoring.model) || "";
    const limits = (spec && spec.limits) || {};
    const board = (spec && spec.game && spec.game.board) || {};

    // The win states a kind but no number: "collect" with no target is not a win condition.
    if (NUMERIC.has(kind) && target <= 0) {
      findings.push({ id: "goalNoNumber", severity: WARN, fields: ["winlose"], available: total });
    }

    // A target larger than everything the design offers can never be reached.
    if (target > 0 && total > 0 && target > total) {
      findings.push({
        id: "goalUnreachable",
        severity: BLOCK,
        fields: ["winlose"],
        target,
        available: total,
      });
    }

    // A target below what is offered means the player can miss some and still win — which may be
    // exactly the intent, and may be an accident. This is the case the user asked for.
    if (target > 0 && total > target) {
      findings.push({
        id: "goalSlack",
        severity: WARN,
        fields: ["winlose"],
        target,
        available: total,
        spare: total - target,
      });
    }

    // Winning by score in a game that does not score.
    if (kind === "score" && scoring === "none") {
      findings.push({ id: "scoreWithoutScoring", severity: WARN, fields: ["winlose", "scoring"] });
    }

    // Winning by surviving in a game with no clock to survive against.
    if (kind === "survive" && number(limits.matchSeconds) <= 0) {
      findings.push({ id: "surviveWithoutClock", severity: WARN, fields: ["winlose", "pacing"] });
    }

    // Collecting in a game the user explicitly designed with no board. (An *undecided* board is the
    // `board` validator's business, not a contradiction — it is incomplete, not impossible.)
    if (kind === "collect" && board.layout === "none") {
      findings.push({ id: "collectWithoutBoard", severity: WARN, fields: ["winlose", "board"] });
    }

    // Clearing a board the design says does not exist.
    if (kind === "clear" && board.layout === "none") {
      findings.push({ id: "clearWithoutBoard", severity: WARN, fields: ["winlose", "board"] });
    }

    // Winning by surviving when nothing can end the run: with no lose condition, "survive" is
    // unwinnable by definition, which is a design bug rather than a difficulty setting.
    if (kind === "survive" && (typeof rules.lose !== "string" || rules.lose.trim() === "")) {
      findings.push({ id: "surviveWithoutLose", severity: WARN, fields: ["winlose"] });
    }

    return {
      findings,
      hasBlockers: findings.some((finding) => finding.severity === BLOCK),
    };
  }

  return { WARN, BLOCK, available, assess };
});

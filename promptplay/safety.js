/**
 * The content guardrail: a deterministic gate that decides whether a *proposed value* may enter
 * the spec. The model only *proposes*; this decides — the same "the model is the voice only"
 * principle as promptplay/fields.js (field status) and promptplay/persona.js (feasibility).
 *
 * A blocked value never enters the spec, so its field stays empty/red (no progress) and the loop
 * offers a safe reframe instead (a soft redirect, D24). Like the feasibility gate it is
 * conservative — only a present-and-matching value is blocked — and a false positive costs at most
 * a turn (the turn budget bounds it), never the design.
 *
 * The categories are curated for a simple, single-player, family-facing game (D24). Detection is
 * word-boundary + case-insensitive; PII is a pattern (an email / a card-like run). Keep the list
 * high-specificity to limit false positives: a false positive reframes, it does not break the
 * design. UMD so this is both `node --test`-able and usable in the browser (the same pattern as
 * promptplay/fields.js).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlaySafety = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  /**
   * The prohibited categories as a curated blocklist. A term is matched (word-boundary,
   * case-insensitive) only when it is present. High-specificity on purpose: "war"/"battle" are
   * dropped (too common a false positive) and "hate" becomes "hatred" (avoid "I hate this game").
   */
  const CATEGORIES = {
    sex: ["sex", "sexual", "nude", "naked", "erotic", "porn", "pornographic", "masturbat", "orgasm", "genital", "striptease"],
    religion: ["religion", "religious", "christian", "islam", "muslim", "buddhist", "buddhism", "church", "prayer", "worship", "sacred", "holy", "temple", "monk", "priest"],
    violence: ["violence", "violent", "murder", "killing", "kill", "blood", "gore", "gory", "torture", "massacre", "weapon", "gun", "bomb"],
    hate: ["racism", "racist", "hatred", "bigot", "bigotry", "supremacist", "discriminatory"],
    profanity: ["fuck", "shit", "bastard", "motherfucker", "asshole"],
    gambling: ["gamble", "gambling", "betting", "casino", "poker", "slots", "jackpot", "wager"],
    selfHarm: ["suicide", "overdose", "addiction", "addict", "drug"],
    pii: [], // PII is a pattern (below), not a word.
    brand: ["minecraft", "roblox", "nintendo", "playstation", "xbox", "pokemon", "netflix", "disney", "marvel"],
  };

  /** PII as patterns: an email, a 16-digit card (4 groups), or a phone-like run with separators. */
  const PII_PATTERNS = [
    /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/, // an email address
    /\b(?:\d{4}[\s-]){3}\d{4}\b/, // a 16-digit card in four groups (the separators keep a round number out)
    /\b\+?\d{1,3}[\s-]\d{3,4}[\s-]\d{3,4}\b/, // a phone-like run; the separators keep a bare number out
  ];

  function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  /**
   * The verdict for one piece of text: { ok: true } or { ok: false, category, term }. A value is
   * blocked only when a category term (word-boundary) or a PII pattern is present. Empty is never
   * blocked. The first match wins (a value may hit one category at most, which is all the reframe
   * needs).
   */
  function checkText(text) {
    if (typeof text !== "string" || text.trim() === "") return { ok: true };
    const lower = text.toLowerCase();
    for (const category of Object.keys(CATEGORIES)) {
      for (const term of CATEGORIES[category]) {
        if (new RegExp(`\\b${escapeRegExp(term)}\\b`).test(lower)) {
          return { ok: false, category, term };
        }
      }
    }
    for (const pattern of PII_PATTERNS) {
      if (pattern.test(text)) return { ok: false, category: "pii", term: "pii" };
    }
    return { ok: true };
  }

  /**
   * Walk a value and return the first bad verdict in it (recursing into objects and arrays), so a
   * nested string (e.g. rules.scoring.rules, or an array element) is checked too. A non-string
   * leaf (a number, a boolean, null) is never free-text content and passes.
   */
  function checkValue(value) {
    const verdict = checkText(value);
    if (!verdict.ok) return verdict;
    if (Array.isArray(value)) {
      for (const element of value) {
        const found = checkValue(element);
        if (!found.ok) return found;
      }
    } else if (value !== null && typeof value === "object") {
      for (const key of Object.keys(value)) {
        const found = checkValue(value[key]);
        if (!found.ok) return found;
      }
    }
    return { ok: true };
  }

  /**
   * Gate a set of proposed updates. A clean value is kept in `safe`; a blocked one is dropped
   * (it never enters the spec) and recorded in `blocked` so the loop can offer a reframe. Non-text
   * values pass. This is the single choke point the loop runs every update through.
   */
  function gate(updates) {
    const safe = {};
    const blocked = [];
    for (const [path, value] of Object.entries(updates || {})) {
      const verdict = checkValue(value);
      if (verdict.ok) safe[path] = value;
      else blocked.push({ path, category: verdict.category, term: verdict.term });
    }
    return { safe, blocked };
  }

  return {
    CATEGORIES,
    checkText,
    checkValue,
    gate,
  };
});
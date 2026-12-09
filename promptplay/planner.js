/**
 * The question planner: which design question is worth asking *next*.
 *
 * The loop used to ask in checklist order (promptplay/schema.js priority), which put `name` first —
 * so the first thing the agent ever asked was "what is the game called?", before it had any idea what
 * the game *was*. That is the "filling in a form" feel, and it was hard-coded, not a model problem.
 *
 * This module answers one question, deterministically: given the roadmap, what the last turn decided
 * and what was just asked, which open field should the agent turn to. It is pure and testable; the
 * loop owns the state machine and the provider owns the words.
 *
 * It is a *hint*, not a script. A real user gives the pieces of a design out of order — a title in one
 * breath, a win condition five messages later — so the rules are soft:
 *
 *   - a **blocker first**: red content is a real problem, then unfinished (yellow) content;
 *   - **follow the thread**: if the last turn decided something, ask about what it makes answerable
 *     next (`board`/`input`/`rules`/`winlose`/`difficulty` need a mechanic, `scoring` needs a
 *     win/lose). A conversation that abandons the topic the user just opened is what feels robotic;
 *   - **do not hop**: if nothing was decided, ask the still-open question again rather than switching
 *     to a different topic (the turn budget bounds a run of unanswered questions);
 *   - otherwise the **main line in design order** (concept → mechanic → …), with the name and the
 *     cosmetics last: a title labels a design, it does not start one;
 *   - **prerequisites gate what is worth asking, never what may be written** — the user can answer any
 *     field at any time, and an out-of-order answer is recorded exactly like an in-order one;
 *   - **only writable fields are questions**: `feasibility` is computed, so "let's work on
 *     feasibility" is an explanation the agent owes, not a task for the user.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayPlanner = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  /**
   * The order a designer would actually work in. `name` is deliberately late: a title is a label for
   * a design, not a starting point for one.
   */
  const ORDER = [
    "type",
    "concept",
    "mechanic",
    "winlose",
    "board",
    "input",
    "difficulty",
    "rules",
    "scoring",
    "pacing",
    "name",
    "theme",
    "screens",
    "sound",
    "randomness",
  ];

  /** What must already be decided before a field is worth asking about. */
  const REQUIRES = {
    winlose: ["mechanic"],
    board: ["mechanic"],
    input: ["mechanic"],
    difficulty: ["mechanic"],
    rules: ["mechanic"],
    scoring: ["winlose"],
    pacing: ["mechanic"],
  };

  /**
   * The next field to ask about, or null when there is nothing writable left to ask.
   *
   * `roadmap` is promptplay/fields.js's roadmap. `touched` is what the last turn actually decided
   * (the field keys, not paths) — the thread to follow. `lastNudge` is what the previous turn asked,
   * and is re-asked when nothing was decided: changing the subject is worse than repeating a question.
   */
  function nextTarget(roadmap, { lastNudge = null, touched = [] } = {}) {
    const fields = (roadmap && roadmap.fields) || {};
    const statusOf = (key) => (fields[key] ? fields[key].status : null);
    const open = ORDER.filter((key) => fields[key] && statusOf(key) !== "green");
    if (open.length === 0) return null;

    // A prerequisite that is missing is not satisfied; a yellow one is (it has content, it needs more).
    const ready = (key) =>
      (REQUIRES[key] || []).every((need) => {
        const status = statusOf(need);
        return status === "green" || status === "yellow";
      });
    const readyOpen = open.filter(ready);

    // 1. Broken content first — it is a problem, not a design choice.
    const broken = readyOpen.find((key) => statusOf(key) === "red");
    if (broken) return broken;

    const written = new Set(Array.isArray(touched) ? touched : []);
    if (written.size > 0) {
      // 2. Follow the thread: what does this decision make answerable next? (design order among them)
      const consequence = readyOpen.find((key) => (REQUIRES[key] || []).some((need) => written.has(need)));
      if (consequence) return consequence;
    } else if (lastNudge && readyOpen.includes(lastNudge)) {
      // 3. Nothing was decided: the question is still open, so ask it again instead of hopping.
      return lastNudge;
    }

    // 4. The main line: unfinished first, then untouched, each in design order.
    const unfinished = readyOpen.find((key) => statusOf(key) === "yellow");
    if (unfinished) return unfinished;
    if (readyOpen.length > 0) return readyOpen[0];
    // 5. Everything left is waiting on a prerequisite we cannot satisfy: name the earliest anyway.
    return open[0];
  }

  return { ORDER, REQUIRES, nextTarget };
});

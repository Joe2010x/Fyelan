/**
 * The design ledger: who decided what.
 *
 * `spec` answers "does this field hold a valid value" (promptplay/fields.js). The ledger answers a
 * different question: "did the *user* decide it". An agent that writes a perfectly valid value has
 * still decided for the user, and that is exactly the failure this module makes visible — a green
 * field and a confirmed field are not the same thing.
 *
 * States, per checklist field:
 *   - missing   — no valid content yet. Decided by the validators, never by the ledger: the ledger
 *                 can never claim a field is decided when its content is empty, wrong or red.
 *   - proposed  — valid content the user has not confirmed (the model wrote it, or a catalogue
 *                 preset filled it). It counts toward the checklist, not toward "the user agreed".
 *   - confirmed — the user decided it: they typed it, tapped "you decide", or accepted the proposal.
 *
 * Only the *gate* fields are held to confirmation (the decisions that shape the game). The cosmetic
 * ones (theme, sound, screens, …) are delegated by design, so the conversation does not turn into a
 * form; a user can still edit any of them.
 *
 * UMD; depends only on the schema. Pure: every function returns a new ledger.
 */
(function (root, factory) {
  const api = factory(
    typeof module !== "undefined" ? require("./schema.js") : root.FyelanPromptPlaySchema,
  );
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayLedger = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (schema) {
  const MISSING = "missing";
  const PROPOSED = "proposed";
  const CONFIRMED = "confirmed";

  /**
   * The decisions that must be the user's own: what the game is, how it plays, how it ends, on what
   * board, at what difficulty. Everything else is presentation or pacing and may be delegated.
   */
  const GATE_FIELDS = ["concept", "mechanic", "winlose", "board", "difficulty"];

  /** A source the user owns: what they typed, or a decision they explicitly delegated. */
  const USER_SOURCES = new Set(["user", "default"]);

  /** An empty ledger: nothing proposed, nothing confirmed. */
  function create() {
    return { fields: {} };
  }

  /** A deep copy, so a session never mutates a caller's ledger (and storage never aliases one). */
  function clone(ledger) {
    if (!ledger || typeof ledger !== "object" || !ledger.fields || typeof ledger.fields !== "object") {
      return create();
    }
    return { fields: JSON.parse(JSON.stringify(ledger.fields)) };
  }

  /** The source of one written path: the per-path map wins, else the turn's default source. */
  function sourceFor(sources, path, fallback) {
    return sources && typeof sources[path] === "string" ? sources[path] : fallback;
  }

  /**
   * The checklist keys a set of written paths decides (`meta.name` → `name`), deduped, in checklist
   * order. The planner uses this as the thread to follow: what the user just decided is the topic the
   * next question should come from.
   */
  function touchedKeys(paths) {
    const written = new Set(Array.isArray(paths) ? paths : []);
    return schema.FIELD_KEYS
      .filter((field) => (field.writes || []).some((path) => written.has(path)))
      .map((field) => field.key);
  }

  /**
   * Record one turn's writes. `paths` are the dotted leaf paths the loop actually applied (a blocked
   * value never reaches here); `sources` may give a per-path source — the endpoint reports "preset"
   * for the values it filled from the catalogue — and `source` is the fallback for the rest.
   *
   * A gate field is confirmed only when *every* path it was written through came from the user: if
   * the win condition came from the user but the lose condition was invented, the user has not seen
   * the whole decision yet.
   */
  function record(ledger, { paths, source = "assistant", sources } = {}) {
    const next = clone(ledger);
    const written = new Set(Array.isArray(paths) ? paths : []);
    for (const field of schema.FIELD_KEYS) {
      if (!field.writes || field.writes.length === 0) continue;
      const touched = field.writes.filter((path) => written.has(path));
      if (touched.length === 0) continue;
      const fromUser = touched.every((path) => USER_SOURCES.has(sourceFor(sources, path, source)));
      next.fields[field.key] = {
        // Delegated ("you decide") counts as the user's decision; so does anything they typed. A
        // non-gate field written by the agent or a preset is delegated too — only the gate is held.
        state: fromUser || !GATE_FIELDS.includes(field.key) ? CONFIRMED : PROPOSED,
        source: sourceFor(sources, touched[0], source),
      };
    }
    return next;
  }

  /**
   * The state of one field, reconciled with the validators. This is the only reader the UI and the
   * confirm gate need: no valid content is always `missing`, whatever the ledger remembers, and a
   * green field with no ledger entry is conservative — `proposed` for a gate field (we cannot prove
   * the user decided it), confirmed for everything else.
   */
  function stateOf(ledger, roadmap, key) {
    const status = roadmap && roadmap.fields && roadmap.fields[key] ? roadmap.fields[key].status : null;
    if (status !== "green") return MISSING;
    const entry = ledger && ledger.fields ? ledger.fields[key] : null;
    if (!entry) return GATE_FIELDS.includes(key) ? PROPOSED : CONFIRMED;
    return entry.state === PROPOSED ? PROPOSED : CONFIRMED;
  }

  /** The gate fields that are valid but not yet the user's decision — the confirm gate's blockers. */
  function proposedKeys(ledger, roadmap) {
    return GATE_FIELDS.filter((key) => stateOf(ledger, roadmap, key) === PROPOSED);
  }

  /** Can this design be generated? Every field green (promptplay/fields.js) *and* nothing proposed. */
  function canConfirm(ledger, roadmap) {
    return Boolean(roadmap && roadmap.isComplete) && proposedKeys(ledger, roadmap).length === 0;
  }

  /** Accept proposals: `keys` (or every recorded field when omitted) become the user's decision. */
  function confirm(ledger, keys) {
    const next = clone(ledger);
    const list = Array.isArray(keys) && keys.length > 0 ? keys : Object.keys(next.fields);
    for (const key of list) {
      if (typeof key !== "string" || key === "") continue;
      const entry = next.fields[key] || { source: "user" };
      next.fields[key] = { ...entry, state: CONFIRMED };
    }
    return next;
  }

  /** The whole design was confirmed at the review step, so every checklist field is the user's. */
  function seal(ledger) {
    return confirm(ledger, schema.FIELD_KEYS.map((field) => field.key));
  }

  /** Counts for the roadmap summary: how much of the design is the user's own decision. */
  function summary(ledger, roadmap) {
    const counts = { confirmed: 0, proposed: 0, missing: 0 };
    for (const { key } of schema.FIELD_KEYS) {
      counts[stateOf(ledger, roadmap, key)] += 1;
    }
    return counts;
  }

  return {
    GATE_FIELDS,
    MISSING,
    PROPOSED,
    CONFIRMED,
    create,
    clone,
    record,
    touchedKeys,
    stateOf,
    proposedKeys,
    canConfirm,
    confirm,
    seal,
    summary,
  };
});

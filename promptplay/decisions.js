/**
 * The pending decisions, as items the chat can render as tickable choices (D56).
 *
 * The design page used to report pending work as prose — "2 decisions are still my suggestion" and
 * "5 design points worth a look" — while the actual things to decide lived in the Design tab. This
 * module turns the same deterministic facts (the ledger's proposals, the brief's open items and the
 * review findings) into a flat list of items, each with an explicit choice:
 *
 *   - `accept` — the user's "yes, this one is mine" (a checkbox in the chat);
 *   - `spark`  — "let Spark decide", labelled with the concrete suggestion Spark will use;
 *   - `edit`   — open the checklist row (or the design tab) to change the value by hand;
 *   - `answer` — bring the question back to the chat input.
 *
 * Nothing here decides anything: `apply()` only turns one clicked option into the same loop event
 * the page already uses (`accept`, or an `utterance` with `source: "user"`), so the validators, the
 * ledger and the confirm gate stay the only authority (D37/D45). Pure: values in, values out.
 *
 * UMD; depends on the schema, the field validators, the ledger and the brief.
 */
(function (root, factory) {
  const api = factory(
    typeof module !== "undefined" ? require("./schema.js") : root.FyelanPromptPlaySchema,
    typeof module !== "undefined" ? require("./fields.js") : root.FyelanPromptPlayFields,
    typeof module !== "undefined" ? require("./ledger.js") : root.FyelanPromptPlayLedger,
    typeof module !== "undefined" ? require("./brief.js") : root.FyelanPromptPlayBrief,
  );
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayDecisions = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (schema, fields, ledgerOf, brief) {
  const PROPOSAL = "proposal";
  const ASSUMPTION = "assumption";
  const REMARK = "remark";
  const QUESTION = "question";
  const REVIEW = "review";

  function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  /** Read a dotted leaf path out of the spec (undefined when absent). */
  function getPath(spec, path) {
    return String(path).split(".").reduce((node, key) => (node == null ? undefined : node[key]), spec);
  }

  /** One readable line for a spec value, so a suggestion button can name what Spark will use. */
  function display(value) {
    if (value == null) return "";
    if (typeof value === "string") return value.trim();
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    if (Array.isArray(value)) return value.map(display).filter(Boolean).join(" · ");
    if (isObject(value)) {
      if (typeof value.layout === "string" && value.size != null) return `${value.layout} ${value.size}`;
      if (value.kx != null && value.ky != null) return `${value.kx}×${value.ky}`;
      if (value.px != null) return `${value.px}px`;
      return JSON.stringify(value);
    }
    return String(value);
  }

  /**
   * The current content of a checklist field as one line. A composite field (win & lose) joins its
   * leaves, so the card names the whole decision the user is being asked to confirm.
   */
  function fieldText(spec, key) {
    const field = schema.FIELD_KEYS.find((entry) => entry.key === key);
    if (!field) return "";
    const parts = (field.writes || []).map((path) => display(getPath(spec, path))).filter(Boolean);
    return parts.join(" · ");
  }

  /** A stable id suffix for a brief entry: short, deterministic, no crypto in the browser. */
  function hashText(text) {
    const value = String(text || "");
    let hash = 0;
    for (let index = 0; index < value.length; index += 1) {
      hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
    }
    return hash.toString(36);
  }

  /**
   * The pending decisions for a design: the ledger's gate proposals, the brief's open assumptions /
   * remarks / questions and the review findings. `repairOf(finding)` may return `{ key, updates }`
   * (the page's deterministic repair), which becomes the item's suggested choice; a finding with no
   * repair is still listed so the count the chat reports matches what the card shows.
   */
  function pending({ spec, ledger, findings = [], repairOf = null } = {}) {
    const items = [];
    const rm = fields.roadmap(spec);

    if (ledgerOf && typeof ledgerOf.proposedKeys === "function") {
      for (const key of ledgerOf.proposedKeys(ledger, rm)) {
        const text = fieldText(spec, key);
        items.push({
          id: `${PROPOSAL}:${key}`,
          kind: PROPOSAL,
          field: key,
          text,
          suggestion: text,
          options: [
            { id: "accept", labelKey: "pp.decide.use" },
            { id: "spark", labelKey: "pp.decide.spark" },
            { id: "edit", labelKey: "pp.decide.edit" },
          ],
        });
      }
    }

    if (brief && typeof brief.unresolved === "function") {
      const open = brief.unresolved(spec);
      open.assumptions.forEach((entry, index) => {
        items.push({
          id: `${ASSUMPTION}:${index}:${hashText(entry.text)}`,
          kind: ASSUMPTION,
          index,
          text: entry.text,
          about: entry.about || "",
          confidence: entry.confidence,
          suggestion: entry.text,
          options: [
            { id: "accept", labelKey: "pp.decide.confirm" },
            { id: "spark", labelKey: "pp.decide.spark" },
          ],
        });
      });
      open.remarks.forEach((entry, index) => {
        items.push({
          id: `${REMARK}:${index}:${hashText(entry.text)}`,
          kind: REMARK,
          index,
          text: entry.text,
          source: entry.source || "assistant",
          suggestion: entry.text,
          options: [
            { id: "accept", labelKey: "pp.decide.confirm" },
            { id: "spark", labelKey: "pp.decide.spark" },
          ],
        });
      });
      open.questions.forEach((entry, index) => {
        items.push({
          id: `${QUESTION}:${index}:${hashText(entry.text)}`,
          kind: QUESTION,
          index,
          text: entry.text,
          about: entry.about || "",
          suggestion: entry.text,
          options: [
            { id: "accept", labelKey: "pp.decide.confirm" },
            { id: "spark", labelKey: "pp.decide.spark" },
            { id: "answer", labelKey: "pp.decide.answer" },
          ],
        });
      });
    }

    for (const finding of Array.isArray(findings) ? findings : []) {
      if (!finding || typeof finding !== "object" || typeof finding.id !== "string") continue;
      const repair = typeof repairOf === "function" ? repairOf(finding) : null;
      const updates = repair && isObject(repair.updates) ? repair.updates : null;
      const editField = Array.isArray(finding.fields) && typeof finding.fields[0] === "string"
        ? finding.fields[0]
        : null;
      const options = [];
      if (updates && repair && repair.key) {
        options.push({ id: "accept", labelKey: repair.key });
        options.push({ id: "spark", labelKey: "pp.decide.spark" });
      }
      if (editField) options.push({ id: "edit", labelKey: "pp.decide.edit" });
      items.push({
        id: `${REVIEW}:${finding.id}`,
        kind: REVIEW,
        finding,
        findingId: finding.id,
        labelKey: `pp.review.${finding.id}`,
        labelParams: finding,
        suggestionKey: repair && repair.key ? repair.key : null,
        suggestionParams: finding,
        updates,
        editField,
        options,
      });
    }

    const counts = {
      confirm: items.filter((item) => item.kind === PROPOSAL || item.kind === ASSUMPTION || item.kind === REMARK || item.kind === QUESTION).length,
      review: items.filter((item) => item.kind === REVIEW).length,
      total: items.length,
    };
    return { items, counts };
  }

  /** A stable key for a pending set: a re-render with the same items is the same card. */
  function fingerprint(result) {
    const items = Array.isArray(result) ? result : (result && result.items) || [];
    return items.map((item) => item.id).join("|");
  }

  /**
   * Turn one clicked option into the loop event the page already handles, computed from the *current*
   * spec so a list item written earlier can never overwrite a later decision. Returns null for the
   * page-local options (edit, answer) and for an option an item does not offer.
   */
  function apply({ spec, item, optionId } = {}) {
    if (!item || !optionId) return null;
    if (optionId !== "accept" && optionId !== "spark") return null;
    if (!Array.isArray(item.options) || !item.options.some((option) => option.id === optionId)) return null;

    if (item.kind === PROPOSAL) {
      return { type: "accept", keys: [item.field] };
    }
    if (item.kind === REVIEW) {
      if (!isObject(item.updates) || Object.keys(item.updates).length === 0) return null;
      return { type: "utterance", updates: { ...item.updates }, source: "user" };
    }

    const current = brief.normalize(spec && spec.brief);
    if (item.kind === ASSUMPTION) {
      const text = String(item.text || "").toLowerCase();
      const list = current.assumptions.map((entry) => (
        entry.text.toLowerCase() === text ? { ...entry, confirmed: true } : entry
      ));
      return { type: "utterance", updates: { "brief.assumptions": list }, source: "user" };
    }
    if (item.kind === REMARK) {
      const text = String(item.text || "").toLowerCase();
      const list = current.remarks.map((entry) => (
        entry.text.toLowerCase() === text ? { ...entry, resolved: true } : entry
      ));
      return { type: "utterance", updates: { "brief.remarks": list }, source: "user" };
    }
    if (item.kind === QUESTION) {
      const text = String(item.text || "").toLowerCase();
      const list = current.openQuestions.map((entry) => (
        entry.text.toLowerCase() === text ? { ...entry, resolved: true } : entry
      ));
      return { type: "utterance", updates: { "brief.openQuestions": list }, source: "user" };
    }
    return null;
  }

  return {
    PROPOSAL,
    ASSUMPTION,
    REMARK,
    QUESTION,
    REVIEW,
    display,
    fieldText,
    hashText,
    pending,
    fingerprint,
    apply,
  };
});

/**
 * The PromptPlay design page: renders the roadmap and drives the spark loop.
 *
 * The model is a swappable provider (promptplay/llm.js), not a fixed stub. The two points where a
 * model plugs in are:
 *   - a conversational turn — a user message → field updates **and** a spoken reply (the Worker
 *     answers it with two calls, a JSON note-taker then a plain-text voice, D35);
 *   - wording — a loop response → natural language (when a turn has no reply of its own).
 * The live provider is chosen by asking the Worker (GET /api/design/llm) whether a model is
 * available for this signed-in session; the key never reaches the browser (D23). Without one the
 * page runs the deterministic provider, which still understands classic games and speaks the page's
 * language — so the experience never degrades to a form that only asks the next question.
 *
 * The design is controllable because the roadmap is rendered by the deterministic validators
 * (promptplay/fields.js) and the loop is the finite-state machine (promptplay/loop.js): a provider
 * proposes updates and words a reply, but a field's status and the confirm gate are never its call.
 */
(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const win = window;
  const doc = document;
  const schema = win.FyelanPromptPlaySchema;
  const fields = win.FyelanPromptPlayFields;
  const loop = win.FyelanPromptPlayLoop;
  const ledger = win.FyelanPromptPlayLedger;
  const planner = win.FyelanPromptPlayPlanner;
  const review = win.FyelanPromptPlayReview;
  const persona = win.FyelanPromptPlayPersona;
  const llm = win.FyelanPromptPlayLlm;
  const phrases = win.FyelanPromptPlayPhrases;
  const generate = win.FyelanPromptPlayGenerate;
  const i18n = win.FyelanI18n;
  if (!schema || !fields || !loop || !ledger || !planner || !review || !persona || !llm || !generate) return;

  const chatLog = doc.getElementById("chat-log");
  const roadmapEl = doc.getElementById("roadmap");
  const progressEl = doc.getElementById("roadmap-progress");
  const reviewEl = doc.getElementById("design-review");
  const reviewHeading = doc.getElementById("design-review-heading");
  const confirmBtn = doc.getElementById("confirm");
  const saveBtn = doc.getElementById("save-draft");
  const input = doc.getElementById("user-input");
  const sendBtn = doc.getElementById("send");
  const decidesBtn = doc.getElementById("spark-decides");
  const modeEl = doc.getElementById("design-mode");
  let modeKey = null;

  const lang = () => doc.documentElement.lang || "en";
  const t = (key) => (i18n ? i18n.translate(lang(), key) : key);
  const FIELD_LABELS = llm.FIELD_LABELS;

  /** Fill `{name}` placeholders in an i18n line (translate() has no parameter support). */
  function fill(template, params) {
    return String(template).replace(/\{(\w+)\}/g, (match, key) =>
      params && params[key] != null ? String(params[key]) : match,
    );
  }

  /** A checklist field's label in the page's language (the same label its row shows). */
  function fieldLabel(key) {
    const field = schema.FIELD_KEYS.find((entry) => entry.key === key);
    const language = lang();
    if (phrases && field) {
      const translated = phrases.fieldLabel(language, key);
      if (translated && translated !== key) return translated;
    }
    if (field) {
      const translated = t(field.i18n);
      if (translated !== field.i18n) return translated;
    }
    return FIELD_LABELS[key] || key;
  }

  /** A field list for a chat line ("Concept, Core mechanic, Win & lose"). */
  function fieldList(keys) {
    return keys.map(fieldLabel).join(", ");
  }

  // The chat history is the single source the DOM is rendered from: a language switch re-renders it,
  // so lines the page itself produced follow the new language (model text is kept as written).
  const history = [];
  let busy = false;
  let confirming = false;
  let typing = false;

  // The provider: the deterministic stub renders immediately; the availability probe upgrades to
  // the live model, and a failed live call degrades back to the stub for the rest of the session.
  const http = llm.httpProvider({ endpoint: "/api/design/llm", getLanguage: lang });
  let provider = llm.withFallback(llm.stubProvider);
  let liveDown = false;

  let session = loop.createSession({
    spec: schema.emptyDesign(),
    ledger: ledger.create(),
    language: lang(),
    greeting: t("pp.greeting"),
  });

  function entryText(entry) {
    if (entry.source === "phrases" && phrases) return phrases.text(entry.lang || lang(), entry.key, entry.params || {});
    if (entry.source === "i18n") return fill(t(entry.key), entry.params || {});
    return entry.text;
  }

  function buildLine(entry) {
    const node = doc.createElement("p");
    // The speaker decides the bubble (D45): an entry with no `kind` used to fall back to "spark", so
    // every user line was rendered left-aligned in Spark's colour. The role is the source of truth.
    const kind = entry.kind || (entry.role === "user" ? "user" : "spark");
    node.className = `chat-line chat-${kind}`;
    node.textContent = entryText(entry);
    if (entry.action) {
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "btn btn-outline btn-sm review-fix";
      button.textContent = fill(t(entry.action.key), entry.action.params || {});
      button.addEventListener("click", () => {
        if (entry.action && typeof entry.action.run === "function") entry.action.run();
      });
      node.append(button);
    }
    return node;
  }

  function renderChat() {
    chatLog.replaceChildren();
    for (const entry of history) chatLog.append(buildLine(entry));
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  function say(entry) {
    history.push(entry);
    chatLog.append(buildLine(entry));
    chatLog.scrollTop = chatLog.scrollHeight;
    return entry;
  }

  function sayText(text, kind) {
    return say({ role: "spark", kind: kind || "spark", text });
  }

  function sayKey(key, params) {
    return say({ role: "spark", kind: "spark", source: "i18n", key, params });
  }

  function sayPhrase(key, params) {
    if (phrases) return say({ role: "spark", kind: "spark", source: "phrases", key, params, lang: session.language });
    return sayText(FIELD_LABELS[key] || key);
  }

  function showTyping() {
    if (typing) return;
    typing = true;
    const node = doc.createElement("p");
    node.className = "chat-line chat-spark chat-typing";
    node.textContent = t("pp.thinking");
    chatLog.append(node);
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  function hideTyping() {
    if (!typing) return;
    typing = false;
    renderChat();
  }

  /**
   * The design review (D41/D45): the cross-field findings **plus** the deterministic feasibility
   * issues, rendered under the checklist. It is advice, not a second gate — but every finding whose
   * repair is known carries it, so "something is too complex" always comes with a way to fix it.
   */
  let currentFindings = [];

  /** The repair label for a feasibility code (the updates travel with the issue itself). */
  const ISSUE_FIX_KEYS = {
    unsupportedType: "pp.review.fix.useSolo",
    advancedInput: "pp.review.fix.useClick",
    unsupportedInput: "pp.review.fix.useClick",
    customSound: "pp.review.fix.useDefaultSound",
    matchTooLong: "pp.review.fix.shortenMatch",
  };

  /**
   * The findings the page can repair deterministically (D43): the only thing wrong is a number, so the
   * fix is arithmetic and is offered as a button. Clicking it is the *user's* decision (`source:
   * "user"`), never something the agent does silently.
   */
  const REVIEW_FIXES = {
    goalUnreachable: (finding) => ({ key: "pp.review.fix.lowerTo", updates: { "rules.goal.target": finding.available } }),
    goalSlack: (finding) => ({ key: "pp.review.fix.requireAll", updates: { "rules.goal.target": finding.available } }),
    goalNoNumber: (finding) => (finding.available > 0
      ? { key: "pp.review.fix.useAll", updates: { "rules.goal.target": finding.available } }
      : null),
  };

  /**
   * Review + feasibility in one list (D45). The cross-field review is pure arithmetic; the
   * feasibility issues are the capability rubric with a stable `code` and, where one exists, the
   * updates that make the design buildable. Merging them here means a "too complex" part is reported
   * in the same place, after the same turn, as any other review point.
   */
  function assessDesign(spec) {
    const base = review.assess(spec);
    const issues = persona.feasibilityIssues ? persona.feasibilityIssues(spec) : [];
    const findings = base.findings.concat(issues.map((issue) => ({
      id: `feasibility.${issue.code}`,
      code: issue.code,
      severity: issue.severity === "red" ? review.BLOCK : review.WARN,
      fields: ["feasibility", issue.field].filter(Boolean),
      value: issue.value,
      fix: issue.fix,
    })));
    return {
      findings,
      hasBlockers: findings.some((finding) => finding.severity === review.BLOCK),
    };
  }

  /** The repair a finding offers: a goal number, or a feasibility default (D45). */
  function repairOf(finding) {
    if (finding.fix && ISSUE_FIX_KEYS[finding.code]) {
      return { key: ISSUE_FIX_KEYS[finding.code], updates: finding.fix };
    }
    const known = REVIEW_FIXES[finding.id];
    return known ? known(finding) : null;
  }

  function renderReview() {
    const { findings } = assessDesign(session.spec);
    if (!reviewEl) return findings;
    reviewEl.replaceChildren();
    for (const finding of findings) {
      const li = doc.createElement("li");
      li.className = `review-item review-${finding.severity}`;
      li.textContent = fill(t(`pp.review.${finding.id}`), finding);
      const repair = repairOf(finding);
      if (repair) {
        const button = doc.createElement("button");
        button.type = "button";
        button.className = "btn btn-outline btn-sm review-fix";
        button.textContent = fill(t(repair.key), finding);
        button.addEventListener("click", () => applyReviewFix(repair.updates));
        li.append(button);
      }
      reviewEl.append(li);
    }
    reviewEl.hidden = findings.length === 0;
    if (reviewHeading) reviewHeading.hidden = findings.length === 0;
    return findings;
  }

  /** Apply a review's repair as the user's own edit — through the loop, so the validators still rule. */
  async function applyReviewFix(updates) {
    if (busy) return;
    busy = true;
    renderRoadmap();
    try {
      const { session: next } = loop.step(session, { type: "utterance", updates, source: "user" });
      session = next;
      renderRoadmap();
      scheduleSave();
      announceReview();
      trace("review-fix", { updates, spec: session.spec });
    } finally {
      busy = false;
      renderRoadmap();
    }
  }

  /**
   * Say one line when the review finds something new — once per distinct set, never on every turn, so
   * the list can stay visible without becoming a nag.
   */
  let lastReviewKey = "";
  function announceReview() {
    const key = currentFindings.map((finding) => finding.id).join("|");
    if (key === lastReviewKey) return;
    lastReviewKey = key;
    if (currentFindings.length > 0) sayKey("pp.review.attention", { count: currentFindings.length });
  }

  // The confirm self-check's memory (D45): the design it last reported, and whether that report was
  // "these are still my suggestions". A fingerprint — not a flag — so any edit or new value makes the
  // next press review again instead of silently keeping a stale proposal.
  let confirmReport = null;
  function designFingerprint() {
    return JSON.stringify({ spec: session.spec, ledger: session.ledger });
  }
  function confirmKeepPending() {
    return Boolean(confirmReport && confirmReport.fingerprint === designFingerprint());
  }

  function renderRoadmap() {
    const rm = fields.roadmap(session.spec);
    roadmapEl.replaceChildren();
    for (const { key, i18n: keyI18n } of schema.FIELD_KEYS) {
      const { status, reason } = rm.fields[key];
      // The row reports the *content* (the validators). Who decided it is not shown here (D45):
      // values the agent suggested are reported by the confirm self-check, in the chat, when they
      // matter — a green row is no longer decorated with a bookkeeping state.
      const li = doc.createElement("li");
      li.className = `roadmap-item roadmap-${status}`;
      const label = doc.createElement("button");
      label.type = "button";
      label.className = "roadmap-label";
      label.title = t("pp.editHint");
      // The field label follows the current language: the i18n key, then the provider's English
      // label, then the raw key. The row is re-rendered on a language switch (the observer below)
      // rather than carrying data-i18n, which would overwrite label + status + reason with one string.
      const translated = t(keyI18n);
      label.textContent = translated === keyI18n ? FIELD_LABELS[key] || key : translated;
      label.addEventListener("click", () => startEdit(key, li));
      const statusLabel = doc.createElement("span");
      statusLabel.className = "roadmap-status";
      statusLabel.textContent = t(`pp.status.${status}`);
      li.append(label, statusLabel);
      if (reason) {
        const note = doc.createElement("span");
        note.className = "roadmap-reason";
        note.textContent = reason;
        li.append(note);
      }
      roadmapEl.append(li);
    }
    progressEl.textContent = `${rm.counts.green}/${schema.FIELD_KEYS.length} ${t("pp.status.green")}`;
    // The confirm button *is* the self-check (D45). It is offered as soon as nothing is undecided
    // (there is a design to review): pressing it reports blockers and suggestions in the chat, and
    // builds only once the design is green and the user has owned every gate decision. It is never
    // silently disabled on a finished-looking checklist.
    const undecided = rm.counts.empty;
    confirmBtn.disabled = busy || Boolean(mountedGame) || undecided > 0;
    confirmBtn.textContent = t(confirmKeepPending() ? "pp.confirmKeep" : "pp.confirm");
    confirmBtn.title = undecided > 0
      ? fill(t("pp.confirmWaiting"), { count: undecided })
      : t("pp.confirmHint");
    currentFindings = renderReview();
    return rm;
  }

  /**
   * Edit one field in place: click a checklist row, type the value, save. A manual edit goes through
   * the loop too (the content gate and the validators still decide), and a mounted game is removed —
   * it belongs to the previous spec.
   */
  function startEdit(key, row) {
    if (busy) return;
    const field = schema.FIELD_KEYS.find((entry) => entry.key === key);
    if (!field || !field.writes || field.writes.length === 0) return; // feasibility is computed
    const input = doc.createElement("input");
    input.className = "roadmap-edit-input";
    input.value = editorText(field);
    input.setAttribute("aria-label", t(field.i18n));
    // The win condition's numbers are edited beside its sentence: they are one decision, and the
    // design review's arithmetic reads exactly these numbers (D41).
    const goal = key === "winlose" ? goalEditor() : null;
    const save = doc.createElement("button");
    save.type = "button";
    save.className = "btn btn-primary btn-sm";
    save.textContent = t("pp.editSave");
    const cancel = doc.createElement("button");
    cancel.type = "button";
    cancel.className = "btn btn-outline btn-sm";
    cancel.textContent = t("pp.editCancel");
    const note = doc.createElement("span");
    note.className = "roadmap-reason";

    const apply = () => {
      let updates;
      try {
        updates = parseFieldEdit(field, input.value);
      } catch {
        note.textContent = t("pp.editInvalid");
        row.append(note);
        return;
      }
      // A manual edit is the user's own decision, so the ledger records a confirmed value (D37).
      if (goal) updates["rules.goal"] = goal.read();
      const result = loop.step(session, { type: "utterance", updates, source: "user" });
      session = result.session;
      unmountGame();
      renderRoadmap();
      scheduleSave();
      announceReview();
      trace("edit", { updates, spec: session.spec, ledger: session.ledger });
      // A blocked value is reframed in the chat; a clean edit stays silent (the row says it all).
      if (result.response.type === "reframe") renderResponse(result.response);
    };

    save.addEventListener("click", apply);
    cancel.addEventListener("click", () => renderRoadmap());
    const controls = goal ? [input, goal.wrap, save, cancel, note] : [input, save, cancel, note];
    row.replaceChildren(...controls);
    if (input.focus) input.focus();
  }

  /**
   * The three numbers behind the win condition, as a row of small inputs. They are edited with the
   * sentence because they are the same decision: "collect 10 gems" is prose *and* arithmetic (D41).
   */
  function goalEditor() {
    const current = (session.spec.rules && session.spec.rules.goal) || {};
    const wrap = doc.createElement("span");
    wrap.className = "roadmap-goal";
    const inputs = {};
    for (const entry of [
      { key: "target", label: "pp.goal.target" },
      { key: "perLevel", label: "pp.goal.perLevel" },
      { key: "levels", label: "pp.goal.levels" },
    ]) {
      const label = doc.createElement("label");
      label.className = "roadmap-goal-label";
      label.textContent = t(entry.label);
      const number = doc.createElement("input");
      number.type = "number";
      number.className = "roadmap-edit-input roadmap-goal-input";
      number.value = String(current[entry.key] || 0);
      label.append(number);
      wrap.append(label);
      inputs[entry.key] = number;
    }
    return {
      wrap,
      /** The goal the edit writes: the kind is preserved, the numbers come from the inputs. */
      read() {
        const numbers = {};
        for (const [name, node] of Object.entries(inputs)) {
          const value = Number(node.value);
          numbers[name] = Number.isInteger(value) && value > 0 ? value : 0;
        }
        return { kind: current.kind || "", ...numbers };
      },
    };
  }

  /**
   * The fields still not green, as the model sees them (labels localised for the conversation).
   *
   * They are listed in *design* order (promptplay/planner.js), not checklist order: the model reads
   * the list top-down, so a checklist order would tell it "ask for the name first" — the very
   * form-filling habit the deterministic path just stopped having (D39).
   */
  function remainingFields() {
    const rm = fields.roadmap(session.spec);
    const language = session.language || lang();
    const rank = (key) => {
      const index = planner.ORDER.indexOf(key);
      return index === -1 ? planner.ORDER.length : index;
    };
    return schema.FIELD_KEYS
      .filter((field) => rm.fields[field.key].status !== fields.GREEN)
      .sort((a, b) => rank(a.key) - rank(b.key))
      .map((field) => ({
        key: field.key,
        label: phrases ? phrases.fieldLabel(language, field.key) : FIELD_LABELS[field.key],
        writes: field.writes,
        status: rm.fields[field.key].status,
        reason: rm.fields[field.key].reason,
      }));
  }

  /** Does a reply already name the next field? If so the deterministic nudge would only repeat it. */
  function mentionsField(text, target) {
    if (!target) return false;
    const lower = String(text || "").toLowerCase();
    if (lower.includes(String(target).toLowerCase())) return true;
    const language = session.language || lang();
    const label = phrases ? phrases.fieldLabel(language, target) : FIELD_LABELS[target];
    return Boolean(label) && lower.includes(String(label).toLowerCase());
  }

  /**
   * One spark line for a loop response. A turn's own reply wins; otherwise the provider words the
   * loop's response. A reframe is always worded locally (never the model's reply), because the
   * model must not echo a blocked topic back to the user.
   */
  async function renderResponse(response, reply) {
    if (reply) {
      say({ role: "spark", kind: "spark", text: reply.text });
      return;
    }
    if (response.type === "greet") {
      // The greeting is a static, translated line: keep its key so a language switch re-words it.
      sayKey("pp.greeting");
      return;
    }
    const spoken = await provider.word(response, session);
    if (!spoken) return;
    say({
      role: "spark",
      kind: spoken.kind || "spark",
      text: spoken.text,
      source: spoken.phrase ? "phrases" : undefined,
      key: spoken.phrase && spoken.phrase.key,
      params: spoken.phrase && spoken.phrase.params,
      // The line is worded in the conversation's language (detected from the user's message), not
      // the page's UI language; a page language switch re-words every phrase line (the observer).
      lang: session.language,
    });
  }

  /**
   * Apply one turn: the loop decides every status, then the chat says what happened. The reply is
   * shown first; the loop's own line is added when it says something the reply did not (a confirm
   * offer, a refusal, or a nudge the reply did not already name). A reframe always replaces the
   * reply — a blocked topic is never repeated by the UI.
   */
  async function applyTurn(result) {
    const { session: next, response } = loop.step(session, {
      type: "utterance",
      updates: (result && result.updates) || {},
      // Provenance: the endpoint says which values it filled from a catalogue preset, so the ledger
      // can keep them as proposals rather than as the user's decisions (D37). `source` is the
      // fallback for callers that wrote the values themselves (an inline edit, "Spark decides").
      sources: result && result.sources,
      source: result && result.source,
    });
    session = next;
    // A game the user asked about but did not (yet) ask to build stays pending, so a later "yes"
    // fills its preset instead of re-asking. A preset that was applied clears it.
    if (result && result.pendingGame !== undefined) session = { ...session, pendingGame: result.pendingGame };
    renderRoadmap();
    scheduleSave();
    const reply = result && typeof result.reply === "string" && result.reply.trim()
      ? { text: result.reply.trim() }
      : null;
    if (response.type === "reframe") {
      await renderResponse(response);
      return;
    }
    if (reply) {
      await renderResponse(response, reply);
      // A knowledge answer asks a question of its own; adding the next-step nudge there would be
      // exactly the "one question after another" the design page must avoid. A live model's reply
      // is the guidance, so the deterministic nudge is suppressed for it too (the stub keeps it:
      // its ack is short and the nudge is what moves the design on).
      const awaitingAnswer = typeof result.pendingGame === "string" || result.replyOnly === true;
      const live = provider && provider.name === "http";
      const important = ["confirm-offer", "not-ready", "conclude-offer", "review-fail", "review-needed", "accepted"]
        .includes(response.type);
      const nudgeRepeats = (response.type === "nudge" || response.type === "re-nudge") &&
        mentionsField(reply.text, response.target);
      if (!awaitingAnswer && (important || (!live && !nudgeRepeats))) await renderResponse(response);
      return;
    }
    await renderResponse(response);
  }

  /** The next field a "Spark decides" tap can fill: the first not-green field with a known default. */
  function nextDefaultTarget() {
    const rm = fields.roadmap(session.spec);
    const field = schema.FIELD_KEYS.find((entry) =>
      rm.fields[entry.key].status !== fields.GREEN && llm.DEFAULT_UPDATES[entry.key]);
    return field ? field.key : null;
  }

  /** The Worker's availability probe: a boolean only; the page never guesses from a key it cannot see. */
  async function probe() {
    try {
      const response = await fetch("/api/design/llm", { credentials: "same-origin" });
      if (!response.ok) {
        return { available: false, reason: response.status === 401 ? "unauthenticated" : "error" };
      }
      return await response.json();
    } catch {
      return { available: false, reason: "error" };
    }
  }

  /** Show whether the conversation is on the live model or the local rules fallback (and why). */
  function setMode(mode, key) {
    if (!modeEl) return;
    modeKey = key;
    modeEl.hidden = false;
    modeEl.dataset.mode = mode;
    modeEl.textContent = t(key);
    modeEl.title = t("pp.mode.retryHint");
  }

  async function upgrade() {
    setMode("checking", "pp.mode.checking");
    const info = await probe();
    if (info && info.available) {
      liveDown = false;
      provider = llm.withFallback(http, {
        onError: () => {
          if (liveDown) return;
          liveDown = true;
          provider = llm.withFallback(llm.stubProvider);
          setMode("local", "pp.mode.localAfterFailure");
          sayKey("pp.llmOffline");
        },
      });
      setMode("live", "pp.mode.live");
      return;
    }
    if (info && info.reason === "unauthenticated") {
      setMode("local", "pp.mode.localGuest");
      sayKey("pp.notSignedIn");
      return;
    }
    if (info && info.reason === "no_key") {
      setMode("local", "pp.mode.localNoKey");
      return;
    }
    setMode("local", "pp.mode.localError");
  }

  // The confirmed hand-off (D25): the deterministic baseline is *mounted*, so a confirmed design is
  // not just announced but played. The engine's pure verbs read only (state, dt, rng) (D6); only its
  // `mount(doc, win)` touches the DOM, the clock and Math.random. A later generation replaces it:
  // the old mount is stopped and its section removed, so a fixed design can be played again.
  let playArea = null;
  let mountedGame = null;

  /** Read a dotted path from the spec (undefined when it is absent). */
  function getPath(spec, path) {
    return path.split(".").reduce((node, key) => (node == null ? undefined : node[key]), spec);
  }

  /** The shared leading segments of a field's write paths ("presentation" for screens/sound). */
  function commonPrefix(paths) {
    const parts = paths.map((path) => path.split("."));
    const prefix = [];
    for (let index = 0; index < parts[0].length - 1; index += 1) {
      const segment = parts[0][index];
      if (parts.every((entry) => entry.length > index + 1 && entry[index] === segment)) prefix.push(segment);
      else break;
    }
    return prefix;
  }

  /** The value an editor shows: a scalar for one write, a keyed object for a composite field. */
  function fieldEditorValue(field) {
    if (field.writes.length === 1) return getPath(session.spec, field.writes[0]);
    const prefix = commonPrefix(field.writes);
    const value = {};
    for (const path of field.writes) {
      value[path.split(".").slice(prefix.length).join(".")] = getPath(session.spec, path);
    }
    return value;
  }

  /** Turn the editor's text back into spec updates (throws on an invalid value). */
  function parseFieldEdit(field, raw) {
    if (field.writes.length === 1) {
      const path = field.writes[0];
      if (field.valueType === "string") return { [path]: raw };
      if (field.valueType === "number") {
        const number = Number(raw);
        if (!Number.isFinite(number)) throw new Error("not a number");
        return { [path]: number };
      }
      return { [path]: JSON.parse(raw) };
    }
    const prefix = commonPrefix(field.writes);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    const updates = {};
    for (const path of field.writes) {
      const key = path.split(".").slice(prefix.length).join(".");
      if (parsed[key] === undefined) throw new Error(`missing ${key}`);
      updates[path] = parsed[key];
    }
    return updates;
  }

  function editorText(field) {
    const value = fieldEditorValue(field);
    if (value === undefined) return "";
    return typeof value === "string" ? value : JSON.stringify(value);
  }

  function ensurePlayArea(mechanic) {
    if (playArea) return playArea;
    const section = doc.createElement("section");
    section.className = "section generated-play-section";
    section.id = "generated-play";

    const container = doc.createElement("div");
    container.className = "container";
    const heading = doc.createElement("h2");
    heading.className = "design-sub";
    heading.textContent = t("pp.play.heading");
    const hint = doc.createElement("p");
    hint.className = "generated-hint";
    // The hint is mechanic-specific: the controls for a keyboard game, the goal for Klotski, and
    // the honest "baseline" wording while a mechanic has no dedicated engine.
    const hintKey = mechanic === "falling-blocks" ? "pp.play.keys"
      : mechanic === "sliding-blocks" ? "pp.play.slideHint"
      : mechanic === "tap" ? "pp.play.hint" : "pp.play.hintPlayable";
    hint.textContent = t(hintKey);
    const surface = doc.createElement("div");
    surface.id = "game-surface";
    surface.className = "game-surface";
    surface.setAttribute(
      "style",
      "width:100%;min-height:160px;display:flex;align-items:center;justify-content:center;" +
        "cursor:pointer;border:1px solid currentColor;border-radius:12px;" +
        "background:rgba(128,128,128,.08);touch-action:manipulation;user-select:none",
    );
    const score = doc.createElement("div");
    score.id = "game-score";
    score.className = "game-score";
    score.setAttribute("aria-live", "polite");
    score.setAttribute("style", "font-size:2.5rem;font-weight:700;margin:.5rem 0");
    score.textContent = "0";
    const restart = doc.createElement("button");
    restart.id = "game-restart";
    restart.className = "btn btn-outline btn-sm";
    restart.setAttribute("type", "button");
    restart.textContent = t("pp.play.restart");
    const edit = doc.createElement("button");
    edit.id = "edit-design";
    edit.className = "btn btn-outline btn-sm";
    edit.setAttribute("type", "button");
    edit.textContent = t("pp.editDesign");
    edit.addEventListener("click", () => backToEdit());

    container.append(heading, hint, surface, score, restart, edit);
    section.append(container);
    doc.querySelector("main").append(section);
    playArea = section;
    return section;
  }

  function mountBaseline(spec) {
    if (mountedGame) return;
    const generated = generate.generatePackage(spec);
    if (!generated || !generated.ok) return;
    const mechanic = (generated.package.manifest && generated.package.manifest.mechanic) || "tap";
    ensurePlayArea(mechanic);
    mountedGame = generated.package.engine.mount(doc, win, {
      tap: t("pp.play.tap"),
      moves: t("pp.play.moves"),
      solved: t("pp.play.solved"),
      lines: t("pp.play.lines"),
      over: t("pp.play.over"),
    }) || { stop() {} };
    if (playArea && playArea.scrollIntoView) playArea.scrollIntoView({ behavior: "smooth" });
  }

  /** Stop the current game (if any) and remove its play area; the next confirm mounts a fresh one. */
  function unmountGame() {
    if (mountedGame && typeof mountedGame.stop === "function") mountedGame.stop();
    mountedGame = null;
    if (playArea) {
      if (playArea.parentNode && playArea.parentNode.removeChild) playArea.parentNode.removeChild(playArea);
      else if (playArea.remove) playArea.remove();
      playArea = null;
    }
  }

  /** The first field still not green (null when the design is complete). */
  function nextRemaining() {
    const rm = fields.roadmap(session.spec);
    const field = schema.FIELD_KEYS.find((entry) => rm.fields[entry.key].status !== fields.GREEN);
    return field ? field.key : null;
  }

  /**
   * Back to editing after a generated game: the stale game is removed, the loop returns to "wait",
   * and the checklist is clickable again. Fix a field (or talk to Spark), then confirm to regenerate.
   */
  function backToEdit({ silent } = {}) {
    if (busy) return;
    unmountGame();
    session = { ...session, phase: "wait", confirmed: false, draft: true, lastNudge: nextRemaining() };
    renderRoadmap();
    if (!silent) {
      sayKey("pp.backToEdit");
      if (input.focus) input.focus();
    }
  }

  /**
   * Generation: the confirmed design → a game package. The live endpoint (D25) returns the
   * baseline's data; on any failure the page degrades to the local deterministic generator — the
   * same withFallback pattern as the model (D23), so a generation that cannot run never blocks a
   * confirmed design. Both paths return { ok, manifest, ui } or { ok:false, reason }.
   */
  async function generateGame(spec) {
    try {
      const response = await fetch("/api/design/generate", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ spec }),
      });
      if (!response.ok) throw new Error(`generate ${response.status}`);
      return await response.json();
    } catch {
      const local = generate.generatePackage(spec);
      return local.ok
        ? { ok: true, kind: local.kind, manifest: local.package.manifest, ui: local.package.ui }
        : { ok: false, reason: local.reason };
    }
  }

  function renderGenerated(result) {
    if (!result || !result.ok) {
      sayKey("pp.couldntGenerate");
      return;
    }
    const manifest = result.manifest || {};
    const mechanic = manifest.mechanic || "tap";
    sayKey(mechanic !== "tap" ? "pp.generatedPlayable" : "pp.generatedBaseline", {
      name: manifest.name || "your game",
      runtime: manifest.runtime || "browser-1",
    });
    mountBaseline(session.spec);
    // The confirm button is disabled while a game is mounted (edit the design to change it).
    renderRoadmap();
  }

  // ---- the conversation ----

  /**
   * PoC tracing (D42): the design JSON is printed to the console so a demo can show exactly what the
   * agent produced and what the validators/ledger/review make of it. It is unconditional on purpose —
   * this is a proof of concept, and a debug flag nobody remembers to add never helps — but it is one
   * line per event, never a stream, and a console that cannot print never breaks the page.
   */
  function trace(label, payload) {
    if (!win.console || typeof win.console.log !== "function") return;
    try {
      win.console.log(`[promptplay] ${label}`, payload);
    } catch {
      // a broken console is not a broken page
    }
  }

  /**
   * One user turn: the message is echoed, the provider turns it into field updates + a reply, and
   * the loop decides every status. The language is detected from the message (a Chinese message in
   * an English page is answered in Chinese); the last 12 lines travel with the request as context.
   */
  async function sendMessage() {
    const message = input.value.trim();
    if (!message || busy) return;
    // A message after a generated game is the user going back to fix it: remove the stale game first.
    if (mountedGame) backToEdit({ silent: true });
    input.value = "";
    say({ role: "user", text: message });
    busy = true;
    renderRoadmap();
    showTyping();
    try {
      const detected = phrases ? phrases.detect(message, lang()) : lang();
      session = { ...session, detected, language: phrases ? phrases.locale(detected) : detected };
      session = { ...session, history: history.slice(-12), remaining: remainingFields(), review: currentFindings };
      const result = await provider.turn(session.spec, message, session);
      hideTyping();
      await applyTurn(result);
      announceReview();
      trace("turn", {
        message,
        updates: result && result.updates,
        reply: result && result.reply,
        spec: session.spec,
        ledger: session.ledger,
        review: currentFindings,
      });
    } catch {
      // withFallback already degrades a dead model; this only covers a page-level bug.
      hideTyping();
      sayKey("pp.turnFailed");
    } finally {
      busy = false;
      renderRoadmap();
      if (input.focus) input.focus();
    }
  }

  /**
   * The action a blocker gets in the chat (D45): a deterministic repair where the page knows one, the
   * field's default when it has one ("Spark decides", still the user's decision — D37), or the row's
   * own editor otherwise. Every blocker gets one, so a stuck design always has a way forward.
   */
  function blockerAction(blocker) {
    const issues = persona.feasibilityIssues ? persona.feasibilityIssues(session.spec) : [];
    const issue = blocker.key === "feasibility"
      ? issues[0]
      : issues.find((entry) => entry.field === blocker.key);
    const target = issue ? issue.field : blocker.key;
    const label = fieldLabel(target);
    if (issue && issue.fix && ISSUE_FIX_KEYS[issue.code]) {
      return { key: ISSUE_FIX_KEYS[issue.code], params: { field: label }, run: () => applyReviewFix(issue.fix) };
    }
    // A yellow field already holds the user's words: never replace them with a default. Ask them to
    // finish it in the row's own editor; only wrong (red) content is reset by a default.
    if (blocker.status !== "yellow" && llm.DEFAULT_UPDATES[target]) {
      return { key: "pp.check.letSparkDecide", params: { field: label }, run: () => applyDefault(target) };
    }
    return { key: "pp.check.editRow", params: { field: label }, run: () => openRowEditor(target) };
  }

  /** Open a checklist row's inline editor, scrolling to it (the fix for a field with no default). */
  function openRowEditor(key) {
    if (busy) return;
    const index = schema.FIELD_KEYS.findIndex((entry) => entry.key === key);
    if (index === -1) return;
    renderRoadmap();
    const row = roadmapEl.children[index];
    if (!row) return;
    if (row.scrollIntoView) row.scrollIntoView({ behavior: "smooth", block: "nearest" });
    startEdit(key, row);
  }

  /**
   * One chat line for a feasibility issue, with its own action (D45): the known default, the field's
   * own default, or its editor. A design can have more than one ("swipe plus custom sound"), so each
   * issue is reported and repaired on its own.
   */
  function sayFeasibilityIssue(issue) {
    const label = fieldLabel(issue.field);
    const text = fill(t(`pp.review.feasibility.${issue.code}`), issue);
    if (issue.fix && ISSUE_FIX_KEYS[issue.code]) {
      say({
        role: "spark", kind: "spark", text,
        action: { key: ISSUE_FIX_KEYS[issue.code], params: { field: label }, run: () => applyReviewFix(issue.fix) },
      });
      return;
    }
    if (llm.DEFAULT_UPDATES[issue.field]) {
      say({
        role: "spark", kind: "spark", text,
        action: { key: "pp.check.letSparkDecide", params: { field: label }, run: () => applyDefault(issue.field) },
      });
      return;
    }
    say({
      role: "spark", kind: "spark", text,
      action: { key: "pp.check.editRow", params: { field: label }, run: () => openRowEditor(issue.field) },
    });
  }

  /**
   * Report what stops the design from being built, with at least one action per blocker (D45): the
   * localised review text when the rubric has one, and otherwise the validator's reason.
   */
  function reportBlockers(rm) {
    const blockers = rm.blockers;
    sayKey("pp.check.blocked", {
      count: blockers.length,
      fields: fieldList(blockers.map((blocker) => blocker.key)),
    });
    for (const blocker of blockers) {
      if (blocker.key === "feasibility") {
        const issues = persona.feasibilityIssues ? persona.feasibilityIssues(session.spec) : [];
        if (issues.length > 0) {
          for (const issue of issues) sayFeasibilityIssue(issue);
          continue;
        }
      }
      const label = fieldLabel(blocker.key);
      say({
        role: "spark", kind: "spark", source: "i18n", key: "pp.check.blocker",
        params: { field: label, reason: blocker.reason },
        action: blockerAction(blocker),
      });
    }
  }

  /**
   * The confirm gate as a self-check (D45). A press does not just try to advance the FSM — it reviews
   * the design and says, in the chat, what is not buildable yet and which values are still Spark's
   * suggestion. Every blocker comes with an action, so a design can never be stuck with a grey button
   * and no explanation. Only an unchanged, fully green design whose gate decisions are the user's own
   * proceeds to review + generation; a second press after the proposal report is the user saying
   * "yes, those are mine".
   */
  async function confirmDesign() {
    if (busy || confirming || mountedGame) return;
    confirming = true;
    busy = true;
    renderRoadmap();
    try {
      const rm = fields.roadmap(session.spec);
      if (!rm.isComplete) {
        reportBlockers(rm);
        trace("confirm-blocked", { blockers: rm.blockers, spec: session.spec });
        return;
      }
      const pending = ledger.proposedKeys(session.ledger, rm);
      if (pending.length > 0) {
        if (!confirmKeepPending()) {
          confirmReport = { fingerprint: designFingerprint(), proposals: pending };
          sayKey("pp.check.proposals", { count: pending.length, fields: fieldList(pending) });
          trace("confirm-proposals", { fields: pending, spec: session.spec, ledger: session.ledger });
          return;
        }
        // The fingerprint is unchanged, so this press is the answer to the report above.
        const accepted = loop.step(session, { type: "accept", keys: pending });
        session = accepted.session;
        confirmReport = null;
        renderRoadmap();
        trace("accept", { fields: pending, spec: session.spec, ledger: session.ledger });
      }
      const confirmed = loop.step(session, { type: "confirm" });
      session = confirmed.session;
      renderRoadmap();
      if (session.phase !== "review") {
        await renderResponse(confirmed.response);
        return;
      }
      const reviewed = loop.step(session, { type: "review" });
      session = reviewed.session;
      renderRoadmap();
      if (!loop.isConcluded(session)) {
        await renderResponse(reviewed.response);
        return;
      }
      scheduleSave();
      if (currentFindings.length > 0) sayKey("pp.check.review", { count: currentFindings.length });
      sayKey("pp.confirmGenerating");
      const generated = await generateGame(session.spec);
      // The generated package's data (the engine is code, so it is not in this JSON — D25).
      trace("generate", {
        spec: session.spec,
        ledger: session.ledger,
        ok: Boolean(generated && generated.ok),
        kind: generated && generated.kind,
        manifest: generated && generated.manifest,
        ui: generated && generated.ui,
      });
      renderGenerated(generated);
    } finally {
      confirming = false;
      busy = false;
      renderRoadmap();
    }
  }

  /** Apply one field's deterministic default — the "Spark decides" tap, scoped to a field (D45). */
  async function applyDefault(key) {
    if (busy || !key) return;
    const updates = provider.defaultFor(key);
    if (!updates || Object.keys(updates).length === 0) return;
    say({ role: "user", text: t("pp.sparkDecides") });
    busy = true;
    renderRoadmap();
    showTyping();
    try {
      const reply = phrases ? phrases.text(session.language || lang(), "default", { fieldKey: key }) : "";
      hideTyping();
      // "Spark decides" is the user delegating a choice, so the value is theirs (D37).
      await applyTurn({ updates, reply, source: "default" });
    } finally {
      busy = false;
      renderRoadmap();
    }
  }

  /**
   * Save the draft and end this sitting. The design is already saved on every turn (D38), so this
   * only makes the hand-off explicit — and the "draft saved" line it produces is true.
   */
  async function saveAndFinish() {
    if (busy) return;
    busy = true;
    renderRoadmap();
    try {
      // Only claim a saved draft when the server actually has it.
      const saved = await saveNow();
      const { session: next, response } = loop.step(session, { type: "conclude" });
      session = next;
      renderRoadmap();
      if (saved) await renderResponse(response);
      else sayKey("pp.saveFailed");
    } finally {
      busy = false;
      renderRoadmap();
    }
  }

  /** "Spark decides": apply the first remaining field's default — a deterministic tap, no model call. */
  async function sparkDecides() {
    if (busy) return;
    const target = nextDefaultTarget();
    if (!target) {
      sayPhrase("noIdea");
      return;
    }
    await applyDefault(target);
  }

  // ── persistence (D38) ───────────────────────────────────────────────────────────────────────────
  // The design used to live only in this page's memory: a refresh threw it away, and the "draft
  // saved" line was a claim with nothing behind it. It is now saved on the server (one draft per
  // signed-in user) after every turn, debounced — and restored on load, so a design survives a
  // refresh, a tab close and a different device.

  let saveTimer = null;
  let saveChain = Promise.resolve();

  /** What is persisted: the design, who decided what, and where the conversation had got to. */
  function snapshot() {
    return {
      spec: session.spec,
      ledger: session.ledger,
      phase: session.phase,
      language: session.language || lang(),
    };
  }

  /** Debounced save: a burst of edits becomes one request, and a failure is silent (offline-first). */
  function scheduleSave() {
    if (saveTimer) win.clearTimeout(saveTimer);
    saveTimer = win.setTimeout(() => {
      saveTimer = null;
      saveNow();
    }, 600);
  }

  /** Saves are serialised so two PUTs can never land out of order. */
  function saveNow() {
    saveChain = saveChain
      .then(() => fetch("/api/design/session", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(snapshot()),
      }))
      .then((response) => response && response.ok)
      .catch(() => false);
    return saveChain;
  }

  /** The saved draft for this user, or null (a guest, nothing saved, or the endpoint is down). */
  async function restore() {
    try {
      const response = await fetch("/api/design/session", { credentials: "same-origin" });
      if (!response || !response.ok) return null;
      const body = await response.json();
      const design = body && body.design;
      // A draft that does not match the contract is ignored rather than trusted: the validators and
      // the loop would reject it anyway, and a half-restored session is worse than a fresh one.
      if (!design || typeof design !== "object") return null;
      if (!schema.validateShape(design.spec).ok) return null;
      return design;
    } catch {
      return null;
    }
  }

  sendBtn.addEventListener("click", sendMessage);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") sendMessage();
  });
  decidesBtn.addEventListener("click", sparkDecides);
  confirmBtn.addEventListener("click", confirmDesign);
  if (saveBtn) saveBtn.addEventListener("click", saveAndFinish);
  if (modeEl) modeEl.addEventListener("click", () => upgrade());

  async function init() {
    try {
      // Restore before the greeting: a returning user should see their design, not an empty list.
      const restored = await restore();
      if (restored) {
        session = loop.createSession({
          spec: restored.spec,
          ledger: restored.ledger,
          language: restored.language || lang(),
          greeting: t("pp.greeting"),
        });
      }
      const { session: greeted, response } = loop.step(session, { type: "greet" });
      session = greeted;
      renderRoadmap();
      await renderResponse(response);
      if (restored) sayKey("pp.restored");
      // A restored design can already have findings; say so once, next to the list.
      announceReview();
      trace("ready", { spec: session.spec, ledger: session.ledger, restored: Boolean(restored), review: currentFindings });
      // The checklist and the chat are rendered dynamically (after i18n.applyLanguage ran), so a
      // language switch must re-render both: watch <html lang> and redraw.
      if (win.MutationObserver) {
        new win.MutationObserver(() => {
          const next = phrases ? phrases.locale(lang()) : lang();
          session = { ...session, language: next };
          // Local phrasing follows the page language; the model's own words and the user's are kept.
          for (const entry of history) if (entry.source === "phrases") entry.lang = next;
          renderRoadmap();
          renderChat();
          if (modeKey) setMode(modeEl && modeEl.dataset.mode ? modeEl.dataset.mode : "local", modeKey);
        }).observe(doc.documentElement, { attributes: true, attributeFilter: ["lang"] });
      }
      await upgrade();
    } catch (error) {
      // A page regression must not take the design page down: log it, keep the checklist usable.
      if (win.console && win.console.warn) win.console.warn("promptplay design", error);
    }
  }

  init();
})();
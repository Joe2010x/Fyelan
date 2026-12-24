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
  const decisions = win.FyelanPromptPlayDecisions;
  const codeview = win.FyelanPromptPlayCodeview;
  const knowledge = win.FyelanPromptPlayKnowledge;
  const brief = win.FyelanPromptPlayBrief;
  const i18n = win.FyelanI18n;
  // The one sandbox document (D51), shared with the public game page (`scripts/game-frame.js`).
  const gameFrame = win.FyelanGameFrame;
  if (!schema || !fields || !loop || !ledger || !planner || !review || !persona || !llm || !decisions || !codeview || !brief || !gameFrame) return;

  const chatLog = doc.getElementById("chat-log");
  const roadmapEl = doc.getElementById("roadmap");
  const progressEl = doc.getElementById("roadmap-progress");
  const reviewEl = doc.getElementById("design-review");
  const reviewHeading = doc.getElementById("design-review-heading");
  const confirmBtn = doc.getElementById("confirm");
  const saveBtn = doc.getElementById("save-draft");
  const resetBtn = doc.getElementById("reset-design");
  const input = doc.getElementById("user-input");
  const sendBtn = doc.getElementById("send");
  const decidesBtn = doc.getElementById("spark-decides");
  const modeEl = doc.getElementById("design-mode");

  // The Studio shell (D54): the project list, the conversation and the canvas are three columns.
  // Every reference is optional so the same script still runs on a page that only has the old
  // two-panel markup (and in the fake DOM the page tests build).
  const previewBody = doc.getElementById("studio-preview-body");
  const codeBody = doc.getElementById("studio-code-body");
  const previewEmpty = doc.getElementById("studio-preview-empty");
  const codeEmpty = doc.getElementById("studio-code-empty");
  const panes = {
    preview: doc.getElementById("studio-preview-pane"),
    design: doc.getElementById("studio-design-pane"),
    code: doc.getElementById("studio-code-pane"),
  };
  const tabs = {
    preview: doc.getElementById("studio-tab-preview"),
    design: doc.getElementById("studio-tab-design"),
    code: doc.getElementById("studio-tab-code"),
  };
  const designCountEl = doc.getElementById("studio-design-count");
  const codeCountEl = doc.getElementById("studio-code-count");
  const titleEl = doc.getElementById("studio-title");
  const titleEditEl = doc.getElementById("studio-title-edit");
  const renameBtn = doc.getElementById("studio-rename");
  const saveStateEl = doc.getElementById("studio-save-state");
  const buildBtn = doc.getElementById("studio-build");
  const buildEmptyBtn = doc.getElementById("studio-build-empty");
  const projectsEl = doc.getElementById("studio-projects");
  const projectsEmptyEl = doc.getElementById("studio-projects-empty");
  const projectSearch = doc.getElementById("studio-search");
  const newProjectBtn = doc.getElementById("studio-new");
  const ideasEl = doc.getElementById("studio-ideas");
  const ideasSection = doc.getElementById("studio-ideas-section");
  const gateEl = doc.getElementById("studio-gate");
  const shellEl = doc.getElementById("studio-shell");
  const sidebarEl = doc.getElementById("studio-sidebar");
  const sidebarToggle = doc.getElementById("studio-sidebar-toggle");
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

  /** The element's CSS max-height in pixels when the browser reports it, else the given fallback. */
  function maxHeightOf(node, fallback) {
    if (typeof win.getComputedStyle === "function") {
      try {
        const value = parseFloat(win.getComputedStyle(node).maxHeight);
        if (Number.isFinite(value) && value > 0) return value;
      } catch {
        // a computed style that throws is not a broken textarea
      }
    }
    return fallback;
  }

  /**
   * Grow a textarea to its content, up to its CSS max-height (D46, D56).
   *
   * The box used to shrink by a couple of pixels on every keystroke: the old version read
   * `scrollHeight` *before* resetting the height, and with `box-sizing: border-box` the measured
   * value (content + padding, no border) was written back as the full height — so each keystroke
   * made the box two pixels shorter and the layout flickered. The height is now reset first, the
   * border is added, and an unchanged value is not written at all. A page test's fake DOM has no
   * layout (no numeric scrollHeight), so that case is a no-op rather than a crash.
   */
  function autoGrow(node, max = 160) {
    if (!node || !node.style) return;
    if (typeof node.scrollHeight !== "number") return;
    node.style.height = "auto";
    const scroll = node.scrollHeight;
    if (!Number.isFinite(scroll)) return;
    // scrollHeight is content + padding; border-box height also includes the border (1px + 1px).
    const border = typeof node.offsetHeight === "number" && typeof node.clientHeight === "number"
      ? Math.max(0, node.offsetHeight - node.clientHeight)
      : 2;
    const limit = maxHeightOf(node, max);
    const next = Math.min(Math.max(scroll + border, 36), limit);
    const value = `${next}px`;
    if (node.style.height !== value) node.style.height = value;
  }

  // ── the canvas shell (D54) ────────────────────────────────────────────────────────────────────
  // Three panes, one visible at a time: Preview (the sandboxed game), Design (the checklist and the
  // review) and Code (the read-only listing). Buttons and panes are addressed by id, not by a
  // selector, so the page test's minimal fake DOM can drive them as well.
  const TAB_KEYS = ["preview", "design", "code"];

  /** Show one canvas tab. Unknown names fall back to Preview rather than hiding every pane. */
  function setTab(name) {
    const active = TAB_KEYS.includes(name) ? name : "preview";
    for (const key of TAB_KEYS) {
      const tab = tabs[key];
      const pane = panes[key];
      if (tab) {
        tab.setAttribute("aria-selected", String(key === active));
        tab.className = `studio-tab${key === active ? " is-active" : ""}`;
      }
      if (pane) pane.hidden = key !== active;
    }
  }

  /** The top-bar save indicator: "Saving…", "Saved" or "Couldn't save". */
  function setSaveState(state) {
    if (!saveStateEl) return;
    const keys = { saving: "studio.save.saving", saved: "studio.save.saved", failed: "studio.save.failed" };
    saveStateEl.dataset.state = state;
    saveStateEl.textContent = t(keys[state] || "studio.save.saved");
  }

  /** The project's name in the canvas head: the user's title, else the design's name. */
  function syncTitle() {
    if (!titleEl) return;
    const name = projectTitleValue || (session.spec && session.spec.name) || "";
    titleEl.textContent = name || t("studio.untitled");
    if (doc.title) doc.title = `${name || t("studio.untitled")} — ${t("studio.title")}`;
  }

  /** A note restored from a draft, kept to the same shape the server stores (D46). */
  function cleanNotes(value) {
    if (!Array.isArray(value)) return [];
    return value
      .filter((note) => note
        && codeview.NOTE_FILES.includes(note.file)
        && Number.isInteger(note.line)
        && note.line > 0
        && typeof note.text === "string"
        && note.text.trim() !== "")
      .slice(0, 50)
      .map((note) => ({
        file: note.file,
        line: note.line,
        text: String(note.text).slice(0, 500),
        snippet: typeof note.snippet === "string" ? note.snippet.slice(0, 200) : "",
      }));
  }

  // The chat history is the single source the DOM is rendered from: a language switch re-renders it,
  // so lines the page itself produced follow the new language (model text is kept as written).
  const history = [];
  let busy = false;
  let confirming = false;
  let typing = false;
  // The reset is a two-step button (D46): the first click arms it for a few seconds, the second
  // clears the whole design. No native confirm() — it cannot be styled and the tests cannot drive it.
  let resetArmed = false;
  let resetTimer = null;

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

  // The generated-code review (D46): notes the user left on a line of the last generated engine, the
  // selected file, and the line being edited. `codeSource` survives unmounting the game, so a bug
  // report sent after generation can still open the listing it is about.
  let codeNotes = [];
  let codeFile = "engine.js";
  let codeEditing = null;
  let codeSource = null;
  let codePanel = null;

  // Build trace & history (D57): what each build was asked and what the model thought. The history
  // arrives from the owner-only list endpoint; a trace the compile response already carried is
  // reused instead of fetched again.
  let buildHistory = [];
  let traceByBuild = {};
  let traceOpen = null;

  // ── Studio projects (D54) ─────────────────────────────────────────────────────────────────────
  // The sidebar's list, the project that is open, and whether the project API answered. When it did
  // not (an older deployment, or the page test's fake fetch), the page falls back to the single-draft
  // endpoint so the workspace never becomes unusable while the backend catches up.
  let projects = [];
  let currentDesignId = null;
  let projectTitleValue = null;
  let projectApi = false;
  let deleteArmedId = null;
  let deleteTimer = null;

  function entryText(entry) {
    if (entry.source === "phrases" && phrases) return phrases.text(entry.lang || lang(), entry.key, entry.params || {});
    if (entry.source === "i18n") return fill(t(entry.key), entry.params || {});
    return entry.text;
  }

  function buildLine(entry) {
    if (entry && entry.kind === "decisions") return buildDecisionCard(entry);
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

  // ── pending decisions as clickable choices (D56) ────────────────────────────────────────────────
  // The confirm self-check and the review used to arrive as prose ("2 decisions are still my
  // suggestion", "5 design points worth a look") while the actual choices lived in the Design tab.
  // The card renders the same deterministic facts (promptplay/decisions.js) as tickable rows: accept
  // one, hand it to Spark (the suggestion is written on the button), edit the row, or answer in the
  // chat. Nothing bypasses the ledger: a click is the same loop event the page already uses, with
  // source "user", so the validators and the confirm gate stay the only authority (D37/D45).

  let decisionEntry = null;
  let deciding = false;

  /** The current pending decisions: gate proposals, open brief items and the review findings. */
  function collectPending() {
    if (!decisions) return { items: [], counts: { confirm: 0, review: 0, total: 0 } };
    return decisions.pending({
      spec: session.spec,
      ledger: session.ledger,
      findings: currentFindings,
      repairOf,
    });
  }

  /** The item's main line in the page language ("Concept: …", "Assumption: …", a finding's text). */
  function decisionText(item) {
    if (item.kind === "proposal") return `${fieldLabel(item.field)}: ${item.text}`;
    if (item.kind === "review") return fill(t(item.labelKey), item.labelParams || {});
    return `${t(`pp.decide.kind.${item.kind}`)}: ${item.text}`;
  }

  /** What Spark will pick: the value / note itself, or the finding's deterministic repair. */
  function decisionSuggestion(item) {
    if (item.kind === "review") {
      return item.suggestionKey ? fill(t(item.suggestionKey), item.suggestionParams || {}) : "";
    }
    return item.suggestion || "";
  }

  /** One row: a checkbox (accept), and one button per remaining option (Spark decides, edit, answer). */
  function buildDecisionCard(entry) {
    const card = doc.createElement("div");
    card.className = "chat-line chat-decisions";
    card.setAttribute("role", "group");
    card.title = t("pp.decide.hint");

    const head = doc.createElement("p");
    head.className = "decide-head";
    const counts = entry.counts || { confirm: 0, review: 0 };
    head.textContent = fill(t("pp.decide.title"), { confirm: counts.confirm, review: counts.review });
    card.append(head);

    const list = doc.createElement("ul");
    list.className = "decide-list";
    for (const item of entry.items || []) {
      const row = doc.createElement("li");
      row.className = `decide-item decide-${item.kind}`;
      row.dataset.item = item.id;
      const text = decisionText(item);
      const box = doc.createElement("button");
      box.type = "button";
      box.className = "decide-box";
      box.setAttribute("role", "checkbox");
      box.setAttribute("aria-checked", "false");
      box.setAttribute("aria-label", fill(t("pp.decide.checkbox"), { text }));
      box.textContent = "☐";
      box.addEventListener("click", () => chooseDecision(item, "accept"));
      const label = doc.createElement("span");
      label.className = "decide-text";
      label.textContent = text;
      row.append(box, label);
      const suggestion = decisionSuggestion(item);
      for (const option of item.options || []) {
        if (option.id === "accept") continue; // the checkbox is the accept control
        const button = doc.createElement("button");
        button.type = "button";
        button.className = `btn btn-outline btn-sm decide-option decide-${option.id}`;
        button.dataset.option = option.id;
        button.textContent = fill(t(option.labelKey), { suggestion });
        button.addEventListener("click", () => chooseDecision(item, option.id));
        row.append(button);
      }
      list.append(row);
    }
    card.append(list);

    const actions = doc.createElement("div");
    actions.className = "decide-actions";
    for (const { id, key } of [
      { id: "accept", key: "pp.decide.acceptAll" },
      { id: "spark", key: "pp.decide.sparkAll" },
    ]) {
      const button = doc.createElement("button");
      button.type = "button";
      button.className = `btn btn-outline btn-sm decide-all decide-all-${id}`;
      button.textContent = t(key);
      button.addEventListener("click", () => chooseAllDecisions(id));
      actions.append(button);
    }
    card.append(actions);
    return card;
  }

  /**
   * Show (or refresh) the decision card. One card at a time: the same entry is reused while the
   * pending list changes, and it leaves the chat once nothing is left to decide.
   */
  function showDecisions({ announce = false } = {}) {
    const pending = collectPending();
    if (pending.items.length === 0) {
      if (decisionEntry) {
        const index = history.indexOf(decisionEntry);
        if (index !== -1) history.splice(index, 1);
        decisionEntry = null;
        renderChat();
      }
      if (announce) sayKey("pp.decide.none");
      return;
    }
    if (!decisionEntry || history.indexOf(decisionEntry) === -1) {
      decisionEntry = { role: "spark", kind: "decisions", items: pending.items, counts: pending.counts };
      say(decisionEntry);
      return;
    }
    decisionEntry.items = pending.items;
    decisionEntry.counts = pending.counts;
    renderChat();
  }

  /** One clicked choice. Edit/answer are page-local; everything else is the loop's own event. */
  async function chooseDecision(item, optionId) {
    if (busy || deciding || !item) return;
    if (optionId === "edit") {
      if (item.editField) openRowEditor(item.editField);
      else setTab("design");
      return;
    }
    if (optionId === "answer") {
      if (input && input.focus) input.focus();
      return;
    }
    const event = decisions.apply({ spec: session.spec, item, optionId });
    if (!event) return;
    deciding = true;
    busy = true;
    renderRoadmap();
    try {
      const result = loop.step(session, event);
      session = result.session;
      trace("decision", { item: item.id, option: optionId, spec: session.spec, ledger: session.ledger });
      if (result.response && result.response.type === "confirm-offer") {
        // Accepting the last proposal lands in "confirm" — say so, as the accept button always did.
        await renderResponse(result.response);
      }
      renderRoadmap();
      scheduleSave();
      showDecisions({ announce: true });
    } finally {
      busy = false;
      deciding = false;
      renderRoadmap();
    }
  }

  /** "Accept all" / "Let Spark decide all": apply every item that offers the option, one by one. */
  async function chooseAllDecisions(optionId) {
    if (busy || deciding) return;
    deciding = true;
    busy = true;
    renderRoadmap();
    try {
      let applied = 0;
      for (const item of collectPending().items) {
        if (!Array.isArray(item.options) || !item.options.some((option) => option.id === optionId)) continue;
        const event = decisions.apply({ spec: session.spec, item, optionId });
        if (!event) continue;
        session = loop.step(session, event).session;
        applied += 1;
      }
      if (applied === 0) return;
      trace("decision-all", { option: optionId, count: applied, spec: session.spec, ledger: session.ledger });
      renderRoadmap();
      scheduleSave();
      showDecisions({ announce: true });
    } finally {
      busy = false;
      deciding = false;
      renderRoadmap();
    }
  }

  // ── the thinking indicator & build stages (D58) ──────────────────────────────────────────────────
  // Waiting used to be a static italic line, or nothing at all during a compile. Every long wait now
  // shows a spinner and a line that names what is happening; during a compile the line follows the
  // server's stage events (`stream: true`, NDJSON).

  let typingNode = null;
  let typingLabel = null;

  /** The user-facing line for one compile stage event. */
  function stageLabel(event, fallbackKey) {
    const stage = event && event.stage;
    const attempt = (event && event.attempt) || 1;
    switch (stage) {
      case "restating": return t("pp.think.restating");
      case "restated": return t("pp.think.restated");
      case "clarify": return t("pp.think.clarify");
      case "planning": return t("pp.think.planning");
      case "planned": return t("pp.think.planned");
      case "reviewing": return t("pp.think.reviewing");
      case "reviewed": return t("pp.think.reviewed");
      case "codegen": return fill(t("pp.think.codegen"), { attempt });
      case "codegen-done": return fill(t("pp.think.codegenDone"), { attempt });
      case "validating": return fill(t("pp.think.validating"), { attempt });
      case "validated": return event.ok
        ? fill(t("pp.think.validated"), { attempt })
        : fill(t("pp.think.repair"), { attempt });
      case "done": return t("pp.think.done");
      default: return fallbackKey ? t(fallbackKey) : t("pp.thinking");
    }
  }

  function setTypingLabel(label) {
    if (!typing || !typingLabel) return;
    const next = label || t("pp.thinking");
    if (typingLabel.textContent !== next) typingLabel.textContent = next;
  }

  function showTyping(label) {
    if (typing) {
      setTypingLabel(label);
      return;
    }
    typing = true;
    const node = doc.createElement("p");
    node.className = "chat-line chat-spark chat-typing";
    node.setAttribute("role", "status");
    node.setAttribute("aria-live", "polite");
    const spinner = doc.createElement("span");
    spinner.className = "typing-spinner";
    spinner.setAttribute("aria-hidden", "true");
    spinner.textContent = "✦";
    const text = doc.createElement("span");
    text.className = "typing-label";
    text.textContent = label || t("pp.thinking");
    node.append(spinner, text);
    chatLog.append(node);
    chatLog.scrollTop = chatLog.scrollHeight;
    typingNode = node;
    typingLabel = text;
  }

  function hideTyping() {
    if (typingNode && typingNode.parentNode && typingNode.parentNode.removeChild) {
      typingNode.parentNode.removeChild(typingNode);
    }
    typingNode = null;
    typingLabel = null;
    if (!typing) return;
    typing = false;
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
    // The design brief's open items join the review (D55): assumptions the agent inferred, remarks
    // from the build step and open questions — advice like every other finding, never a blocker.
    const briefFindings = brief && typeof brief.findings === "function" ? brief.findings(spec) : [];
    const findings = base.findings.concat(briefFindings).concat(issues.map((issue) => ({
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
    if (currentFindings.length > 0) {
      sayKey("pp.review.attention", { count: currentFindings.length });
      // The attention line names a count; the card underneath is where the choices actually are.
      showDecisions();
    }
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
    if (designCountEl) designCountEl.textContent = `${rm.counts.green}/${schema.FIELD_KEYS.length}`;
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
    if (buildBtn) {
      buildBtn.disabled = confirmBtn.disabled;
      buildBtn.textContent = t(
        confirmKeepPending()
          ? "pp.confirmKeep"
          : (codeSource ? "studio.preview.rebuild" : "studio.build"),
      );
      buildBtn.title = t("pp.confirmHint");
    }
    if (resetBtn) {
      resetBtn.textContent = t(resetArmed ? "pp.resetConfirm" : "pp.reset");
      resetBtn.title = t("pp.resetHint");
      resetBtn.disabled = busy;
    }
    currentFindings = renderReview();
    syncTitle();
    // Keep an already-open decision card current: accepting one row changes what is still pending.
    if (decisionEntry && history.indexOf(decisionEntry) !== -1) showDecisions();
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
    // A field that holds prose or JSON is a textarea (D46): wrapping and auto-growing. A number
    // stays a number input, and the goal's three numbers stay beside the sentence.
    const input = doc.createElement(field.valueType === "number" ? "input" : "textarea");
    input.className = "roadmap-edit-input";
    if (input.tagName === "INPUT") input.type = "number";
    if (input.tagName === "TEXTAREA") {
      input.rows = 1;
      input.addEventListener("input", () => autoGrow(input, 240));
    }
    input.value = editorText(field);
    input.setAttribute("aria-label", t(field.i18n));
    if (input.tagName === "TEXTAREA") autoGrow(input, 240);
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
  async function applyTurn(result, message = "") {
    const updates = Object.assign({}, (result && result.updates) || {});
    // The brief channels (D55): assumptions the agent inferred, remarks that fit no field, and the
    // user's own words. They are written to `spec.brief.*` — never into a checklist field, so they
    // cannot turn a field green or skip the ledger's confirm gate; the confirm self-check asks about
    // them instead. `brief.assumptions` / `brief.remarks` merge into the existing lists.
    const current = (session.spec && session.spec.brief) || brief.empty();
    const assumptions = brief.normalizeAssumptions(result && result.assumptions);
    if (assumptions.length > 0) {
      updates["brief.assumptions"] = brief.mergeAssumptions(current.assumptions, assumptions);
    }
    const remarks = brief.normalizeRemarks(result && result.remarks);
    if (remarks.length > 0) {
      updates["brief.remarks"] = brief.mergeRemarks(current.remarks, remarks);
    }
    const messageText = typeof message === "string" ? message.trim() : "";
    if (messageText) {
      const quotes = brief.appendQuote(current.quotes, messageText);
      if (quotes.length > 0) updates["brief.quotes"] = quotes;
    }
    const { session: next, response } = loop.step(session, {
      type: "utterance",
      updates,
      // Provenance: the endpoint says which values it filled from a catalogue preset, so the ledger
      // can keep them as proposals rather than as the user's decisions (D37). `source` is the
      // fallback for callers that wrote the values themselves (an inline edit, "Spark decides").
      sources: result && result.sources,
      source: result && result.source,
    });
    session = next;
    // The build step's questions were handed to the voice for this answer; they are consumed now.
    if (messageText && result && typeof result.reply === "string" && result.reply.trim() && session.pendingQuestions) {
      session = { ...session, pendingQuestions: [] };
    }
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
      // A bug report about the mounted game gets the honest path: open the generated code and let
      // the user point at the line (D46). The model cannot change engine code (D34).
      offerCodeReview(result, message);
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
    offerCodeReview(result, message);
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
  // The shared frame handle (D51/D62): created through FyelanGameFrame.create so the init message
  // carries the ui kit; see ensurePlayArea.
  let frameHandle = null;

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

  /**
   * The sandboxed frame (D51) lives in `scripts/game-frame.js`, shared with the public game page:
   * one srcdoc, one CSP. The Studio keeps its own postMessage glue because its play area also owns
   * the publish panel and the preview status line.
   */

  function postToFrame(message) {
    const frame = playArea && doc.getElementById("generated-frame");
    const target = frame && frame.contentWindow;
    if (target && typeof target.postMessage === "function") target.postMessage(message, "*");
  }

  function playLabels() {
    return gameFrame.labels(t);
  }

  function onFrameMessage(event) {
    const frame = playArea && doc.getElementById("generated-frame");
    if (!frame || !frame.contentWindow || event.source !== frame.contentWindow) return;
    const data = (event && event.data) || {};
    const status = doc.getElementById("generated-status");
    if (data.type === "ready") {
      if (status) status.textContent = t("pp.play.ready");
    } else if (data.type === "error") {
      if (status) status.textContent = t("pp.play.frameError");
      trace("frame-error", { message: data.message });
    }
  }

  function ensurePlayArea() {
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
    hint.textContent = t("pp.play.compiledHint");

    // Use the shared frame helper (D51/D62), not a hand-rolled init: it injects the ui kit with the
    // init message so `mount(doc, win, labels, ui)` receives it. A hand-rolled init here lacked
    // `kit`, so `ui.difficultyBar(...)` threw in the frame and the Preview stayed blank.
    frameHandle = gameFrame.create(doc, win, {
      id: "generated-frame",
      className: "generated-frame",
      title: t("pp.play.heading"),
      labels: playLabels(),
      // D64: the frame mirrors the page theme (`documentElement[data-theme]`) and follows toggles
      // through its own guarded MutationObserver.
      theme: gameFrame.themeOf(doc, win),
    });
    const frame = frameHandle.frame;

    const status = doc.createElement("p");
    status.id = "generated-status";
    status.className = "generated-status";
    status.setAttribute("aria-live", "polite");
    status.textContent = t("pp.play.loading");

    const edit = doc.createElement("button");
    edit.id = "edit-design";
    edit.className = "btn btn-outline btn-sm";
    edit.setAttribute("type", "button");
    edit.textContent = t("pp.editDesign");
    edit.addEventListener("click", () => backToEdit());

    const publish = doc.createElement("button");
    publish.id = "publish-game";
    publish.className = "btn btn-outline btn-sm";
    publish.setAttribute("type", "button");
    publish.textContent = t("pp.publish");
    publish.title = t("pp.publishHint");
    publish.addEventListener("click", openPublishPanel);
    const publishStatus = doc.createElement("span");
    publishStatus.id = "publish-status";
    publishStatus.className = "publish-status";
    publishStatus.setAttribute("aria-live", "polite");
    const publishPanel = buildPublishPanel();

    container.append(heading, hint, frame, status, publishPanel, publish, edit, publishStatus);
    section.append(container);
    // The Studio mounts the game in the canvas's Preview pane (D54); an older page keeps the section
    // under <main>. Either way `#generated-play` stays the one thing the tests can find.
    const host = previewBody || doc.querySelector("main");
    if (host) host.append(section);
    if (previewEmpty) previewEmpty.hidden = true;
    playArea = section;
    // The frame's load listener (registered by gameFrame.create) posts the init message; start()
    // sets the source it will send, and immediately posts when the frame has already loaded.
    frameHandle.start(codeSource ? codeSource.source : "");
    return section;
  }

  /**
   * Mount a compiled build: the source is the model's engine, validated by the sandbox; the frame
   * runs it. There is no local generation and no fallback: a build that did not compile never gets
   * here.
   */
  function mountBuild(result, spec, builtSpec) {
    if (mountedGame) return null;
    if (!result || result.ok !== true || typeof result.engineSource !== "string") return null;
    codeSource = {
      source: result.engineSource,
      manifest: result.manifest || {},
      ui: result.ui || {},
      // The listing describes the design this build was compiled from. A project reopened after
      // later edits shows the built version here, not a newer checklist that would not match.
      spec: schema.clone(builtSpec || spec),
      buildId: result.buildId || null,
      report: result.report || null,
    };
    // D57/D58: the compile response carries the prompt, the thinking and the restatement.
    if (result.trace) {
      traceByBuild[codeSource.buildId || "latest"] = {
        promptSystem: result.trace.promptSystem || null,
        promptUser: result.trace.promptUser || null,
        trace: result.trace,
      };
    }
    ensurePlayArea();
    mountedGame = { stop() { if (frameHandle) frameHandle.stop(); else postToFrame({ type: "stop" }); } };
    renderCodePanel();
    // A project's build history is listed next to the code; a legacy draft has no project row.
    if (currentDesignId) loadBuildHistory();
    // A build that just passed the sandbox opens where it can be played (D54): the canvas switches
    // to Preview, so "build it" never leaves the user looking at an empty pane.
    setTab("preview");
    if (playArea && playArea.scrollIntoView) playArea.scrollIntoView({ behavior: "smooth" });
    return "compiled";
  }

  /** Stop the current game (if any) and remove its play/code areas; the next confirm mounts fresh ones. */
  function unmountGame() {
    if (mountedGame && typeof mountedGame.stop === "function") mountedGame.stop();
    mountedGame = null;
    if (frameHandle) {
      // Stop the loop, revoke the blob URLs and remove the frame's window listener.
      try { frameHandle.destroy(); } catch { /* already gone */ }
      frameHandle = null;
    }
    removeCodePanel();
    if (playArea) {
      if (playArea.parentNode && playArea.parentNode.removeChild) playArea.parentNode.removeChild(playArea);
      else if (playArea.remove) playArea.remove();
      playArea = null;
    }
    if (previewEmpty) previewEmpty.hidden = false;
  }

  // ── the generated code view (D46) ───────────────────────────────────────────────────────────────
  // A generated game is code, not only JSON: "fix the movement" cannot be expressed by editing a
  // field. The panel shows the exact engine functions that were mounted, read-only, and lets the user
  // leave a note on a line. The note travels with the draft; it is for the engine maintainer, and the
  // model never claims to have changed the code (D34).

  /** The note for one anchor (one note per file + line). */
  function noteFor(file, line) {
    return codeNotes.find((entry) => entry.file === file && entry.line === line) || null;
  }

  /** Save (or remove, with empty text) a note; it is the user's own review comment. */
  function saveCodeNote(file, line, snippet, text) {
    const had = Boolean(noteFor(file, line));
    const value = String(text || "").trim().slice(0, 500);
    codeNotes = codeNotes.filter((entry) => !(entry.file === file && entry.line === line));
    if (value) {
      codeNotes.push({
        file,
        line,
        text: value,
        snippet: String(snippet || "").trim().slice(0, 200),
      });
      if (codeNotes.length > 50) codeNotes = codeNotes.slice(codeNotes.length - 50);
    }
    codeEditing = null;
    scheduleSave();
    renderCodePanel();
    if (value) sayKey("pp.code.noteSaved", { file, line });
    else if (had) sayKey("pp.code.noteDeleted");
    trace("code-note", { file, line, text: value, notes: codeNotes });
  }

  function ensureCodePanel() {
    if (codePanel) return codePanel;
    const section = doc.createElement("section");
    section.className = "section generated-code-section";
    section.id = "generated-code";
    const container = doc.createElement("div");
    container.className = "container";
    section.append(container);
    const host = codeBody || doc.querySelector("main");
    if (host) host.append(section);
    if (codeEmpty) codeEmpty.hidden = true;
    codePanel = section;
    return section;
  }

  function removeCodePanel() {
    if (!codePanel) return;
    if (codePanel.parentNode && codePanel.parentNode.removeChild) codePanel.parentNode.removeChild(codePanel);
    else if (codePanel.remove) codePanel.remove();
    codePanel = null;
    if (codeEmpty) codeEmpty.hidden = false;
  }

  /** The bug-report / note path: show the code panel (only when a generated package is available). */
  function openCodePanel() {
    if (!codeSource) return;
    renderCodePanel();
    setTab("code");
    if (codePanel && codePanel.scrollIntoView) codePanel.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /** The bug report's honest next step: refine the compiled engine, or open the code (P3/D51). */
  function offerCodeReview(result, message) {
    if (!result || !result.bugReport || !codeSource) return;
    say({
      role: "spark", kind: "spark", source: "i18n", key: "pp.code.refineHint",
      action: {
        key: "pp.code.refine",
        run: () => refineEngine({ instruction: typeof message === "string" ? message : "", notes: [] }),
      },
    });
    say({
      role: "spark", kind: "spark", source: "i18n", key: "pp.code.openHint",
      action: { key: "pp.code.open", run: openCodePanel },
    });
  }

  /** The inline editor for one line's note. */
  function codeNoteEditor(file, line, snippet, note) {
    const wrap = doc.createElement("div");
    wrap.className = "code-note-editor";
    const area = doc.createElement("textarea");
    area.className = "code-note-input";
    area.rows = 2;
    area.value = note ? note.text : "";
    area.setAttribute("placeholder", t("pp.code.notePlaceholder"));
    area.addEventListener("input", () => autoGrow(area, 160));
    autoGrow(area, 160);
    const save = doc.createElement("button");
    save.type = "button";
    save.className = "btn btn-primary btn-sm";
    save.textContent = t("pp.editSave");
    save.addEventListener("click", () => saveCodeNote(file, line, snippet, area.value));
    const cancel = doc.createElement("button");
    cancel.type = "button";
    cancel.className = "btn btn-outline btn-sm";
    cancel.textContent = t("pp.editCancel");
    cancel.addEventListener("click", () => {
      codeEditing = null;
      renderCodePanel();
    });
    const controls = doc.createElement("div");
    controls.className = "code-note-controls";
    controls.append(save);
    if (note) {
      const remove = doc.createElement("button");
      remove.type = "button";
      remove.className = "btn btn-outline btn-sm";
      remove.textContent = t("pp.code.delete");
      remove.addEventListener("click", () => saveCodeNote(file, line, snippet, ""));
      controls.append(remove);
    }
    controls.append(cancel);
    wrap.append(area, controls);
    if (area.focus) area.focus();
    return wrap;
  }

  /** The panel's title block: what this is, and the honest "read-only" line. */
  function codePanelHeading() {
    const wrap = doc.createElement("div");
    const heading = doc.createElement("h2");
    heading.className = "design-sub";
    heading.textContent = t("pp.code.heading");
    const hint = doc.createElement("p");
    hint.className = "generated-hint";
    hint.textContent = t("pp.code.lead");
    const readOnly = doc.createElement("p");
    readOnly.className = "generated-hint code-readonly";
    readOnly.textContent = t("pp.code.notEditable");
    wrap.append(heading, hint, readOnly);
    return wrap;
  }

  /** One tab per file; the selected one is the listing shown below. */
  function codeFileTabs(files, active) {
    const tabs = doc.createElement("div");
    tabs.className = "code-files";
    for (const file of files) {
      const button = doc.createElement("button");
      button.type = "button";
      button.className = `code-file${file.name === active.name ? " active" : ""}`;
      button.textContent = file.name;
      button.addEventListener("click", () => {
        codeFile = file.name;
        codeEditing = null;
        renderCodePanel();
      });
      tabs.append(button);
    }
    return tabs;
  }

  /** The line-numbered listing; a line number opens its note editor, existing notes sit under it. */
  function codeViewFor(active) {
    const view = doc.createElement("div");
    view.className = "code-view";
    view.setAttribute("role", "region");
    view.setAttribute("aria-label", t("pp.code.heading"));
    const lines = String(active.content || "").split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const line = index + 1;
      const row = doc.createElement("div");
      row.className = "code-line";
      const no = doc.createElement("button");
      no.type = "button";
      no.className = "code-line-no";
      no.textContent = String(line);
      no.title = t("pp.code.addNote");
      no.addEventListener("click", () => {
        codeEditing = { file: active.name, line };
        renderCodePanel();
      });
      const code = doc.createElement("code");
      code.textContent = lines[index] === "" ? " " : lines[index];
      row.append(no, code);
      view.append(row);
      const note = noteFor(active.name, line);
      if (note) {
        const badge = doc.createElement("div");
        badge.className = "code-note";
        badge.textContent = note.text;
        view.append(badge);
      }
      if (codeEditing && codeEditing.file === active.name && codeEditing.line === line) {
        view.append(codeNoteEditor(active.name, line, lines[index], note));
      }
    }
    return view;
  }

  /** The notes list, with a jump back to the line each note was written on. */
  function codeNotesSection() {
    const wrap = doc.createElement("div");
    const heading = doc.createElement("h3");
    heading.className = "design-sub code-notes-heading";
    heading.textContent = fill(t("pp.code.notes"), { count: codeNotes.length });
    const list = doc.createElement("ul");
    list.className = "code-notes";
    if (codeNotes.length === 0) {
      const empty = doc.createElement("li");
      empty.className = "code-notes-empty";
      empty.textContent = t("pp.code.noNotes");
      list.append(empty);
    }
    for (const note of codeNotes) {
      const li = doc.createElement("li");
      const jump = doc.createElement("button");
      jump.type = "button";
      jump.className = "code-note-jump";
      jump.textContent = `${note.file}:${note.line}`;
      jump.addEventListener("click", () => {
        codeFile = note.file;
        codeEditing = { file: note.file, line: note.line };
        renderCodePanel();
      });
      const text = doc.createElement("span");
      text.textContent = note.text;
      li.append(jump, text);
      list.append(li);
    }
    wrap.append(heading, list);
    if (codeNotes.length > 0) {
      const refine = doc.createElement("button");
      refine.type = "button";
      refine.className = "btn btn-accent btn-sm";
      refine.textContent = t("pp.code.refineNotes");
      refine.addEventListener("click", () => refineEngine({
        instruction: t("pp.refine.notesInstruction"),
        notes: codeNotes,
      }));
      wrap.append(refine);
    }
    return wrap;
  }

  /** The markdown report: the note list a user can hand to the engine maintainer. */
  function codeReportRow() {
    const row = doc.createElement("div");
    row.className = "code-report";
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "btn btn-outline btn-sm";
    button.textContent = t("pp.code.report");
    const out = doc.createElement("textarea");
    out.className = "code-report-out";
    out.readOnly = true;
    out.hidden = true;
    button.addEventListener("click", () => {
      out.value = codeview.buildReport({
        spec: codeSource.spec,
        manifest: codeSource.manifest,
        notes: codeNotes,
      });
      out.hidden = false;
      autoGrow(out, 260);
      sayKey("pp.code.reportReady");
      if (win.navigator && win.navigator.clipboard && typeof win.navigator.clipboard.writeText === "function") {
        win.navigator.clipboard.writeText(out.value).catch(() => {});
      }
    });
    row.append(button, out);
    return row;
  }

  // ── how a build was made (D57/D58) ──────────────────────────────────────────────────────────────
  // A build now keeps its prompt, the model's reasoning, what it restated and what each attempt hit.
  // The Code tab shows the current build's trace and the project's build history, so "why is this
  // game bad?" can be answered from the page instead of guessed.

  /** Fetch the project's build history (newest first) into the Code tab; a legacy draft has none. */
  async function loadBuildHistory() {
    if (!currentDesignId) return;
    try {
      const response = await fetch(
        `/api/builds?designId=${encodeURIComponent(currentDesignId)}&all=1`,
        { credentials: "same-origin" },
      );
      if (!response || !response.ok) return;
      const data = await response.json();
      buildHistory = Array.isArray(data.builds) ? data.builds : [];
    } catch {
      // An unavailable history never takes the code panel down.
      return;
    }
    if (codePanel) renderCodePanel();
  }

  /** Open (or close) one build's trace; a build older than this session is fetched on demand. */
  async function toggleTrace(buildId) {
    if (!buildId) return;
    if (traceOpen === buildId) {
      traceOpen = null;
      renderCodePanel();
      return;
    }
    traceOpen = buildId;
    renderCodePanel();
    if (traceByBuild[buildId]) return;
    try {
      const response = await fetch(`/api/builds/${encodeURIComponent(buildId)}/trace`, { credentials: "same-origin" });
      if (response && response.ok) {
        const data = await response.json();
        traceByBuild[buildId] = {
          promptSystem: data.promptSystem || null,
          promptUser: data.promptUser || null,
          trace: data.trace || null,
        };
      }
    } catch {
      // a missing trace leaves the panel with its "nothing recorded" line
    }
    if (codePanel) renderCodePanel();
  }

  /** A labelled, collapsible text block (a button toggling a read-only pre) for a trace section. */
  function traceBlock(labelKey, text) {
    const wrap = doc.createElement("div");
    wrap.className = "build-trace-block";
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "btn btn-outline btn-sm build-trace-toggle";
    button.textContent = t(labelKey);
    const pre = doc.createElement("pre");
    pre.className = "build-trace-text";
    pre.hidden = true;
    pre.textContent = text;
    button.addEventListener("click", () => {
      pre.hidden = !pre.hidden;
    });
    wrap.append(button, pre);
    return wrap;
  }

  function renderCodePanel() {
    if (!codeSource) return;
    try {
      renderCodePanelNow();
    } catch (error) {
      // A listing that cannot render must never take the generated game down with it.
      trace("code-panel-error", { message: String((error && error.message) || error) });
    }
  }

  /** The stored trace of one build: the prompt, the thinking, what it understood, what changed. */
  function traceSectionFor(buildId) {
    const entry = traceByBuild[buildId];
    const wrap = doc.createElement("div");
    wrap.className = "build-trace";
    if (!entry) {
      const loading = doc.createElement("p");
      loading.className = "generated-hint";
      loading.textContent = t("pp.build.loading");
      wrap.append(loading);
      return wrap;
    }
    const trace = entry.trace && typeof entry.trace === "object" ? entry.trace : {};
    const attempts = Array.isArray(trace.attempts) ? trace.attempts : [];
    const thinking = attempts
      .map((attempt) => (typeof attempt.thinking === "string" && attempt.thinking.trim() !== ""
        ? `#${attempt.attempt}\n${attempt.thinking.trim()}`
        : ""))
      .filter(Boolean)
      .join("\n\n");
    const prompt = [entry.promptSystem, entry.promptUser]
      .filter((part) => typeof part === "string" && part !== "")
      .join("\n\n");
    const restatement = trace.restatement && trace.restatement.skipped !== true ? trace.restatement : null;
    const plan = trace.plan && typeof trace.plan === "object" ? trace.plan : null;
    const review = trace.review && typeof trace.review === "object" ? trace.review : null;
    const changes = Array.isArray(trace.changes) ? trace.changes : [];
    const errors = attempts
      .map((attempt) => (Array.isArray(attempt.errors) && attempt.errors.length > 0
        ? `#${attempt.attempt}: ${attempt.errors.join("; ")}`
        : ""))
      .filter(Boolean)
      .join("\n");
    if (!prompt && !thinking && !restatement && !plan && !review && changes.length === 0 && !errors) {
      const none = doc.createElement("p");
      none.className = "generated-hint";
      none.textContent = t("pp.build.none");
      wrap.append(none);
      return wrap;
    }
    const lines = [];
    if (restatement) {
      const goal = typeof restatement.goal === "string" ? restatement.goal : "";
      const assumed = Array.isArray(restatement.assumptions) ? restatement.assumptions : [];
      const uncertain = (Array.isArray(restatement.uncertainties) ? restatement.uncertainties : [])
        .map((entry) => (entry && typeof entry.text === "string" ? entry.text : ""))
        .filter(Boolean);
      lines.push(`${t("pp.build.restatement")}: ${goal}`);
      if (assumed.length + uncertain.length > 0) {
        lines.push(`${t("pp.build.unsure")}: ${[...assumed, ...uncertain].join("; ")}`);
      }
    }
    if (plan) {
      const planText = [plan.layout, plan.interactions, plan.rendering].filter(Boolean).join(" · ");
      if (planText) lines.push(`${t("pp.build.plan")}: ${planText.slice(0, 300)}`);
    }
    if (review) {
      const findings = Array.isArray(review.findings) ? review.findings : [];
      const reviewText = review.pass === true
        ? t("pp.build.reviewPass")
        : findings
          .map((finding) => `${finding.issue}${finding.fix ? ` → ${finding.fix}` : ""}`)
          .join("; ");
      const reviewLabel = trace.reviewMode === "advisory" ? t("pp.build.reviewAdvisory") : t("pp.build.review");
      lines.push(`${reviewLabel}: ${reviewText || t("pp.build.reviewPass")}`);
    }
    if (changes.length > 0) lines.push(`${t("pp.build.changes")}: ${changes.join("; ")}`);
    const summary = doc.createElement("p");
    summary.className = "build-trace-summary";
    summary.textContent = lines.join(" · ");
    wrap.append(summary);
    if (prompt) wrap.append(traceBlock("pp.build.prompt", prompt));
    if (thinking) wrap.append(traceBlock("pp.build.thinking", thinking));
    if (errors) wrap.append(traceBlock("pp.build.attempts", errors));
    return wrap;
  }

  /** "How this build was made": the trace the compile response carried for the mounted build. */
  function buildTraceSection() {
    const buildId = codeSource && codeSource.buildId;
    if (!buildId || !traceByBuild[buildId]) return null;
    const wrap = doc.createElement("div");
    wrap.className = "build-how";
    const heading = doc.createElement("h3");
    heading.className = "design-sub";
    heading.textContent = t("pp.build.how");
    wrap.append(heading, traceSectionFor(buildId));
    return wrap;
  }

  /** The project's build history: newest first, each row with what it was asked to change. */
  function buildHistorySection() {
    if (!Array.isArray(buildHistory) || buildHistory.length === 0) return null;
    const wrap = doc.createElement("div");
    wrap.className = "build-history";
    const heading = doc.createElement("h3");
    heading.className = "design-sub";
    heading.textContent = fill(t("pp.build.history"), { count: buildHistory.length });
    wrap.append(heading);
    const list = doc.createElement("ul");
    list.className = "build-history-list";
    buildHistory.forEach((entry, index) => {
      const item = doc.createElement("li");
      item.className = `build-history-item${entry.buildId === (codeSource && codeSource.buildId) ? " is-current" : ""}`;
      const label = doc.createElement("span");
      label.className = "build-history-label";
      const ask = typeof entry.instruction === "string" && entry.instruction.trim() !== ""
        ? entry.instruction.trim().slice(0, 80)
        : (Array.isArray(entry.changes) && entry.changes.length > 0
          ? String(entry.changes[0]).slice(0, 80)
          : (entry.status || ""));
      label.textContent = `${fill(t("pp.build.version"), { n: buildHistory.length - index })} · ${ask}`;
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "btn btn-outline btn-sm build-trace-btn";
      button.dataset.buildId = entry.buildId;
      button.textContent = t("pp.build.trace");
      button.addEventListener("click", () => toggleTrace(entry.buildId));
      item.append(label, button);
      list.append(item);
      if (entry.buildId === traceOpen) {
        const detail = doc.createElement("li");
        detail.className = "build-history-trace";
        detail.append(traceSectionFor(entry.buildId));
        list.append(detail);
      }
    });
    wrap.append(list);
    return wrap;
  }

  function renderCodePanelNow() {
    const listing = codeview.files({
      spec: codeSource.spec,
      manifest: codeSource.manifest,
      ui: codeSource.ui,
      engine: { source: codeSource.source },
    });
    if (!listing.ok) return;
    const section = ensureCodePanel();
    if (codeCountEl) codeCountEl.textContent = codeNotes.length > 0 ? String(codeNotes.length) : "";
    if (codeEmpty) codeEmpty.hidden = true;
    const container = section.children[0];
    container.replaceChildren();
    const active = listing.files.find((file) => file.name === codeFile) || listing.files[listing.files.length - 1];
    codeFile = active.name;
    container.append(
      codePanelHeading(),
      codeFileTabs(listing.files, active),
      codeViewFor(active),
      codeNotesSection(),
      codeReportRow(),
      ...[buildTraceSection(), buildHistorySection()].filter(Boolean),
    );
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
    // Editing happens in the design checklist (D54): the canvas moves to the pane it can change.
    setTab("design");
    if (!silent) {
      sayKey("pp.backToEdit");
      if (input.focus) input.focus();
    }
  }

  /** A JSON POST that never throws: `{ ok, httpStatus, ...body }` is the whole contract. */
  async function postJson(path, body) {
    try {
      const response = await fetch(path, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      return { ok: Boolean(response.ok), httpStatus: response.status, ...data };
    } catch {
      return { ok: false, httpStatus: 0, error: "network" };
    }
  }

  /**
   * A JSON POST that can also read an NDJSON stage stream (D58). The request asks for a stream; an
   * older deployment (or a fetch double without a body stream) answers plain JSON, which is read the
   * same way `postJson` reads it. The contract is unchanged: `{ ok, httpStatus, ...result }`.
   */
  async function postStream(path, body, onStage) {
    let response;
    try {
      response = await fetch(path, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", accept: "application/x-ndjson" },
        body: JSON.stringify({ ...body, stream: true }),
      });
    } catch {
      return { ok: false, httpStatus: 0, error: "network" };
    }
    if (!response) return { ok: false, httpStatus: 0, error: "network" };
    const reader = response.body && typeof response.body.getReader === "function"
      ? response.body.getReader()
      : null;
    if (!response.ok || !reader) {
      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {};
      }
      return { ok: Boolean(response.ok), httpStatus: response.status, ...data };
    }
    const decoder = typeof TextDecoder === "function" ? new TextDecoder() : null;
    let buffer = "";
    let result = null;
    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let event;
      try {
        event = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (event.stage === "result") result = event;
      else if (typeof onStage === "function") onStage(event);
    };
    while (!result) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder ? decoder.decode(value, { stream: true }) : String(value);
      let index = buffer.indexOf("\n");
      while (index !== -1) {
        handleLine(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
      }
    }
    if (buffer.trim() !== "") handleLine(buffer);
    if (!result) return { ok: false, httpStatus: 0, error: "stream_closed" };
    const payload = result.body && typeof result.body === "object" ? result.body : {};
    return { ok: result.status >= 200 && result.status < 300, httpStatus: result.status, ...payload };
  }

  /**
   * The publish panel (Unit A): a listing is what a player can see — name, one line and
   * public/private — created from the compiled build id. It is inline rather than a modal so the
   * fake DOM can drive it, and it defaults to private: publishing to everyone is a deliberate act.
   */
  function buildPublishPanel() {
    const panel = doc.createElement("div");
    panel.id = "publish-panel";
    panel.className = "publish-panel";
    panel.hidden = true;

    const nameLabel = doc.createElement("label");
    nameLabel.className = "publish-field";
    const nameText = doc.createElement("span");
    nameText.textContent = t("pp.publish.name");
    const nameInput = doc.createElement("input");
    nameInput.id = "publish-title";
    nameInput.setAttribute("type", "text");
    nameInput.setAttribute("maxlength", "120");
    nameLabel.append(nameText, nameInput);

    const summaryLabel = doc.createElement("label");
    summaryLabel.className = "publish-field";
    const summaryText = doc.createElement("span");
    summaryText.textContent = t("pp.publish.summary");
    const summaryInput = doc.createElement("input");
    summaryInput.id = "publish-summary";
    summaryInput.setAttribute("type", "text");
    summaryInput.setAttribute("maxlength", "280");
    summaryLabel.append(summaryText, summaryInput);

    const visibilityLabel = doc.createElement("label");
    visibilityLabel.className = "publish-field";
    const visibilityText = doc.createElement("span");
    visibilityText.textContent = t("pp.publish.visibility");
    const visibility = doc.createElement("select");
    visibility.id = "publish-visibility";
    const privateOption = doc.createElement("option");
    privateOption.value = "private";
    privateOption.textContent = t("pp.publish.private");
    const publicOption = doc.createElement("option");
    publicOption.value = "public";
    publicOption.textContent = t("pp.publish.public");
    visibility.append(privateOption, publicOption);
    // A select shows its first option in a browser but not in a minimal fake DOM, so the safe
    // default is set explicitly — private, always.
    visibility.value = "private";
    visibilityLabel.append(visibilityText, visibility);

    const actions = doc.createElement("div");
    actions.className = "publish-actions";
    const submit = doc.createElement("button");
    submit.id = "publish-submit";
    submit.className = "btn btn-accent btn-sm";
    submit.setAttribute("type", "button");
    submit.textContent = t("pp.publish.submit");
    submit.addEventListener("click", () => publishListing(submit));
    const cancel = doc.createElement("button");
    cancel.id = "publish-cancel";
    cancel.className = "btn btn-outline btn-sm";
    cancel.setAttribute("type", "button");
    cancel.textContent = t("pp.publish.cancel");
    cancel.addEventListener("click", () => {
      panel.hidden = true;
    });
    actions.append(submit, cancel);

    panel.append(nameLabel, summaryLabel, visibilityLabel, actions);
    return panel;
  }

  /** Open the panel with the design's own name and one-line summary as the starting values. */
  function openPublishPanel() {
    const panel = doc.getElementById("publish-panel");
    if (!panel) return;
    const nameInput = doc.getElementById("publish-title");
    if (nameInput && nameInput.value === "") {
      nameInput.value = projectTitleValue || (session.spec && session.spec.meta && session.spec.meta.name) || "";
    }
    const summaryInput = doc.getElementById("publish-summary");
    if (summaryInput && summaryInput.value === "") {
      summaryInput.value = (session.spec && session.spec.meta && session.spec.meta.summary) || "";
    }
    panel.hidden = false;
  }

  /**
   * Publish the compiled build as a listing (Unit A): the server checks that the build is the
   * caller's and `tested`, freezes an artifact when the listing is public, and returns the slug.
   * Every outcome is the server's word — the page never upgrades "built" to "published".
   */
  async function publishListing(button) {
    if (busy) return;
    const buildId = codeSource && codeSource.buildId;
    const status = doc.getElementById("publish-status");
    if (!buildId) {
      if (status) status.textContent = "";
      sayKey("pp.publish.failed");
      return;
    }
    const nameInput = doc.getElementById("publish-title");
    const summaryInput = doc.getElementById("publish-summary");
    const visibilityInput = doc.getElementById("publish-visibility");
    const title = nameInput ? String(nameInput.value || "").trim() : "";
    const summary = summaryInput ? String(summaryInput.value || "").trim() : "";

    busy = true;
    if (button) button.disabled = true;
    if (status) status.textContent = t("pp.publish.working");
    try {
      const result = await postJson("/api/games", {
        buildId,
        title: title || undefined,
        summary: summary || undefined,
        visibility: visibilityInput ? visibilityInput.value : "private",
      });
      if (!result.ok || !result.game) {
        if (status) status.textContent = result.httpStatus === 401 ? t("pp.publish.signIn") : t("pp.publish.failed");
        sayKey(result.httpStatus === 401 ? "pp.publish.signIn" : "pp.publish.failed");
        return;
      }
      const panel = doc.getElementById("publish-panel");
      if (panel) panel.hidden = true;
      if (result.game.visibility === "public") {
        if (status) status.textContent = `${t("pp.publish.live")} /g/${result.game.slug}`;
        sayKey("pp.publish.done", { id: result.game.slug });
      } else {
        if (status) status.textContent = t("pp.publish.savedPrivate");
        sayKey("pp.publish.savedPrivate");
      }
      trace("publish-game", { buildId, slug: result.game.slug, visibility: result.game.visibility });
    } finally {
      busy = false;
      if (button) button.disabled = false;
    }
  }

  /**
   * Compile: the confirmed design → a model-written engine, validated by the VM sandbox. A refinement
   * carries the current compiled source + the user's instruction/notes; the model revises it and the
   * sandbox decides again. The server is the only path; there is no local fallback.
   */
  async function compileGame(spec, refinement = {}, onStage = null) {
    // Flush the debounced save first (D57): the server reads the project's transcript from the
    // database, so the message that asked for this build must be there before the compiler runs.
    if (currentDesignId) {
      if (saveTimer) {
        win.clearTimeout(saveTimer);
        saveTimer = null;
      }
      await saveNow();
    }
    const body = { spec };
    // The project this build belongs to (D54): reopening the project restores its newest build.
    if (currentDesignId) body.designId = currentDesignId;
    // The conversation context (D55): a project's transcript is read from the database by the
    // server; the legacy single draft has no project row, so the page sends it instead.
    if (!currentDesignId) body.transcript = transcriptOf();
    if (refinement.base && typeof refinement.base.source === "string") {
      body.base = { source: refinement.base.source, buildId: refinement.base.buildId || null };
    }
    if (typeof refinement.instruction === "string" && refinement.instruction.trim() !== "") {
      body.instruction = refinement.instruction.trim().slice(0, 4000);
    }
    if (Array.isArray(refinement.notes) && refinement.notes.length > 0) {
      body.notes = refinement.notes.slice(0, 20);
    }
    return postStream("/api/design/compile", body, onStage);
  }

  function compileErrorText(result) {
    if (!result) return "";
    let reason = "";
    if (Array.isArray(result.errors) && result.errors.length > 0) {
      const unique = [...new Set(result.errors.filter((entry) => typeof entry === "string" && entry.trim() !== ""))];
      reason = unique.slice(0, 3).join("; ");
    } else {
      reason = result.reason || result.error || "";
    }
    if (result.code) {
      const label = fill(t("pp.compileCode"), { code: result.code });
      reason = reason ? `${reason} (${label})` : label;
    }
    return reason;
  }

  function renderGenerated(result) {
    if (!result || !result.ok) {
      if (result && result.httpStatus === 401) {
        sayKey("pp.compileSignIn");
        return;
      }
      // The build step refused to guess (D55): it returned its questions instead of code. Bring them
      // back into the design conversation — they become remarks/open questions in the brief, and the
      // design agent asks them in the user's language next turn.
      if (result && result.httpStatus === 409 && result.error === "needs_clarification") {
        handleClarification(result);
        return;
      }
      sayKey("pp.compileFailed", { reason: compileErrorText(result) });
      trace("compile-failed", {
        status: result && result.httpStatus,
        error: result && result.error,
        code: result && result.code,
        errors: result && result.errors,
        attempts: result && result.attempts,
        reason: result && result.reason,
      });
      return;
    }
    const name = (result.manifest && result.manifest.name) || "your game";
    mountBuild(result, session.spec);
    sayKey("pp.generatedCompiled", { name });
    trace("compiled", {
      buildId: result.buildId,
      hash: result.hash,
      report: result.report,
    });
    renderRoadmap();
  }

  /**
   * The implementation step said "I do not understand this yet" (D55, HTTP 409
   * `needs_clarification`). Instead of compiling anything, the questions re-enter the design
   * conversation: they are recorded in the brief (remarks + open questions, source implementation),
   * shown in the chat, and the Design tab opens so the user can answer. The next user turn is
   * prefixed with `pendingQuestions`, so the design agent asks them in its own words.
   */
  function handleClarification(result) {
    const questions = Array.isArray(result.questions) ? result.questions : [];
    const conflicts = Array.isArray(result.conflicts) ? result.conflicts : [];
    const missing = Array.isArray(result.missing) ? result.missing : [];
    const items = [];
    for (const entry of questions) {
      if (entry && typeof entry.text === "string" && entry.text.trim()) items.push(entry.text.trim());
    }
    for (const entry of conflicts) {
      if (entry && typeof entry.text === "string" && entry.text.trim()) items.push(entry.text.trim());
    }
    if (missing.length > 0) items.push(`acceptance not covered: ${missing.join(", ")}`);
    if (items.length === 0) items.push(t("pp.compile.clarifyGeneric"));
    const current = (session.spec && session.spec.brief) || brief.empty();
    const updates = {
      "brief.remarks": brief.mergeRemarks(current.remarks,
        items.map((text) => ({ text, source: "implementation", kind: "remark" }))),
      "brief.openQuestions": brief.mergeQuestions(current.openQuestions,
        items.map((text) => ({ text, about: "build" }))),
    };
    const { session: next } = loop.step(session, { type: "utterance", updates, source: "assistant" });
    session = { ...next, pendingQuestions: items.slice(0, 6) };
    sayKey("pp.compile.clarify", { count: items.length });
    for (const item of items.slice(0, 4)) sayText(item);
    setTab("design");
    renderRoadmap();
    scheduleSave();
    trace("needs-clarification", { items, spec: session.spec });
  }

  /**
   * P3: the refine loop. The compiled source + the user's report/notes go back to the model; the new
   * build is validated in the sandbox and replaces the frame. A failed refinement leaves the current
   * game running (the user can try again), unlike a failed first compile, which mounts nothing.
   */
  async function refineEngine({ instruction = "", notes = [] } = {}) {
    if (busy || !codeSource) return;
    const base = { source: codeSource.source, buildId: codeSource.buildId };
    busy = true;
    renderRoadmap();
    showTyping(t("pp.refine.working"));
    try {
      const result = await compileGame(
        session.spec,
        { base, instruction, notes },
        (event) => setTypingLabel(stageLabel(event, "pp.refine.working")),
      );
      hideTyping();
      if (!result || !result.ok) {
        if (result && result.httpStatus === 409 && result.error === "needs_clarification") {
          handleClarification(result);
          return;
        }
        sayKey("pp.refine.failed", { reason: compileErrorText(result) });
        trace("refine-failed", {
          parentBuildId: base.buildId,
          status: result && result.httpStatus,
          error: result && result.error,
          errors: result && result.errors,
        });
        return;
      }
      const name = (result.manifest && result.manifest.name) || "your game";
      unmountGame();
      mountBuild(result, session.spec);
      sayKey("pp.refine.done", { name });
      trace("refined", {
        parentBuildId: base.buildId,
        buildId: result.buildId,
        hash: result.hash,
        notes: notes.length,
        instruction,
        report: result.report,
      });
    } finally {
      hideTyping();
      busy = false;
      renderRoadmap();
    }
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
    autoGrow(input);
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
      await applyTurn(result, message);
      announceReview();
      trace("turn", {
        message,
        updates: result && result.updates,
        reply: result && result.reply,
        spec: session.spec,
        ledger: session.ledger,
        review: currentFindings,
      });
    } catch (error) {
      // withFallback already degrades a dead model; this only covers a page-level bug.
      hideTyping();
      trace("turn-failed", { message: String((error && error.stack) || error) });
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
        // The blockers are named in the chat, but the rows they refer to are in the Design tab.
        setTab("design");
        trace("confirm-blocked", { blockers: rm.blockers, spec: session.spec });
        return;
      }
      const pending = ledger.proposedKeys(session.ledger, rm);
      if (pending.length > 0) {
        if (!confirmKeepPending()) {
          confirmReport = { fingerprint: designFingerprint(), proposals: pending };
          sayKey("pp.check.proposals", { count: pending.length, fields: fieldList(pending) });
          showDecisions();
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
      // The brief's open items (D55): assumptions the agent inferred, remarks from the build step,
      // open questions. Nothing becomes the user's by itself — the first press reports them and a
      // second press on the same design keeps them (the same self-check as the proposals above).
      const briefOpen = brief.unresolved(session.spec);
      if (briefOpen.count > 0) {
        if (!confirmReport || confirmReport.fingerprint !== designFingerprint() || !confirmReport.brief) {
          confirmReport = { fingerprint: designFingerprint(), proposals: [], brief: true };
          sayKey("pp.check.brief", { count: briefOpen.count });
          const items = [
            ...briefOpen.assumptions.map((entry) => entry.text),
            ...briefOpen.remarks.map((entry) => entry.text),
            ...briefOpen.questions.map((entry) => entry.text),
          ];
          for (const item of items.slice(0, 3)) sayText(item);
          showDecisions();
          trace("confirm-brief", { count: briefOpen.count, spec: session.spec });
          return;
        }
        const acceptedBrief = brief.acceptAll(session.spec.brief);
        const accepted = loop.step(session, {
          type: "utterance",
          updates: {
            "brief.assumptions": acceptedBrief.assumptions,
            "brief.remarks": acceptedBrief.remarks,
            "brief.openQuestions": acceptedBrief.openQuestions,
          },
          source: "user",
        });
        session = accepted.session;
        confirmReport = null;
        renderRoadmap();
        trace("accept-brief", { spec: session.spec });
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
      showTyping(t("pp.think.start"));
      // D57: a regenerate of a project that already has a build is a refinement of that build — its
      // source and the spec diff travel to the compiler, and the parent's review findings come back
      // through the chain. Before this, "generate again" sent no base and re-sampled the same prompt.
      const previous = codeSource && typeof codeSource.source === "string"
        ? { base: { source: codeSource.source, buildId: codeSource.buildId || null } }
        : {};
      let compiled;
      try {
        compiled = await compileGame(session.spec, previous, (event) => setTypingLabel(stageLabel(event, "pp.think.start")));
      } finally {
        hideTyping();
      }
      trace("compile", {
        spec: session.spec,
        ledger: session.ledger,
        ok: Boolean(compiled && compiled.ok),
        buildId: compiled && compiled.buildId,
        manifest: compiled && compiled.manifest,
        report: compiled && compiled.report,
      });
      renderGenerated(compiled);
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

  // ── reset (D46) ─────────────────────────────────────────────────────────────────────────────────

  /** Disarm the two-step reset (the timer, or a completed/reset action). */
  function disarmReset() {
    if (resetTimer) {
      win.clearTimeout(resetTimer);
      resetTimer = null;
    }
    if (!resetArmed) return;
    resetArmed = false;
    renderRoadmap();
  }

  /**
   * Clear the whole design and start over. The first click only arms the button; the second one
   * stops the game, forgets the conversation and the notes, and deletes the saved draft. The local
   * reset always happens — a failed DELETE is admitted, because a reload would bring the draft back.
   */
  async function resetDesign() {
    if (busy) return;
    if (!resetArmed) {
      resetArmed = true;
      renderRoadmap();
      resetTimer = win.setTimeout(disarmReset, 4000);
      return;
    }
    if (resetTimer) {
      win.clearTimeout(resetTimer);
      resetTimer = null;
    }
    resetArmed = false;
    busy = true;
    renderRoadmap();
    try {
      // A queued autosave must not resurrect the design after the delete.
      if (saveTimer) {
        win.clearTimeout(saveTimer);
        saveTimer = null;
      }
      unmountGame();
      codeSource = null;
      codeNotes = [];
      codeEditing = null;
      codeFile = "engine.js";
      confirmReport = null;
      lastReviewKey = "";
      decisionEntry = null;
      history.length = 0;
      renderChat();
      session = loop.createSession({
        spec: schema.emptyDesign(),
        ledger: ledger.create(),
        language: lang(),
        greeting: t("pp.greeting"),
      });
      const { session: greeted, response } = loop.step(session, { type: "greet" });
      session = greeted;
      if (input) {
        input.value = "";
        autoGrow(input);
      }
      renderRoadmap();
      await renderResponse(response);
      // In the Studio a reset clears the project's design but keeps the project itself (D54): the
      // sidebar item must not vanish because the user started over. The legacy page still deletes
      // the one draft it knows about.
      const removed = currentDesignId ? await saveNow() : await deleteDraft();
      sayKey(removed ? "pp.resetDone" : "pp.resetLocalOnly");
      trace("reset", { removed, designId: currentDesignId });
    } finally {
      busy = false;
      renderRoadmap();
      if (input && input.focus) input.focus();
    }
  }

  // ── persistence (D38) ───────────────────────────────────────────────────────────────────────────
  // The design used to live only in this page's memory: a refresh threw it away, and the "draft
  // saved" line was a claim with nothing behind it. It is now saved on the server (one draft per
  // signed-in user) after every turn, debounced — and restored on load, so a design survives a
  // refresh, a tab close and a different device.

  let saveTimer = null;
  let saveChain = Promise.resolve();

  /** What is persisted: the design, who decided what, where the conversation got to, and the notes. */
  function snapshot() {
    return {
      spec: session.spec,
      ledger: session.ledger,
      phase: session.phase,
      language: session.language || lang(),
      notes: codeNotes,
      // The conversation (D55): the implementation step reads it as context, and a reopened page
      // restores it so the design agent still knows what was discussed. Bounded by the server too.
      transcript: transcriptOf(),
      // The sidebar's label (D54). A project without a user-given title borrows the design's name,
      // so "华容道" is recognisable in the list before any rename.
      title: projectTitleValue || (session.spec && session.spec.name) || null,
    };
  }

  /**
   * The conversation as it is stored (D55): the text the user actually saw, one entry per line.
   * Localised lines are resolved to text here (the transcript is a record, not a template).
   */
  function transcriptOf() {
    return history
      .map((entry) => {
        if (!entry || typeof entry !== "object") return null;
        const role = entry.role === "user" ? "user" : "spark";
        const text = entryText(entry);
        if (typeof text !== "string" || text.trim() === "") return null;
        return { role, text: text.trim().slice(0, 4000) };
      })
      .filter(Boolean)
      // The newest lines win (D57), matching the server's cleanTranscript.
      .slice(-120);
  }

  /** Put a stored transcript back into the chat (D55): a reopened project keeps its conversation. */
  function restoreHistory(transcript) {
    decisionEntry = null;
    history.length = 0;
    for (const entry of Array.isArray(transcript) ? transcript : []) {
      if (!entry || typeof entry.text !== "string" || entry.text.trim() === "") continue;
      const role = entry.role === "user" ? "user" : "spark";
      history.push({ role, kind: role, text: entry.text.trim() });
    }
    renderChat();
  }

  /** Debounced save: a burst of edits becomes one request, and a failure is silent (offline-first). */
  function scheduleSave() {
    if (saveTimer) win.clearTimeout(saveTimer);
    saveTimer = win.setTimeout(() => {
      saveTimer = null;
      saveNow();
    }, 600);
  }

  /** The project's own endpoint when the Studio API answered, the legacy draft otherwise. */
  function savePath() {
    return currentDesignId ? `/api/designs/${encodeURIComponent(currentDesignId)}` : "/api/design/session";
  }

  /** Saves are serialised so two PUTs can never land out of order. */
  function saveNow() {
    setSaveState("saving");
    const body = snapshot();
    saveChain = saveChain
      .then(() => fetch(savePath(), {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }))
      .then((response) => {
        const ok = Boolean(response && response.ok);
        setSaveState(ok ? "saved" : "failed");
        if (ok && currentDesignId) {
          const project = projects.find((entry) => entry.id === currentDesignId);
          if (project) {
            project.title = body.title || project.title || null;
            project.updatedAt = Date.now();
            renderProjects();
          }
        }
        return ok;
      })
      .catch(() => {
        setSaveState("failed");
        return false;
      });
    return saveChain;
  }

  /** Delete the saved draft; serialised with saves so it can never race a queued PUT (D46). */
  function deleteDraft() {
    const path = currentDesignId ? `/api/designs/${encodeURIComponent(currentDesignId)}` : "/api/design/session";
    saveChain = saveChain
      .then(() => fetch(path, { method: "DELETE", credentials: "same-origin" }))
      // A guest has no draft to delete: 401 is "nothing there", not a failure worth warning about.
      .then((response) => Boolean(response && (response.ok || response.status === 401)))
      .catch(() => false);
    return saveChain;
  }

  /** The legacy draft for this user, or null (a guest, nothing saved, or the endpoint is down). */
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

  /** A JSON request that never throws: `{ ok, status, data }` is the whole contract. */
  async function apiRequest(path, options = {}) {
    try {
      const response = await fetch(path, {
        credentials: "same-origin",
        ...options,
        headers: {
          ...(options.body ? { "content-type": "application/json" } : {}),
          ...(options.headers || {}),
        },
      });
      const data = response.status === 204 ? null : await response.json().catch(() => null);
      return { ok: Boolean(response.ok), status: response.status, data };
    } catch {
      return { ok: false, status: 0, data: null };
    }
  }

  // ── the project list (D54) ─────────────────────────────────────────────────────────────────────
  // Every game requirement is a project. The list loads from `/api/designs`; when that endpoint is
  // not there (an older deployment, or the page test's fake fetch) `projectApi` stays false and the
  // page keeps the single-draft behaviour instead of showing an empty, unusable sidebar.

  const MECHANIC_ICONS = {
    "sliding-blocks": "🧩",
    "falling-blocks": "🧱",
    "grid-deduction": "🔢",
    snake: "🐍",
  };

  function projectTitleOf(project) {
    return (project && project.title) || t("studio.untitled");
  }

  function statusOf(project) {
    if (!project) return "draft";
    if (project.latestBuildId || project.latestBuildStatus === "tested") return "built";
    if (project.phase === "review" || project.phase === "exit" || project.phase === "confirm") return "ready";
    return "draft";
  }

  function formatWhen(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    try {
      return date.toLocaleDateString(lang(), { month: "short", day: "numeric" });
    } catch {
      return date.toISOString().slice(0, 10);
    }
  }

  /** The sidebar: one row per project, with a two-step delete and the current project marked. */
  function renderProjects() {
    if (!projectsEl) return;
    const needle = (projectSearch && projectSearch.value ? projectSearch.value : "").trim().toLowerCase();
    const shown = projects.filter((project) => {
      if (!needle) return true;
      return projectTitleOf(project).toLowerCase().includes(needle);
    });
    projectsEl.replaceChildren();
    for (const project of shown) {
      const row = doc.createElement("div");
      row.className = `studio-project${project.id === currentDesignId ? " is-active" : ""}`;
      row.dataset.designId = project.id;
      row.dataset.status = statusOf(project);

      const main = doc.createElement("button");
      main.type = "button";
      main.className = "studio-project-main";
      main.setAttribute("aria-current", project.id === currentDesignId ? "true" : "false");
      main.addEventListener("click", () => {
        // On a phone the list is a drawer: choosing a project is also closing the drawer.
        if (sidebarEl && sidebarEl.classList) sidebarEl.classList.remove("open");
        openProject(project.id);
      });

      const icon = doc.createElement("span");
      icon.className = "studio-project-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.textContent = MECHANIC_ICONS[project.mechanic] || "🎮";

      const copy = doc.createElement("span");
      copy.className = "studio-project-copy";
      const name = doc.createElement("span");
      name.className = "studio-project-name";
      name.textContent = projectTitleOf(project);
      const meta = doc.createElement("span");
      meta.className = "studio-project-meta";
      const bits = [t(`studio.status.${statusOf(project)}`)];
      const when = formatWhen(project.updatedAt);
      if (when) bits.push(when);
      meta.textContent = bits.join(" · ");
      copy.append(name, meta);
      main.append(icon, copy);

      const remove = doc.createElement("button");
      remove.type = "button";
      remove.className = `studio-project-delete${deleteArmedId === project.id ? " is-armed" : ""}`;
      remove.textContent = deleteArmedId === project.id ? t("studio.project.deleteArm") : t("studio.project.delete");
      remove.title = deleteArmedId === project.id ? t("studio.project.deleteArm") : t("studio.project.delete");
      remove.addEventListener("click", (event) => {
        if (event && event.stopPropagation) event.stopPropagation();
        if (deleteArmedId === project.id) {
          deleteProject(project);
          return;
        }
        deleteArmedId = project.id;
        if (deleteTimer) win.clearTimeout(deleteTimer);
        deleteTimer = win.setTimeout(() => {
          deleteTimer = null;
          deleteArmedId = null;
          renderProjects();
        }, 4000);
        renderProjects();
      });

      row.append(main, remove);
      projectsEl.append(row);
    }
    if (projectsEmptyEl) projectsEmptyEl.hidden = projects.length > 0;
  }

  /** Load the list. `false` means the Studio API is not available here — use the legacy draft. */
  async function loadProjects() {
    const result = await apiRequest("/api/designs");
    if (result.status === 401) {
      showGate();
      projectApi = false;
      hideProjectChrome();
      return false;
    }
    if (!result.ok || !result.data || !Array.isArray(result.data.designs)) {
      projectApi = false;
      hideProjectChrome();
      return false;
    }
    projectApi = true;
    if (newProjectBtn) newProjectBtn.hidden = false;
    if (projectSearch) projectSearch.hidden = false;
    projects = result.data.designs.slice();
    renderProjects();
    return true;
  }

  /** The project controls are meaningless on the legacy single-draft path; hide them honestly. */
  function hideProjectChrome() {
    if (newProjectBtn) newProjectBtn.hidden = true;
    if (projectSearch) projectSearch.hidden = true;
    if (projectsEmptyEl) projectsEmptyEl.hidden = true;
  }

  /** The project named by `?design=`, so a refresh (or a shared tab) keeps the open project. */
  function requestedDesignId() {
    try {
      const search = win.location && typeof win.location.search === "string" ? win.location.search : "";
      if (!search) return null;
      const params = new URLSearchParams(search);
      return params.get("design");
    } catch {
      return null;
    }
  }

  function persistDesignId(id) {
    try {
      if (!win.history || typeof win.history.replaceState !== "function") return;
      const url = new URL(win.location.href);
      if (id) url.searchParams.set("design", id);
      else url.searchParams.delete("design");
      win.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    } catch {
      // A page without history (the tests) simply keeps its address.
    }
  }

  /** The guest gate: the entry is login-gated (D14). The API still decides; this is the honest UI. */
  function showGate() {
    if (gateEl) gateEl.hidden = false;
    if (shellEl && shellEl.classList) shellEl.classList.add("is-locked");
  }

  /** Ask the session endpoint whether this is a signed-in account; unknown answers never lock. */
  async function checkSession() {
    try {
      const response = await fetch("/api/auth/get-session", { credentials: "same-origin" });
      if (!response || !response.ok) return;
      const sessionInfo = await response.json().catch(() => null);
      if (!sessionInfo || !sessionInfo.user) showGate();
    } catch {
      // An unavailable auth endpoint must not make the workspace disappear.
    }
  }

  /** The curated ideas (knowledge.js) as one-tap starting points for a new project. */
  function renderIdeas() {
    if (!ideasEl || !knowledge || !Array.isArray(knowledge.GAMES)) return;
    ideasEl.replaceChildren();
    for (const game of knowledge.GAMES) {
      const name = (game.name && (game.name[lang()] || game.name.en)) || game.kind;
      const summary = (game.summary && (game.summary[lang()] || game.summary.en)) || "";
      const chip = doc.createElement("button");
      chip.type = "button";
      chip.className = "studio-idea-chip";
      chip.textContent = name;
      if (summary) {
        chip.title = summary;
        chip.setAttribute("aria-label", `${name} — ${summary}`);
      }
      chip.addEventListener("click", () => startIdea(name));
      ideasEl.append(chip);
    }
    if (ideasSection) ideasSection.hidden = false;
  }

  /** Start from an idea: a fresh project unless the open one is still untouched. */
  async function startIdea(name) {
    if (busy) return;
    if (projectApi && currentDesignId) {
      const rm = fields.roadmap(session.spec);
      const untouched = rm.counts.green <= 3 && !(session.spec.name && String(session.spec.name).trim() !== "");
      if (!untouched) {
        const created = await createProject({ open: true });
        if (!created) return;
      }
    }
    if (!input) return;
    input.value = fill(t("studio.ideaPrompt"), { name });
    autoGrow(input);
    await sendMessage();
  }

  /** Forget the open project's in-page state, keeping the DOM shell. */
  function resetLocalSession() {
    codeSource = null;
    buildHistory = [];
    traceByBuild = {};
    traceOpen = null;
    codeNotes = [];
    codeEditing = null;
    codeFile = "engine.js";
    confirmReport = null;
    lastReviewKey = "";
    projectTitleValue = null;
    decisionEntry = null;
    history.length = 0;
    renderChat();
    session = loop.createSession({
      spec: schema.emptyDesign(),
      ledger: ledger.create(),
      language: lang(),
      greeting: t("pp.greeting"),
    });
  }

  /** Put a server project into the page: spec, ledger, notes, conversation, language and its title. */
  function applyDesign(design) {
    codeNotes = cleanNotes(design.notes);
    projectTitleValue = design.title || null;
    // The conversation is part of the project now (D55): restoring it means a reopen continues the
    // same design discussion instead of starting from an empty chat.
    restoreHistory(design.transcript);
    session = loop.createSession({
      spec: design.spec,
      ledger: design.ledger,
      language: design.language || lang(),
      greeting: t("pp.greeting"),
    });
  }

  /** Open one project: save the current one, tear down its game, restore this one, greet, rebuild. */
  async function openProject(id) {
    if (!id) return false;
    if (id === currentDesignId) {
      setTab("preview");
      return true;
    }
    if (busy) return false;
    busy = true;
    try {
      // The queued autosave is debounced; switching projects flushes it first so the work is kept.
      if (saveTimer) {
        win.clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (currentDesignId) await saveNow();
      unmountGame();
      resetLocalSession();
      const result = await apiRequest(`/api/designs/${encodeURIComponent(id)}`);
      if (!result.ok || !result.data || !result.data.design) {
        sayKey("studio.project.openFailed");
        return false;
      }
      const design = result.data.design;
      applyDesign(design);
      currentDesignId = id;
      persistDesignId(id);
      renderProjects();
      const { session: greeted, response } = loop.step(session, { type: "greet" });
      session = greeted;
      renderRoadmap();
      await renderResponse(response);
      if (design.parentArtifactId) {
        sayKey("pp.forkedFrom", { id: String(design.parentArtifactId).slice(0, 12) });
      }
      if (codeNotes.length > 0) sayKey("pp.code.restored", { count: codeNotes.length });
      announceReview();
      // A project that was built before gets its newest build back in the preview pane (D54).
      if (design.latestBuildId) await restoreBuild();
      trace("project-open", {
        designId: id,
        latestBuildId: design.latestBuildId || null,
        spec: session.spec,
        ledger: session.ledger,
      });
      return true;
    } finally {
      busy = false;
      renderRoadmap();
    }
  }

  /** Create a project. The cap is the server's (50); the page only reports it honestly. */
  async function createProject({ open = true } = {}) {
    const result = await apiRequest("/api/designs", { method: "POST", body: JSON.stringify({}) });
    if (result.status === 401) {
      showGate();
      return null;
    }
    if (!result.ok || !result.data || !result.data.design) {
      const limit = result.status === 422 && result.data && result.data.error === "too_many_projects";
      sayKey(limit ? "studio.project.limit" : "studio.project.createFailed");
      return null;
    }
    const design = result.data.design;
    projects = [design, ...projects.filter((entry) => entry.id !== design.id)];
    renderProjects();
    if (open) {
      currentDesignId = null;
      const opened = await openProject(design.id);
      if (!opened) return null;
    }
    return design;
  }

  /** Restore a project's newest build into the sandboxed frame. */
  async function restoreBuild() {
    if (!currentDesignId) return;
    const result = await apiRequest(`/api/builds?designId=${encodeURIComponent(currentDesignId)}`);
    if (!result.ok || !result.data || typeof result.data.engineSource !== "string") {
      sayKey("studio.preview.restoreFailed");
      return;
    }
    mountBuild({
      ok: true,
      engineSource: result.data.engineSource,
      manifest: result.data.manifest,
      ui: result.data.ui,
      buildId: result.data.buildId,
      report: result.data.report,
    }, session.spec, result.data.spec || session.spec);
  }

  /** Rename the open project inline (no native prompt: it cannot be styled or driven by a test). */
  function startRename() {
    if (!titleEditEl || busy) return;
    if (titleEditEl.children && titleEditEl.children.length > 0) return;
    const current = projectTitleValue || (titleEl ? titleEl.textContent : "") || "";
    const editor = doc.createElement("input");
    editor.type = "text";
    editor.className = "studio-title-input";
    editor.value = current;
    editor.setAttribute("aria-label", t("studio.renameHint"));
    let finished = false;
    const close = () => {
      if (titleEditEl.replaceChildren) titleEditEl.replaceChildren();
      if (titleEl) titleEl.hidden = false;
    };
    const commit = async (value) => {
      if (finished) return;
      finished = true;
      close();
      const next = String(value || "").trim().slice(0, 120);
      if (!next) return;
      projectTitleValue = next;
      syncTitle();
      if (!currentDesignId) return;
      const result = await apiRequest(`/api/designs/${encodeURIComponent(currentDesignId)}`, {
        method: "PUT",
        body: JSON.stringify({ ...snapshot(), title: next }),
      });
      if (!result.ok) {
        sayKey("studio.project.renameFailed");
        return;
      }
      const project = projects.find((entry) => entry.id === currentDesignId);
      if (project) project.title = next;
      renderProjects();
    };
    editor.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        if (event.preventDefault) event.preventDefault();
        commit(editor.value);
      } else if (event.key === "Escape") {
        finished = true;
        close();
      }
    });
    editor.addEventListener("blur", () => commit(editor.value));
    if (titleEl) titleEl.hidden = true;
    titleEditEl.replaceChildren(editor);
    if (editor.focus) editor.focus();
  }

  /** Delete a project and move to the next one (creating one when the list becomes empty). */
  async function deleteProject(project) {
    if (!project || busy) return;
    deleteArmedId = null;
    if (deleteTimer) {
      win.clearTimeout(deleteTimer);
      deleteTimer = null;
    }
    const result = await apiRequest(`/api/designs/${encodeURIComponent(project.id)}`, { method: "DELETE" });
    if (!result.ok) {
      sayKey("studio.project.deleteFailed");
      renderProjects();
      return;
    }
    projects = projects.filter((entry) => entry.id !== project.id);
    if (currentDesignId === project.id) {
      unmountGame();
      resetLocalSession();
      currentDesignId = null;
      persistDesignId(null);
      if (projects.length > 0) {
        await openProject(projects[0].id);
      } else {
        const created = await createProject({ open: true });
        if (!created) renderRoadmap();
      }
    }
    renderProjects();
    sayKey("studio.project.deleted");
  }

  sendBtn.addEventListener("click", sendMessage);
  // Enter sends, Shift+Enter keeps the newline: the input is a wrapping, auto-growing textarea (D46).
  input.addEventListener("keydown", (event) => {
    // `isComposing`/keyCode 229 is an IME confirming a Chinese candidate, not a send.
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      if (event.preventDefault) event.preventDefault();
      sendMessage();
    }
  });
  input.addEventListener("input", () => autoGrow(input));
  decidesBtn.addEventListener("click", sparkDecides);
  confirmBtn.addEventListener("click", confirmDesign);
  win.addEventListener("message", onFrameMessage);
  if (resetBtn) resetBtn.addEventListener("click", resetDesign);
  if (saveBtn) saveBtn.addEventListener("click", saveAndFinish);
  if (modeEl) modeEl.addEventListener("click", () => upgrade());
  // The Studio chrome (D54): the canvas tabs, the build call to action, the project actions and the
  // mobile drawer. Every one is optional so the old page (and the fake DOM) still boots.
  if (buildBtn) buildBtn.addEventListener("click", () => confirmDesign());
  if (buildEmptyBtn) buildEmptyBtn.addEventListener("click", () => confirmDesign());
  if (renameBtn) renameBtn.addEventListener("click", startRename);
  if (newProjectBtn) newProjectBtn.addEventListener("click", () => createProject());
  if (projectSearch) projectSearch.addEventListener("input", () => renderProjects());
  if (sidebarToggle) {
    sidebarToggle.addEventListener("click", () => {
      if (sidebarEl && sidebarEl.classList) sidebarEl.classList.toggle("open");
    });
  }
  if (tabs.preview) tabs.preview.addEventListener("click", () => setTab("preview"));
  if (tabs.design) tabs.design.addEventListener("click", () => setTab("design"));
  if (tabs.code) tabs.code.addEventListener("click", () => setTab("code"));
  setTab("preview");
  renderIdeas();

  /** The single-draft page (or a deployment without `/api/designs`): restore, greet, stay usable. */
  async function initLegacy() {
    // Restore before the greeting: a returning user should see their design, not an empty list.
    const restored = await restore();
    if (restored) applyDesign(restored);
    const { session: greeted, response } = loop.step(session, { type: "greet" });
    session = greeted;
    renderRoadmap();
    await renderResponse(response);
    if (restored) sayKey("pp.restored");
    // A forked draft says where it came from; the decisions are the original author's (D48).
    if (restored && restored.parentArtifactId) {
      sayKey("pp.forkedFrom", { id: String(restored.parentArtifactId).slice(0, 12) });
    }
    // Notes are part of the draft; they show up when the game is generated again.
    if (codeNotes.length > 0) sayKey("pp.code.restored", { count: codeNotes.length });
    // A restored design can already have findings; say so once, next to the list.
    announceReview();
    trace("ready", {
      spec: session.spec,
      ledger: session.ledger,
      notes: codeNotes,
      restored: Boolean(restored),
      review: currentFindings,
    });
  }

  /** The Studio path: list the projects, open the requested/first one, or create the first. */
  async function initProjects() {
    const loaded = await loadProjects();
    if (!loaded) return false;
    if (projects.length === 0) {
      const created = await createProject({ open: false });
      if (!created) return false;
      const opened = await openProject(created.id);
      if (!opened) return false;
      sayKey("studio.project.created");
      return true;
    }
    const requested = requestedDesignId();
    const id = requested && projects.some((entry) => entry.id === requested) ? requested : projects[0].id;
    return openProject(id);
  }

  /** Re-render the dynamic parts when the page language changes. */
  function installObserver() {
    if (!win.MutationObserver) return;
    new win.MutationObserver(() => {
      const next = phrases ? phrases.locale(lang()) : lang();
      session = { ...session, language: next };
      // Local phrasing follows the page language; the model's own words and the user's are kept.
      for (const entry of history) if (entry.source === "phrases") entry.lang = next;
      renderRoadmap();
      renderChat();
      renderProjects();
      if (codePanel) renderCodePanel();
      if (saveStateEl && saveStateEl.dataset.state) setSaveState(saveStateEl.dataset.state);
      if (modeKey) setMode(modeEl && modeEl.dataset.mode ? modeEl.dataset.mode : "local", modeKey);
    }).observe(doc.documentElement, { attributes: true, attributeFilter: ["lang"] });
  }

  async function init() {
    try {
      await checkSession();
      // Project mode when the Studio API answers; otherwise the legacy draft keeps the page usable.
      const opened = await initProjects();
      if (!opened) await initLegacy();
      installObserver();
      await upgrade();
    } catch (error) {
      // A page regression must not take the design page down: log it, keep the checklist usable.
      if (win.console && win.console.warn) win.console.warn("promptplay design", error);
    }
  }

  init();
})();

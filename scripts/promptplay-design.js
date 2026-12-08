/**
 * The PromptPlay design page: renders the roadmap and drives the spark loop.
 *
 * The model is a swappable provider (promptplay/llm.js), not a fixed stub. The two points where a
 * model plugs in are:
 *   - extraction — a user message → field updates;
 *   - wording    — a response object → natural language.
 * Phase 2-prep resolves to the stub (no key); a live provider is a config change, not a code change
 * — the key never reaches the browser, it is held by the evroc side (2b).
 *
 * The design is controllable because the roadmap is rendered by the deterministic validators
 * (promptplay/fields.js) and the loop is the finite-state machine (promptplay/loop.js): the
 * provider proposes updates and words a response, but a field's status and the confirm gate are
 * never the provider's to decide.
 */
(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const schema = window.FyelanPromptPlaySchema;
  const fields = window.FyelanPromptPlayFields;
  const loop = window.FyelanPromptPlayLoop;
  const persona = window.FyelanPromptPlayPersona;
  const llm = window.FyelanPromptPlayLlm;
  const i18n = window.FyelanI18n;
  if (!schema || !fields || !loop || !persona || !llm) return;
  const { resolve, withFallback, httpProvider } = llm;

  const doc = document;
  const chatLog = doc.getElementById("chat-log");
  const roadmapEl = doc.getElementById("roadmap");
  const progressEl = doc.getElementById("roadmap-progress");
  const confirmBtn = doc.getElementById("confirm");
  const input = doc.getElementById("user-input");
  const t = (key) => (i18n ? i18n.translate(doc.documentElement.lang, key) : key);

  // The provider is the swappable model: resolve the chain (a live provider if a key is set) and
  // guard it so a throw at call time degrades to the stub. Phase 2-prep has no key, so this is the
  // stub — the deterministic, tested baseline. The live provider (2b) fetches the Worker, which
  // holds the key and calls evroc's inference; `getLanguage` keeps the wording in the current locale.
  const provider = withFallback(resolve({ providers: [httpProvider({ endpoint: "/api/design/llm", getLanguage: () => doc.documentElement.lang })], key: null }));

  // Field labels for the roadmap; the provider also owns these for wording.
  const FIELD_LABELS = llm.FIELD_LABELS;

  let session = loop.createSession({ spec: schema.emptyDesign() });

  function renderRoadmap() {
    const rm = fields.roadmap(session.spec);
    roadmapEl.replaceChildren();
    for (const { key, i18n: keyI18n } of schema.FIELD_KEYS) {
      const { status, reason } = rm.fields[key];
      const li = doc.createElement("li");
      li.className = `roadmap-item roadmap-${status}`;
      li.dataset.i18n = keyI18n;
      const label = doc.createElement("span");
      label.className = "roadmap-label";
      label.textContent = FIELD_LABELS[key] || key;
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
    confirmBtn.disabled = !rm.isComplete;
  }

  function addMessage(text, kind = "spark") {
    const p = doc.createElement("p");
    p.className = `chat-line chat-${kind}`;
    p.textContent = text;
    chatLog.append(p);
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  /** The wording: a response object → a line in the chat (the provider speaks it; may be a live call). */
  async function renderResponse(response) {
    const line = await provider.word(response, session);
    if (line) addMessage(line.text, line.kind);
  }

  async function onUtterance(updates) {
    const { session: next, response } = loop.step(session, { type: "utterance", updates });
    session = next;
    addMessage(input.value.trim() || "…", "user");
    input.value = "";
    renderRoadmap();
    await renderResponse(response);
  }

  // Extraction: the provider maps a user message to field updates (the stub is deterministic; a
  // live provider is a config change). Nothing to fill → {} → a no-progress turn (the budget
  // bounds this, the loop decides it).
  doc.getElementById("send").addEventListener("click", async () => {
    const message = input.value.trim();
    if (!message) return;
    const updates = await provider.extract(session.spec, message, session);
    await onUtterance(updates);
  });

  // "Spark decides" applies the current field's default (the guiding behaviour the user asked for).
  doc.getElementById("spark-decides").addEventListener("click", () => {
    const updates = provider.defaultFor(session.lastNudge);
    onUtterance(updates);
  });

  // The confirm gate: only enabled when every field is green (promptplay/fields.js).
  confirmBtn.addEventListener("click", () => {
    loop.step(session, { type: "confirm" });
    const { session: reviewed } = loop.step(session, { type: "review" });
    session = reviewed;
    addMessage(loop.isConcluded(session) ? "Design confirmed — ready to generate." : "Review found more to fix.", "spark");
  });

  async function init() {
    const { session: greeted, response } = loop.step(session, { type: "greet" });
    session = greeted;
    renderRoadmap();
    await renderResponse(response);
  }

  init();
})();


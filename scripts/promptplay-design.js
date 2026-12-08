/**
 * The PromptPlay design page: renders the roadmap and drives the spark loop. Phase 1 — the model
 * is a stub, not an LLM. The two points where a model plugs in are:
 *   - extraction — a user message → field updates (here, a tiny heuristic that fills the field the
 *     loop is nudging, or applies the field's default);
 *   - wording    — a response object → natural language (here, the response is rendered directly).
 *
 * The design is controllable because the roadmap is rendered by the deterministic validators
 * (promptplay/fields.js) and the loop is the finite-state machine (promptplay/loop.js): the stub
 * can ramble, but a field's status and the confirm gate are never the stub's to decide.
 */
(function () {
  if (typeof window === "undefined" || typeof document === "undefined") return;

  const schema = window.FyelanPromptPlaySchema;
  const fields = window.FyelanPromptPlayFields;
  const loop = window.FyelanPromptPlayLoop;
  const persona = window.FyelanPromptPlayPersona;
  const i18n = window.FyelanI18n;
  if (!schema || !fields || !loop || !persona) return;

  const doc = document;
  const chatLog = doc.getElementById("chat-log");
  const roadmapEl = doc.getElementById("roadmap");
  const progressEl = doc.getElementById("roadmap-progress");
  const confirmBtn = doc.getElementById("confirm");
  const input = doc.getElementById("user-input");
  const t = (key) => (i18n ? i18n.translate(doc.documentElement.lang, key) : key);

  // English labels for the roadmap (Phase 1; a language pack or the model localises these later).
  const FIELD_LABELS = {
    name: "Name", type: "Type", concept: "Concept", mechanic: "Core mechanic",
    board: "Board & layout", input: "Input", rules: "Rules", winlose: "Win & lose",
    scoring: "Scoring", difficulty: "Difficulty", pacing: "Pacing & bounds",
    screens: "Screens", sound: "Sound", randomness: "Randomness", theme: "Theme",
    feasibility: "Can this be built?",
  };

  // The default each field takes when Spark decides; content fields (name, concept, …) have none.
  const DEFAULT_UPDATES = {
    type: { "game.type": "single-player" },
    board: { "game.board": { layout: "grid", size: 9 } },
    input: { "game.input": "click" },
    winlose: { "rules.win": "You reach the goal.", "rules.lose": "You break a rule." },
    scoring: { "rules.scoring": { model: "score", rules: "Fewer mistakes and faster solves score higher." } },
    difficulty: { "game.config.difficulty": ["easy", "medium", "hard"] },
    pacing: { "limits.matchSeconds": 600 },
    screens: { "presentation.intro": { screen: "default", sound: "default" }, "presentation.outro": { screen: "default", sound: "default" } },
    sound: { "presentation.intro.sound": "default", "presentation.outro.sound": "default" },
    randomness: { "game.rng.seeded": true },
    theme: { "presentation.theme": "auto" },
  };

  // Free-text fields a user's message fills directly; everything else is filled by "Spark decides".
  const CONTENT_FIELDS = {
    name: "meta.name", concept: "meta.summary", mechanic: "rules.mechanic",
    rules: "rules.howToPlay",
  };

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

  /** The stub wording: a response object → a line in the chat. */
  function renderResponse(response) {
    switch (response.type) {
      case "greet":
        addMessage(response.text, "spark");
        break;
      case "nudge":
        addMessage(`Let's work on ${FIELD_LABELS[response.target] || response.target}.`, "spark");
        break;
      case "confirm-offer":
        addMessage(response.text, "spark");
        break;
      case "conclude-offer":
        addMessage("We've gone a few rounds without progress — want to save a draft and finish? You can come back anytime.", "spark");
        break;
      case "not-ready":
        addMessage(`Not quite — ${response.blockers.length} thing(s) still need work.`, "spark");
        break;
      case "confirmed":
        addMessage("Done — the design is ready to generate.", "spark");
        break;
      case "concluded":
        addMessage("Draft saved. Come back whenever you like to keep going.", "spark");
        break;
      default:
        break;
    }
  }

  function onUtterance(updates) {
    const { session: next, response } = loop.step(session, { type: "utterance", updates });
    session = next;
    addMessage(input.value.trim() || "…", "user");
    input.value = "";
    renderRoadmap();
    renderResponse(response);
  }

  // Extraction stub: a user message fills the field the loop is nudging, or applies its default.
  doc.getElementById("send").addEventListener("click", () => {
    const message = input.value.trim();
    if (!message) return;
    const target = session.lastNudge;
    const updates = {};
    if (target && CONTENT_FIELDS[target]) {
      updates[CONTENT_FIELDS[target]] = message;
    } else if (target && DEFAULT_UPDATES[target]) {
      Object.assign(updates, DEFAULT_UPDATES[target]);
    } else {
      onUtterance({}); // nothing to fill: a no-progress turn (the turn budget bounds this)
      return;
    }
    onUtterance(updates);
  });

  // "Spark decides" applies the current field's default (the guiding behaviour the user asked for).
  doc.getElementById("spark-decides").addEventListener("click", () => {
    const target = session.lastNudge;
    onUtterance(target && DEFAULT_UPDATES[target] ? DEFAULT_UPDATES[target] : {});
  });

  // The confirm gate: only enabled when every field is green (promptplay/fields.js).
  confirmBtn.addEventListener("click", () => {
    loop.step(session, { type: "confirm" });
    const { session: reviewed } = loop.step(session, { type: "review" });
    session = reviewed;
    addMessage(loop.isConcluded(session) ? "Design confirmed — ready to generate." : "Review found more to fix.", "spark");
  });

  function init() {
    const { session: greeted, response } = loop.step(session, { type: "greet" });
    session = greeted;
    renderRoadmap();
    renderResponse(response);
  }

  init();
})();


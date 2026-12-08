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
  const generate = window.FyelanPromptPlayGenerate;
  const i18n = window.FyelanI18n;
  if (!schema || !fields || !loop || !persona || !llm || !generate) return;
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

  // The generated game's live play area (the D25 hand-off): the deterministic baseline is *mounted*
  // here so a confirmed design is not just announced ("generated") but actually played. The engine's
  // pure verbs read only (state, dt, rng) (D6); only its `mount(doc, win)` touches the DOM, the
  // clock and Math.random — the same split scripts/games/<id>/ and scripts/room.js use. It is
  // mounted once: a second mount would start a second requestAnimationFrame loop (the engine does
  // not expose a stop), so re-mounting a later game is a deliberate future concern, not a default.
  let playArea = null;
  let mounted = false;

  /**
   * The minimal DOM the engine's `mount` expects: a tap surface, a score readout and a restart
   * button — the same ids scripts/promptplay-design.js' generated engine looks up. Created once and
   * appended to <main>; the inline styles keep this self-contained (no main.css change). Plain
   * English, matching the existing chat-message wording (the roadmap is the i18n'd half).
   */
  function ensurePlayArea() {
    if (playArea) return playArea;
    const section = doc.createElement("section");
    section.className = "section generated-play-section";
    section.id = "generated-play";
    section.innerHTML =
      '<div class="container">' +
      '<h2 class="design-sub">Play your generated game</h2>' +
      '<p class="generated-hint">A runnable baseline (honestly, not the finished game). Tap the surface to score — the match is bounded and ends on its own.</p>' +
      '<div id="game-surface" class="game-surface" role="button" aria-label="Tap to score" ' +
      'style="width:100%;min-height:160px;display:flex;align-items:center;justify-content:center;cursor:pointer;border:1px solid currentColor;border-radius:12px;background:rgba(128,128,128,.08);touch-action:manipulation;user-select:none">Tap to score</div>' +
      '<div id="game-score" class="game-score" aria-live="polite" style="font-size:2.5rem;font-weight:700;margin:.5rem 0">0</div>' +
      '<button id="game-restart" type="button" class="btn btn-outline btn-sm">Restart</button>' +
      "</div>";
    doc.querySelector("main").append(section);
    playArea = section;
    return section;
  }

  /**
   * Mount the confirmed design's baseline so the user can play it now. The local deterministic
   * generator the page always has yields the full package (including the engine); only that path
   * carries code to mount, so the baseline is what runs here and the specialised mechanic (a later
   * live hook) is not pretended to. Refused when the package is not valid (the generator decides,
   * never the generator self-reports — same as promptplay/fields.js).
   */
  function mountBaseline(spec) {
    if (mounted) return;
    const generated = generate.generatePackage(spec);
    if (!generated || !generated.ok) return; // the announcement already covered a failure; nothing to mount
    ensurePlayArea();
    mounted = true;
    generated.package.engine.mount(doc, window);
    if (playArea && playArea.scrollIntoView) playArea.scrollIntoView({ behavior: "smooth" });
  }

  function renderRoadmap() {
    const rm = fields.roadmap(session.spec);
    roadmapEl.replaceChildren();
    for (const { key, i18n: keyI18n } of schema.FIELD_KEYS) {
      const { status, reason } = rm.fields[key];
      const li = doc.createElement("li");
      li.className = `roadmap-item roadmap-${status}`;
      const label = doc.createElement("span");
      label.className = "roadmap-label";
      // The field label is i18n'd by the field's key (not a fixed English string), so the checklist
      // follows the current language. A missing key falls back to the provider's English label, then
      // the raw key. No data-i18n on the <li>: applyLanguage would otherwise overwrite the whole row
      // (label + status + reason) — re-render on a language switch instead (see init).
      const translated = t(keyI18n);
      label.textContent = translated === keyI18n ? FIELD_LABELS[key] || key : translated;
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
    if (loop.isConcluded(session)) {
      // The confirmed hand-off (D25): a confirmed design is generated into a game package.
      addMessage(t("pp.confirmGenerating"), "spark");
      generateGame(session.spec).then(renderGenerated);
    } else {
      addMessage(t("pp.reviewMore"), "spark");
    }
  });

  /**
   * Generation: the confirmed design → a game package (promptplay/generate.js). The live endpoint
   * (D25) returns the baseline; on any failure the page degrades to the local deterministic
   * generator — the same withFallback pattern as the model (D23), so a generation that cannot run
   * never blocks a confirmed design. Both paths return { ok, package } (or { ok:false, reason }).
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
      // Degrade to the deterministic baseline (the page always has it, no key needed). Project to the
      // same data shape the endpoint returns — the engine is code, rebuilt/used locally, not sent.
      const local = generate.generatePackage(spec);
      return local.ok
        ? { ok: true, kind: local.kind, manifest: local.package.manifest, ui: local.package.ui }
        : { ok: false, reason: local.reason };
    }
  }

  function renderGenerated(result) {
    if (!result || !result.ok) {
      addMessage(t("pp.couldntGenerate"), "spark");
      return;
    }
    const manifest = result.manifest;
    const name = manifest && manifest.name ? manifest.name : "your game";
    // Honest (D25): a generated package is a runnable baseline, not the finished, specialised game.
    addMessage(
      t("pp.generatedBaseline")
        .replace("{name}", name)
        .replace("{runtime}", manifest ? manifest.runtime : "browser-1"),
      "spark",
    );
    // The baseline is the deterministic generator the page always has — mount it so the user can
    // actually play it now (not just see "generated"). The full mechanic is a later live hook.
    mountBaseline(session.spec);
  }

  async function init() {
    const { session: greeted, response } = loop.step(session, { type: "greet" });
    session = greeted;
    // The checklist is added dynamically (after i18n.applyLanguage ran), so a language switch never
    // re-translates it — watch <html lang> and re-render to keep the dynamic half in-language too.
    if (doc.documentElement && "MutationObserver" in win) {
      new MutationObserver(() => renderRoadmap()).observe(doc.documentElement, {
        attributes: true,
        attributeFilter: ["lang"],
      });
    }
    renderRoadmap();
    await renderResponse(response);
  }

  init();
})();


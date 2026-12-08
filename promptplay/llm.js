/**
 * The PromptPlay model gateway: the two points where a model plugs in, as a swappable provider.
 *
 * A provider implements the hooks the design page calls; the loop (promptplay/loop.js) never calls
 * a provider directly — the page resolves one and feeds its output back into the skeleton. That
 * keeps the design controllable: a provider only proposes field updates and words a response, but a
 * field's status and the confirm gate are decided by promptplay/fields.js, never by the provider
 * (a stubbed or a live model alike).
 *
 *   - extraction — a user message → field updates (the { updates } fed to the loop);
 *   - wording    — a response object → natural language;
 *   - default    — the field a "Spark decides" tap fills (the guiding behaviour the user asked for).
 *
 * Phase 2-prep: the stub provider is the deterministic stand-in (works with no key, tested) and
 * the http provider is the interface a live model fills in (2b, on the evroc side — the key never
 * reaches the browser). `resolve` is the fallback chain (a provider that can't run falls back to the
 * next, finally the stub), and `withFallback` catches a provider that throws at call time.
 *
 * UMD so this is both `node --test`-able and usable in the browser (like promptplay/fields.js).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayLlm = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  /** The labels a provider uses to word a nudge; a live provider localises these, the stub does not. */
  const FIELD_LABELS = {
    name: "Name", type: "Type", concept: "Concept", mechanic: "Core mechanic",
    board: "Board & layout", input: "Input", rules: "Rules", winlose: "Win & lose",
    scoring: "Scoring", difficulty: "Difficulty", pacing: "Pacing & bounds",
    screens: "Screens", sound: "Sound", randomness: "Randomness", theme: "Theme",
    feasibility: "Can this be built?",
  };

  /**
   * The stub's reframe line (the no-key baseline): a gentle, family-facing redirect that declines
   * the blocked topic without echoing it and points to the next field. The live provider words the
   * same intent in the current locale; this is the deterministic stand-in it is measured against.
   */
  function reframeLine(response) {
    const target = response && response.target;
    const label = target ? FIELD_LABELS[target] || target : "the next part";
    return `I keep this a simple, family-friendly game — let's work on ${label} instead.`;
  }

  /** The default each field takes on a "Spark decides" tap; content fields (name, concept, …) have none. */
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

  /** Free-text fields a user's message fills directly; everything else is filled by a default. */
  const CONTENT_FIELDS = {
    name: "meta.name", concept: "meta.summary", mechanic: "rules.mechanic",
    rules: "rules.howToPlay",
  };

  /**
   * The deterministic stand-in. It proposes field updates and words responses without a model, so
   * the whole design page runs with no key and the loop is fully exercised — the honest fallback
   * that is also the tested baseline a live provider is measured against.
   */
  const stubProvider = {
    name: "stub",
    available() {
      return true;
    },
    // A user message fills the field the loop is nudging: a content field with the text, or a
    // defaultable field with its default. Nothing to fill → {} → a no-progress turn (the budget
    // bounds this, the loop decides it).
    extract(_spec, message, session) {
      const target = session.lastNudge;
      const updates = {};
      if (target && CONTENT_FIELDS[target]) {
        updates[CONTENT_FIELDS[target]] = message;
      } else if (target && DEFAULT_UPDATES[target]) {
        Object.assign(updates, DEFAULT_UPDATES[target]);
      }
      return updates;
    },
    defaultFor(target) {
      return (target && DEFAULT_UPDATES[target]) ? DEFAULT_UPDATES[target] : {};
    },
    // A response object → a chat line. Returns null for a type the stub does not speak.
    word(response) {
      switch (response.type) {
        case "greet":
          return { text: response.text, kind: "spark" };
        case "nudge":
          return { text: `Let's work on ${FIELD_LABELS[response.target] || response.target}.`, kind: "spark" };
        case "confirm-offer":
          return { text: response.text, kind: "spark" };
        case "conclude-offer":
          return { text: "We've gone a few rounds without progress — want to save a draft and finish? You can come back anytime.", kind: "spark" };
        case "not-ready":
          return { text: `Not quite — ${(response.blockers || []).length} thing(s) still need work.`, kind: "spark" };
        case "reframe":
          // A gentle, in-language-agnostic redirect: the blocked topic is declined without echoing
          // it (the category is a safe name, not the user's words), and the nudge points to the
          // next field so the conversation keeps guiding. The live provider words it in the locale.
          return { text: reframeLine(response), kind: "spark" };
        case "confirmed":
          return { text: "Done — the design is ready to generate.", kind: "spark" };
        case "concluded":
          return { text: "Draft saved. Come back whenever you like to keep going.", kind: "spark" };
        default:
          return null;
      }
    },
  };

  /**
   * The live provider (2b): a model the design page calls over the Worker's design API
   * (`/api/design/llm`). The Worker holds the key and calls evroc's inference — the key never
   * reaches the browser (D23): the client only sends the design context, the Worker does the model
   * call. `available` is false without a key, so `resolve` falls through to the stub. The hooks are
   * async (they fetch); `withFallback` degrades a rejected call to the stub, so a flaky model never
   * reaches the UI.
   */
  function httpProvider({ endpoint = "/api/design/llm", getLanguage = () => undefined } = {}) {
    async function call(body) {
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`design llm ${response.status}`);
      return response.json();
    }
    return {
      name: "http",
      available({ key } = {}) {
        return Boolean(key);
      },
      // The Worker returns { updates } for an extract; the hook returns the updates object (as the
      // stub does), so the loop can apply it without knowing which provider answered.
      extract: async (spec, message, session) => {
        const result = await call({
          kind: "extract", spec, message,
          lastNudge: session.lastNudge, language: getLanguage(),
        });
        return result.updates || {};
      },
      // "Spark decides" applies a field's default — a deterministic value, no model needed.
      defaultFor(target) {
        return DEFAULT_UPDATES[target] || {};
      },
      // The Worker returns { text, kind } for a word; the hook returns it (as the stub does).
      word: async (response, session) => {
        const result = await call({
          kind: "word", response,
          lastNudge: session.lastNudge, language: getLanguage(),
        });
        return { text: result.text || "", kind: result.kind || "spark" };
      },
      endpoint,
    };
  }

  /**
   * The fallback chain: the first provider in the list that is available for the key, else the
   * stub. This is how the design page stays up when a live model is absent or down — it degrades
   * to the stub, which is also the tested baseline.
   */
  function resolve({ providers = [], key } = {}) {
    for (const provider of providers) {
      try {
        if (provider && provider.available({ key })) return provider;
      } catch {
        // an unavailable/throwing provider is skipped; the chain continues
      }
    }
    return stubProvider;
  }

  /**
   * Wrap a provider so a throw at call time falls back to the stub. The contract the UI relies on:
   * the design page never sees an error — a model that is flaky degrades to the stub, and a red
   * field stays a red field (the stub's extract only proposes updates; fields.js decides status).
   */
  function withFallback(provider) {
    return {
      name: provider && provider.name,
      available: provider.available,
      // The provider's hooks may be async (the live one fetches); await works on a sync result too,
      // so the stub and the live provider share this same guarded shape.
      extract: async (spec, message, session) => {
        try {
          return await provider.extract(spec, message, session);
        } catch {
          return await stubProvider.extract(spec, message, session);
        }
      },
      defaultFor: (target) => {
        try {
          return provider.defaultFor(target);
        } catch {
          return stubProvider.defaultFor(target);
        }
      },
      word: async (response, session) => {
        try {
          return await provider.word(response, session);
        } catch {
          return await stubProvider.word(response, session);
        }
      },
      // kept so a caller can tell which provider is active
      provider,
    };
  }

  return {
    FIELD_LABELS,
    DEFAULT_UPDATES,
    CONTENT_FIELDS,
    stubProvider,
    httpProvider,
    resolve,
    withFallback,
  };
});


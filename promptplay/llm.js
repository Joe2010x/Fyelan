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
  const api = factory(
    typeof module !== "undefined" ? require("./phrases.js") : root.FyelanPromptPlayPhrases,
    typeof module !== "undefined" ? require("./knowledge.js") : root.FyelanPromptPlayKnowledge,
    typeof module !== "undefined" ? require("./brief.js") : root.FyelanPromptPlayBrief,
  );
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayLlm = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (phrases, knowledge, brief) {
  /**
   * The English field labels the model prompts use (src/design-llm.js reads them from the same
   * table). The deterministic path uses the localised labels from phrases.js instead.
   */
  const FIELD_LABELS = phrases.FIELD_LABELS.en;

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
    name: "meta.name", concept: "meta.summary", mechanic: "rules.mechanic", rules: "rules.howToPlay",
  };

  /** The "yes, I know it" line plus the follow-up question — never a preset before the user agrees. */
  function answerLine(game, lang) {
    const name = knowledge.name(game, lang);
    return `${phrases.text(lang, "knowGame", { name, summary: knowledge.summary(game, lang) })} ` +
      phrases.text(lang, "askDesign", { name });
  }

  /** The "I filled it in" line for a preset the user asked for (or agreed to). */
  function foundLine(game, preset, lang) {
    return phrases.text(lang, "found", {
      name: knowledge.name(game, lang),
      summary: knowledge.summary(game, lang),
      filled: preset.fields.length,
    });
  }

  /**
   * The provenance of a whole preset: every path it writes is the *catalogue's* decision, not the
   * user's, so the loop's ledger records it as a proposal (promptplay/ledger.js, D37).
   */
  function presetSources(preset) {
    const sources = {};
    for (const path of Object.keys(preset.updates)) sources[path] = "preset";
    return sources;
  }

  /**
   * Phrases that mean "you choose" — the only case a defaultable field takes its default. Anything
   * else at a defaultable step is acknowledged honestly rather than silently overwritten.
   */
  const DEFAULT_INTENT = /随便|你定|你选|都可以|随你|默认|surprise me|anything|you (?:decide|choose)|whatever|default/i;

  /** Size/look refinement phrases (D55): "too big" / "a bit smaller" map to a numeric base change. */
  const REFINE_BIGGER = /(太小|小了|大一点|大点|更大|放大|大一些|too small|too tiny|bigger|larger|make it bigger)/i;
  const REFINE_SMALLER = /(太大|大了|小一点|小点|更小|缩小|小一些|too big|too large|smaller|make it smaller|shrink)/i;

  /** Background hints the deterministic path turns into an explicit assumption (never a field value). */
  const GROUP_HINT = /(聚会|朋友|家人|几个人|多人轮着|family|friends|party|kids|孩子)/i;

  /**
   * The numeric part of "too big / a bit smaller" (D55): a sparse override of the derived baseline,
   * clamped by the brief module. The reply names the change, so the user sees the number too.
   */
  function refineBase(spec, message, lang) {
    const text = String(message || "");
    const direction = REFINE_SMALLER.test(text) ? -1 : REFINE_BIGGER.test(text) ? 1 : 0;
    if (direction === 0 || !brief) return null;
    const current = brief.baseFor(spec);
    const scale = (value, min, max, factor) => Math.min(max, Math.max(min, Math.round(value * factor)));
    const cellPx = scale(current.cell.px, 16, 128, direction < 0 ? 0.85 : 1.15);
    const widthPx = scale(current.surface.maxWidthPx, 160, 1280, direction < 0 ? 0.9 : 1.1);
    const heightPx = scale(current.surface.maxHeightPx, 160, 1280, direction < 0 ? 0.9 : 1.1);
    const patch = { cell: { px: cellPx }, surface: { maxWidthPx: widthPx, maxHeightPx: heightPx } };
    return {
      base: brief.mergeBase(spec && spec.brief ? spec.brief.base : {}, patch),
      change: `cell ${current.cell.px}px → ${cellPx}px, surface ${current.surface.maxWidthPx}px → ${widthPx}px`,
      lang,
    };
  }

  /** A group/party hint in the user's own words becomes one explicit assumption (D55). */
  function groupAssumption(message, lang) {
    if (!GROUP_HINT.test(String(message || ""))) return {};
    return {
      assumptions: [{
        text: phrases.text(lang, "assumeParty"),
        about: "audience",
        confidence: 0.6,
        basis: String(message || "").slice(0, 120),
        confirmed: false,
      }],
    };
  }

  /**
   * The deterministic stand-in. It proposes field updates and words responses without a model, so
   * the whole design page runs with no key and the loop is fully exercised — the honest fallback
   * that is also the tested baseline a live provider is measured against.
   *
   * `turn` is the conversational path: it understands a classic game (promptplay/knowledge.js) and
   * fills a whole preset at once, answers the current step, or says plainly that it did not catch a
   * detail — instead of stuffing the user's question into the next field one at a time.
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
    /**
     * One conversational turn without a model: a recognized game fills its preset in one go, an
     * answer to the current step fills that field, "you choose" applies the default, and anything
     * else is met with an honest "I did not catch a new detail". The reply is in the user's language.
     */
    turn(spec, message, session) {
      const lang = phrases.detect(message, (session && session.language) || "en");
      const text = message == null ? "" : String(message);
      const game = knowledge.match(text);
      const pending = session && session.pendingGame ? knowledge.byKind(session.pendingGame) : null;
      const intent = knowledge.designIntent(text);

      // A bug report ("movement doesn't work") is answered with a guiding question, never stored
      // as the next field's value.
      if (!intent && knowledge.isBugReport(text)) {
        return {
          updates: {},
          reply: phrases.text(lang, "bugReport"),
          replyOnly: true,
          language: lang,
          // The page offers the generated-code review on this flag: the model cannot fix engine
          // code, so the honest next step is to let the user point at a line (D46).
          bugReport: true,
        };
      }

      // A size/look refinement (D55) is a *number* change to the scale baseline, not a new field:
      // "too big / a bit smaller" moves cell.px and the surface, and says so in the reply.
      const refined = refineBase(spec, text, lang);
      if (refined) {
        return {
          updates: { "brief.base": refined.base },
          // The user asked for it, so the override is their decision (not a proposal).
          sources: { "brief.base": "user" },
          reply: phrases.text(lang, "refined", { change: refined.change }),
          language: lang,
        };
      }

      // A named game without an explicit "make it" is a question to answer first — never a preset
      // applied on the user's behalf. The answer asks whether to design it; a later "yes" fills it.
      if (game && !intent) {
        return { updates: {}, reply: answerLine(game, lang), pendingGame: game.kind, language: lang };
      }
      if (game && intent) {
        const preset = knowledge.preset(game, lang);
        return {
          updates: preset.updates,
          sources: presetSources(preset),
          reply: foundLine(game, preset, lang),
          pendingGame: null,
          language: lang,
          ...groupAssumption(text, lang),
        };
      }
      // A yes to the pending question fills the game it was about; another question is answered.
      if (pending && knowledge.isAffirmative(text)) {
        const preset = knowledge.preset(pending, lang);
        return {
          updates: preset.updates,
          sources: presetSources(preset),
          reply: foundLine(pending, preset, lang),
          pendingGame: null,
          language: lang,
          ...groupAssumption(text, lang),
        };
      }
      if (pending && knowledge.isQuestion(text)) {
        const name = knowledge.name(pending, lang);
        return {
          updates: {},
          reply: `${phrases.text(lang, "gameHowTo", { name, howToPlay: knowledge.howToPlay(pending, lang) })} ` +
            phrases.text(lang, "askDesign", { name }),
          pendingGame: pending.kind,
          language: lang,
        };
      }
      const target = session && session.lastNudge;
      // A general game question ("what games do you know?") is answered, never stored as a field
      // value — unless it is the "you choose" phrase at a defaultable step.
      if (!game && !pending && !intent && knowledge.isQuestion(text)) {
        const wantsDefault = Boolean(target && DEFAULT_UPDATES[target] && DEFAULT_INTENT.test(text));
        if (!wantsDefault) {
          return {
            updates: {},
            reply: phrases.text(lang, "knownGames", { games: knowledge.gamesText(lang) }),
            replyOnly: true,
            language: lang,
          };
        }
      }
      if (target && CONTENT_FIELDS[target]) {
        const value = String(message == null ? "" : message).trim();
        if (value) {
          const path = CONTENT_FIELDS[target];
          return {
            updates: { [path]: value },
            // The user typed it, so the ledger records a decision, not a proposal.
            sources: { [path]: "user" },
            reply: phrases.text(lang, "ack", { fieldKey: target }),
            language: lang,
            ...groupAssumption(text, lang),
          };
        }
      }
      if (target && DEFAULT_UPDATES[target] && DEFAULT_INTENT.test(String(message || ""))) {
        const sources = {};
        for (const path of Object.keys(DEFAULT_UPDATES[target])) sources[path] = "default";
        return {
          updates: Object.assign({}, DEFAULT_UPDATES[target]),
          // "You decide" is the user delegating the choice, which is still their decision.
          sources,
          reply: phrases.text(lang, "default", { fieldKey: target }),
          language: lang,
        };
      }
      return {
        updates: {},
        reply: phrases.text(lang, "unchanged"),
        language: lang,
        // A substantive note that maps to no field is kept as a remark instead of dropped (D55).
        ...(text.trim().length >= 8 && !knowledge.isQuestion(text)
          ? { remarks: [{ text: text.trim().slice(0, 500), source: "user", kind: "remark" }] }
          : {}),
      };
    },
    // A response object → a chat line. Returns null for a type the stub does not speak. The phrase
    // key travels with the line so the page can re-word it (not just retranslate) on a language switch.
    word(response, session) {
      const lang = phrases.locale((session && session.language) || "en");
      const line = (key, params) => ({
        text: phrases.text(lang, key, params),
        kind: "spark",
        phrase: { key, params: params || {} },
      });
      switch (response.type) {
        case "greet":
          return { text: response.text || phrases.text(lang, "greet"), kind: "spark" };
        case "nudge":
        case "re-nudge":
          return response.target ? line("nudge", { fieldKey: response.target }) : line("noIdea");
        case "confirm-offer":
          return line("confirmOffer");
        case "review-needed":
          return line("reviewNeeded", { count: (response.fields || []).length });
        case "accepted":
          return line("accepted");
        case "conclude-offer":
          return line("conclude");
        case "not-ready":
          return line("notReady", { count: (response.blockers || []).length });
        case "reframe":
          return response.target ? line("reframe", { fieldKey: response.target }) : line("reframeNext");
        case "confirmed":
          return line("confirmed");
        case "concluded":
          return line("concluded");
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
          lastNudge: session && session.lastNudge,
          language: (session && session.language) || getLanguage(),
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
          lastNudge: session && session.lastNudge,
          language: (session && session.language) || getLanguage(),
          detected: session && session.detected,
        });
        return { text: result.text || "", kind: result.kind || "spark" };
      },
      // One conversational turn: the model sees the design, the remaining fields, the recent
      // history and the user's language, and returns both field updates and a spoken reply. Both
      // are still proposals: the loop/validators decide the status of every field.
      // The Worker answers this with two model calls — a JSON note-taker, then a plain-text voice —
      // so a long reply can never truncate the structured output above it (D35). A provider's
      // `{updates, reply}` contract is unchanged.
      turn: async (spec, message, session) => {
        const result = await call({
          kind: "turn", spec, message,
          lastNudge: session && session.lastNudge,
          language: (session && session.language) || getLanguage(),
          detected: session && session.detected,
          pendingGame: session && session.pendingGame,
          history: (session && session.history) || [],
          remaining: (session && session.remaining) || [],
          // The design review's findings (D41), so the voice can mention one instead of ignoring it.
          review: (session && session.review) || [],
          // Questions the build step bounced back (D55), so the voice can ask them in its own words.
          pendingQuestions: (session && session.pendingQuestions) || [],
        });
        return {
          updates: result.updates || {},
          reply: typeof result.reply === "string" ? result.reply : "",
          language: result.language,
          // The two new channels (D55): assumptions (guesses) and remarks (notes that fit no field).
          assumptions: Array.isArray(result.assumptions) ? result.assumptions : [],
          remarks: Array.isArray(result.remarks) ? result.remarks : [],
        };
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
   *
   * `onError` is an optional observer (the page uses it to stop retrying a dead model for the rest
   * of the session). Reporting must never itself break the fallback, so its own throw is swallowed.
   */
  function withFallback(provider, { onError } = {}) {
    const degrade = (hook, error) => {
      try {
        if (typeof onError === "function") onError(error, hook);
      } catch {
        // a broken reporter is not a broken page
      }
    };
    return {
      name: provider && provider.name,
      available: provider.available,
      // The provider's hooks may be async (the live one fetches); await works on a sync result too,
      // so the stub and the live provider share this same guarded shape.
      extract: async (spec, message, session) => {
        try {
          return await provider.extract(spec, message, session);
        } catch (error) {
          degrade("extract", error);
          return await stubProvider.extract(spec, message, session);
        }
      },
      defaultFor: (target) => {
        try {
          return provider.defaultFor(target);
        } catch (error) {
          degrade("defaultFor", error);
          return stubProvider.defaultFor(target);
        }
      },
      word: async (response, session) => {
        try {
          return await provider.word(response, session);
        } catch (error) {
          degrade("word", error);
          return await stubProvider.word(response, session);
        }
      },
      // A provider that only offers extract/word still works: the turn is the extraction (the page
      // then words the loop's response with `word`). A failed turn degrades exactly like the rest.
      turn: async (spec, message, session) => {
        try {
          if (typeof provider.turn === "function") return await provider.turn(spec, message, session);
          return { updates: (await provider.extract(spec, message, session)) || {} };
        } catch (error) {
          degrade("turn", error);
          return await stubProvider.turn(spec, message, session);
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


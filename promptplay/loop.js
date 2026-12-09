/**
 * The spark loop: the conversation state machine that governs a design session. This is the
 * "loop" — GREET → COLLECT ↔ WAIT → (no progress / timeout) STALL → (all green) CONFIRM → REVIEW
 * → EXIT. The model is the *voice*; this FSM is the *skeleton*.
 *
 * The contract that keeps the experience human but controllable:
 *   - a turn is only *progress* if a field moves toward green (or a red is fixed); the model can
 *     ramble, but a turn that changes no status advances nothing — that is the anti-drift gate,
 *     the same gate that blocks an injected instruction from moving the design;
 *   - the turn budget (3–5, level-gated) bounds the stall: N consecutive no-progress turns and the
 *     agent offers to conclude, never looping forever;
 *   - a turn never ends silently: it always nudges to the most important remaining field, so the
 *     agent is guiding ("一步一步"), not waiting passively;
 *   - the confirm gate is `every field green` (promptplay/fields.js), so the model cannot
 *     self-report completion; a red stays red until it is genuinely fixed.
 *
 * The model plugs in at exactly two points, both pure hooks the client or a later LLM fills:
 *   - extraction — a user utterance → field updates (the { updates } an event carries);
 *   - wording    — a response object → natural language (Phase 1 renders the response directly).
 *
 * UMD; depends on the schema, the field validators and the persona (greeting + turn budget).
 */
(function (root, factory) {
  const api = factory(
    typeof module !== "undefined" ? require("./schema.js") : root.FyelanPromptPlaySchema,
    typeof module !== "undefined" ? require("./fields.js") : root.FyelanPromptPlayFields,
    typeof module !== "undefined" ? require("./persona.js") : root.FyelanPromptPlayPersona,
    typeof module !== "undefined" ? require("./safety.js") : root.FyelanPromptPlaySafety,
  );
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayLoop = api;
})(
  typeof globalThis !== "undefined" ? globalThis : this,
  function (schema, fields, persona, safety) {
    const { FIELD_KEYS, clone } = schema;
    const { roadmap } = fields;
    const { GREET, turnBudgetForLevel } = persona;

    /**
     * A fresh session in the "greet" phase. The caller steps a "greet" event to get the greeting
     * and move to "wait". `spec` is cloned so the session never mutates the caller's spec.
     *
     * `language` and `greeting` are presentation hints the page passes in (the loop itself never
     * translates): the greeting is the already-localised `pp.greeting` line, and the language lets
     * the deterministic provider answer in the user's locale.
     */
    function createSession({ spec, level = 1, turnBudget, language = "en", greeting } = {}) {
      const budget = turnBudget == null ? turnBudgetForLevel(level) : turnBudget;
      return {
        phase: "greet",
        spec: clone(spec),
        level,
        turnBudget: budget,
        language,
        greeting,
        turnCount: 0,
        turnsSinceProgress: 0,
        lastNudge: null,
        draft: false,
        confirmed: false,
      };
    }

    /** Set dotted-path values on a spec (the extraction hook's output, applied by the skeleton). */
    function applyUpdates(spec, updates) {
      for (const [path, value] of Object.entries(updates || {})) {
        const parts = path.split(".");
        let node = spec;
        for (let i = 0; i < parts.length - 1; i++) {
          if (node[parts[i]] == null || typeof node[parts[i]] !== "object") node[parts[i]] = {};
          node = node[parts[i]];
        }
        node[parts[parts.length - 1]] = value;
      }
      return spec;
    }

    /** Progress = a field gained green, or a red/yellow blocker was resolved. */
    function progressed(before, after) {
      return (
        after.counts.green > before.counts.green ||
        after.counts.red < before.counts.red ||
        after.counts.yellow < before.counts.yellow
      );
    }

    /** The field to nudge: reds first, then yellows, then empties — each in checklist priority. */
    function pickNudge(rm) {
      for (const status of ["red", "yellow"]) {
        const match = rm.blockers.find((blocker) => blocker.status === status);
        if (match) return match.key;
      }
      const empty = FIELD_KEYS.find(({ key }) => rm.fields[key].status === "empty");
      return empty ? empty.key : null;
    }

    function handleGreet(session) {
      return {
        session: { ...session, phase: "wait", turnCount: 1, lastNudge: pickNudge(roadmap(session.spec)) },
        response: { type: "greet", text: session.greeting || GREET },
      };
    }

    function handleUtterance(session, event) {
      // The content guardrail (D24): a proposed value is gated before it can touch the spec. A
      // blocked value is dropped — it advances nothing — so the field stays red/empty (no
      // progress) and the turn is a no-progress turn (the turn budget bounds a run of them). The
      // safe values still apply, so a mixed utterance keeps the parts that are fine.
      const { safe, blocked } = safety.gate(event.updates);
      const before = roadmap(session.spec);
      // Clone first so applying the updates never mutates the session's spec (step must be pure).
      const spec = applyUpdates(clone(session.spec), safe);
      const after = roadmap(spec);
      const didProgress = progressed(before, after);
      const next = {
        ...session,
        spec,
        turnCount: session.turnCount + 1,
        turnsSinceProgress: didProgress ? 0 : session.turnsSinceProgress + 1,
      };

      // A blocked value never entered the spec, so instead of a plain nudge the response is a
      // reframe (the word hook words a gentle, in-language redirect to the next field). The safe
      // part still guided the roadmap; only the chat line changes.
      const reframe = (response) =>
        blocked.length > 0 ? { ...response, type: "reframe", category: blocked[0].category } : response;

      // The confirm gate: every field green. The model cannot get here by self-reporting.
      if (after.isComplete) {
        return {
          session: { ...next, phase: "confirm" },
          response: reframe({ type: "confirm-offer", text: "everything checks out — shall I confirm?" }),
        };
      }
      // The turn budget bounds the stall: no progress for `turnBudget` turns → offer to conclude.
      if (next.turnsSinceProgress >= session.turnBudget) {
        return {
          session: { ...next, phase: "stall" },
          response: reframe({ type: "conclude-offer", reason: "no progress", draft: true }),
        };
      }
      // Otherwise guide to the most important remaining field.
      const target = pickNudge(after);
      return {
        session: { ...next, phase: "wait", lastNudge: target },
        response: reframe({ type: "nudge", target, status: target ? after.fields[target].status : null }),
      };
    }

    function handleTimeout(session) {
      const next = { ...session, turnsSinceProgress: session.turnsSinceProgress + 1 };
      if (next.turnsSinceProgress >= session.turnBudget) {
        return {
          session: { ...next, phase: "stall" },
          response: { type: "conclude-offer", reason: "timeout", draft: true },
        };
      }
      const target = pickNudge(roadmap(session.spec));
      return {
        session: { ...next, phase: "stall" },
        response: { type: "re-nudge", target, reason: "timeout" },
      };
    }

    function handleConfirm(session) {
      const rm = roadmap(session.spec);
      if (!rm.isComplete) {
        return {
          session: { ...session, phase: "collect" },
          response: { type: "not-ready", blockers: rm.blockers },
        };
      }
      return { session: { ...session, phase: "review" }, response: { type: "confirm", blockers: [] } };
    }

    function handleReview(session) {
      const rm = roadmap(session.spec);
      if (!rm.isComplete) {
        return {
          session: { ...session, phase: "collect" },
          response: { type: "review-fail", blockers: rm.blockers },
        };
      }
      return {
        session: { ...session, phase: "exit", confirmed: true, draft: true },
        response: { type: "confirmed", spec: session.spec },
      };
    }

    function handleConclude(session) {
      return {
        session: { ...session, phase: "exit", draft: true },
        response: { type: "concluded", draft: true, spec: session.spec },
      };
    }

    function handleQuit(session) {
      return {
        session: { ...session, phase: "exit", draft: true },
        response: { type: "quit", draft: true, spec: session.spec },
      };
    }

    /**
     * Advance the session by one event and return the new session and the response to render.
     * Pure: it never mutates the session (a fresh object is returned), so a whole session can be
     * exercised in `node --test` with no clock, no network and no model.
     */
    function step(session, event) {
      switch (event.type) {
        case "greet":
          return handleGreet(session);
        case "utterance":
          return handleUtterance(session, event);
        case "timeout":
          return handleTimeout(session);
        case "confirm":
          return handleConfirm(session);
        case "review":
          return handleReview(session);
        case "conclude":
          return handleConclude(session);
        case "quit":
          return handleQuit(session);
        default:
          return { session, response: { type: "no-op" } };
      }
    }

    function isConcluded(session) {
      return session.phase === "exit";
    }

    return {
      createSession,
      step,
      isConcluded,
      applyUpdates,
    };
  },
);


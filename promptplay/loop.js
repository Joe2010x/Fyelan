/**
 * The spark loop: the conversation state machine that governs a design session. This is the
 * "loop" — GREET → COLLECT ↔ WAIT → (no progress / timeout) STALL → (all green + nothing proposed)
 * CONFIRM → REVIEW → EXIT. The model is the *voice*; this FSM is the *skeleton*.
 *
 * The contract that keeps the experience human but controllable:
 *   - a turn is only *progress* if a field moves toward green (or a red is fixed); the model can
 *     ramble, but a turn that changes no status advances nothing — that is the anti-drift gate,
 *     the same gate that blocks an injected instruction from moving the design;
 *   - the turn budget (3–5, level-gated) bounds the stall: N consecutive no-progress turns and the
 *     agent offers to conclude, never looping forever;
 *   - a turn never ends silently: it always nudges to the most important remaining field, so the
 *     agent is guiding ("一步一步"), not waiting passively;
 *   - the confirm gate is two facts, not one: `every field green` (promptplay/fields.js) **and**
 *     `no gate field merely proposed` (promptplay/ledger.js). Green content the agent wrote is a
 *     draft, not the user's decision — the ledger records who decided what, and only the user can
 *     confirm a proposal (they type the value, tap "you decide", or accept it with an `accept`
 *     event). The model can never confirm anything, whatever it says.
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
    typeof module !== "undefined" ? require("./ledger.js") : root.FyelanPromptPlayLedger,
    typeof module !== "undefined" ? require("./planner.js") : root.FyelanPromptPlayPlanner,
    typeof module !== "undefined" ? require("./brief.js") : root.FyelanPromptPlayBrief,
  );
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayLoop = api;
})(
  typeof globalThis !== "undefined" ? globalThis : this,
  function (schema, fields, persona, safety, ledgerOf, planner, brief) {
    const { clone } = schema;
    const { roadmap } = fields;
    const { GREET, turnBudgetForLevel } = persona;

    /**
     * A fresh session in the "greet" phase. The caller steps a "greet" event to get the greeting
     * and move to "wait". `spec` and `ledger` are cloned so the session never mutates the caller's.
     *
     * `language` and `greeting` are presentation hints the page passes in (the loop itself never
     * translates): the greeting is the already-localised `pp.greeting` line, and the language lets
     * the deterministic provider answer in the user's locale.
     *
     * The `ledger` is who decided what (promptplay/ledger.js). A session created without one starts
     * empty, so a gate field with content but no record is *proposed* — the conservative default.
     */
    function createSession({ spec, level = 1, turnBudget, language = "en", greeting, ledger } = {}) {
      const budget = turnBudget == null ? turnBudgetForLevel(level) : turnBudget;
      const fresh = clone(spec);
      // An old draft saved before the brief existed gets a complete, empty one (D55), so a later
      // brief write never leaves a half-shaped object the draft validator would refuse.
      if (brief && fresh && typeof fresh === "object" && !Array.isArray(fresh)) {
        fresh.brief = brief.normalize(fresh.brief);
      }
      return {
        phase: "greet",
        spec: fresh,
        ledger: ledgerOf.clone(ledger),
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
      const entries = Object.entries(updates || {});
      // A brief write normalises the brief first (D55): an old spec may have none, and a partial
      // object must never reach the draft validator.
      if (brief && entries.some(([path]) => path.startsWith("brief.")) && spec && typeof spec === "object") {
        spec.brief = brief.normalize(spec.brief);
      }
      for (const [path, value] of entries) {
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

    /**
     * A brief write counts as progress too (D55): an assumption recorded, a remark resolved, the
     * audience/experience/base set. Quotes alone do not — every message carries its own words, and
     * counting them would let a conversation drift without ever spending the turn budget.
     */
    function briefProgressed(beforeSpec, afterSpec) {
      if (!brief) return false;
      const a = brief.normalize(beforeSpec && beforeSpec.brief);
      const b = brief.normalize(afterSpec && afterSpec.brief);
      if (a.audience !== b.audience || a.experience !== b.experience) return true;
      if (a.nonGoals.length !== b.nonGoals.length || a.conventions.length !== b.conventions.length) return true;
      if (JSON.stringify(a.base) !== JSON.stringify(b.base)) return true;
      if (a.assumptions.length !== b.assumptions.length) return true;
      if (a.remarks.length !== b.remarks.length || a.openQuestions.length !== b.openQuestions.length) return true;
      const confirmedBefore = a.assumptions.filter((entry) => entry.confirmed).length;
      const confirmedAfter = b.assumptions.filter((entry) => entry.confirmed).length;
      if (confirmedAfter > confirmedBefore) return true;
      const resolvedBefore = a.remarks.filter((entry) => entry.resolved).length + a.openQuestions.filter((entry) => entry.resolved).length;
      const resolvedAfter = b.remarks.filter((entry) => entry.resolved).length + b.openQuestions.filter((entry) => entry.resolved).length;
      return resolvedAfter > resolvedBefore;
    }

    /**
     * The field to nudge: delegated to the planner (promptplay/planner.js). It follows the thread the
     * last turn opened, re-asks an unanswered question instead of changing the subject, and otherwise
     * works the main line in *design* order (a board needs a mechanic; a title comes last). The loop
     * no longer hard-codes "name first" — that was the form-filling feel (D39).
     */
    function pickNudge(rm, session, touched) {
      return planner.nextTarget(rm, {
        lastNudge: session ? session.lastNudge : null,
        touched,
      });
    }

    function handleGreet(session) {
      return {
        session: { ...session, phase: "wait", turnCount: 1, lastNudge: pickNudge(roadmap(session.spec), session) },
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
      const didProgress = progressed(before, after) || briefProgressed(session.spec, spec);
      const paths = Object.keys(safe);
      // Who decided what: a value the user typed is theirs, a value the model or a preset wrote is a
      // proposal until they accept it (promptplay/ledger.js). Only the paths that were actually
      // applied are recorded — a blocked value never enters the ledger either.
      const ledger = ledgerOf.record(session.ledger, {
        paths,
        source: event.source || "assistant",
        sources: event.sources,
      });
      // What this turn decided is the thread the next question should come from (promptplay/planner.js).
      const touched = ledgerOf.touchedKeys(paths);
      const next = {
        ...session,
        spec,
        ledger,
        turnCount: session.turnCount + 1,
        turnsSinceProgress: didProgress ? 0 : session.turnsSinceProgress + 1,
      };

      // A blocked value never entered the spec, so instead of a plain nudge the response is a
      // reframe (the word hook words a gentle, in-language redirect to the next field). The safe
      // part still guided the roadmap; only the chat line changes.
      const reframe = (response) =>
        blocked.length > 0 ? { ...response, type: "reframe", category: blocked[0].category } : response;

      // The confirm gate has two halves, and both must hold: every field green (the validators) and
      // no gate field merely proposed (the ledger). An all-green design the agent wrote is a draft,
      // not a decision — offering to generate it here is the "I decided for you" failure (D37).
      if (after.isComplete) {
        const waiting = ledgerOf.proposedKeys(ledger, after);
        if (waiting.length > 0) {
          return {
            session: { ...next, phase: "wait" },
            response: reframe({ type: "review-needed", fields: waiting }),
          };
        }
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
      const target = pickNudge(after, session, touched);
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
      const target = pickNudge(roadmap(session.spec), session);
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
      // Green is not enough: a gate field the agent wrote is still the agent's proposal (D37).
      const waiting = ledgerOf.proposedKeys(session.ledger, rm);
      if (waiting.length > 0) {
        return { session, response: { type: "review-needed", fields: waiting } };
      }
      return { session: { ...session, phase: "review" }, response: { type: "confirm", blockers: [] } };
    }

    /**
     * Accept proposals: the user says "yes, those are mine". `keys` restricts it to specific fields
     * (a row-level accept); omitting it accepts every outstanding proposal.
     *
     * This is the only way a proposed gate field becomes confirmed, together with the user typing the
     * value themselves — the model can never do it, which is the whole point of the ledger.
     */
    function handleAccept(session, event) {
      const rm = roadmap(session.spec);
      const keys = Array.isArray(event.keys) && event.keys.length > 0
        ? event.keys
        : ledgerOf.proposedKeys(session.ledger, rm);
      const ledger = ledgerOf.confirm(session.ledger, keys);
      const waiting = ledgerOf.proposedKeys(ledger, rm);
      const ready = waiting.length === 0 && rm.isComplete;
      return {
        // Confirming the last proposal with a complete checklist lands in "confirm", exactly as an
        // all-confirmed utterance would — the user has nothing left to decide before generating.
        session: ready ? { ...session, ledger, phase: "confirm" } : { ...session, ledger },
        response: ready
          ? { type: "confirm-offer", text: "everything is yours to confirm now — shall I generate it?" }
          : { type: "accepted", fields: keys, waiting },
      };
    }

    function handleReview(session) {
      const rm = roadmap(session.spec);
      if (!rm.isComplete) {
        return {
          session: { ...session, phase: "collect" },
          response: { type: "review-fail", blockers: rm.blockers },
        };
      }
      const waiting = ledgerOf.proposedKeys(session.ledger, rm);
      if (waiting.length > 0) {
        return { session, response: { type: "review-needed", fields: waiting } };
      }
      // Generating is the strongest confirmation there is: the user approved the design they are
      // about to get, so the whole ledger is sealed with it.
      return {
        session: { ...session, ledger: ledgerOf.seal(session.ledger), phase: "exit", confirmed: true, draft: true },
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
        case "accept":
          return handleAccept(session, event);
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


/**
 * The field validators: the heart of the roadmap. Every design element's status — empty / yellow
 * / red / green — is computed here by a pure function, never by the model. That is what makes the
 * display robust (it reflects these validators, not a flaky LLM stream) and honest (the model
 * cannot self-report a red as green). "Can this be generated" is `every field green`, a fact the
 * user can see on the roadmap.
 *
 * The four statuses are the user's own vocabulary, plus green:
 *   - empty  — not touched
 *   - yellow — has content but is incomplete, or "needs" something (advanced, a missing sub-part)
 *   - red    — has content but is wrong / infeasible / out of the MVP scope (a real blocker)
 *   - green  — complete and valid
 *
 * UMD; depends on the schema (field list) and the persona (capability + feasibility rubric).
 */
(function (root, factory) {
  const api = factory(
    typeof module !== "undefined" ? require("./schema.js") : root.FyelanPromptPlaySchema,
    typeof module !== "undefined" ? require("./persona.js") : root.FyelanPromptPlayPersona,
  );
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayFields = api;
})(
  typeof globalThis !== "undefined" ? globalThis : this,
  function (schema, persona) {
    const { FIELD_KEYS } = schema;
    const { CAPABILITY, assessFeasibility } = persona;

    const EMPTY = "empty";
    const YELLOW = "yellow";
    const RED = "red";
    const GREEN = "green";

    function has(value) {
      return typeof value === "string" && value.trim() !== "";
    }

    /**
     * The sixteen validators, keyed by field. Each returns { status, reason } for the given spec;
     * the reason is a short, human-readable explanation for a yellow/red (shown on the roadmap),
     * and empty for green/empty. They are conservative: absent is "empty", never "red"; only a
     * present-and-wrong value is red.
     */
    const VALIDATORS = {
      name(spec) {
        const value = spec.meta && spec.meta.name;
        return { status: has(value) ? GREEN : EMPTY, reason: has(value) ? "" : "no name yet" };
      },
      type(spec) {
        const value = spec.game && spec.game.type;
        if (!value) return { status: EMPTY, reason: "not decided yet" };
        if (CAPABILITY.types.includes(value)) return { status: GREEN, reason: "" };
        return { status: RED, reason: `type "${value}" is not buildable in the MVP (solo only)` };
      },
      concept(spec) {
        const value = spec.meta && spec.meta.summary;
        return { status: has(value) ? GREEN : EMPTY, reason: has(value) ? "" : "no concept yet" };
      },
      mechanic(spec) {
        const value = spec.rules && spec.rules.mechanic;
        return { status: has(value) ? GREEN : EMPTY, reason: has(value) ? "" : "not decided yet" };
      },
      board(spec) {
        const board = spec.game && spec.game.board;
        const layout = board && board.layout;
        const size = board && board.size;
        if (!layout) return { status: EMPTY, reason: "not decided yet" };
        if (!CAPABILITY.layouts.includes(layout)) return { status: RED, reason: `layout "${layout}" is not supported` };
        if (layout !== "none" && (!Number.isInteger(size) || size <= 0)) return { status: YELLOW, reason: "set a board size" };
        return { status: GREEN, reason: "" };
      },
      input(spec) {
        const value = spec.game && spec.game.input;
        if (!value) return { status: EMPTY, reason: "not decided yet" };
        if (CAPABILITY.inputs.includes(value)) return { status: GREEN, reason: "" };
        if (CAPABILITY.advancedInputs.includes(value)) return { status: YELLOW, reason: `"${value}" is advanced; the MVP prefers click or keyboard` };
        return { status: RED, reason: `input "${value}" is not supported` };
      },
      rules(spec) {
        const value = spec.rules && spec.rules.howToPlay;
        return { status: has(value) ? GREEN : EMPTY, reason: has(value) ? "" : "not written yet" };
      },
      winlose(spec) {
        const win = spec.rules && spec.rules.win;
        const lose = spec.rules && spec.rules.lose;
        const hasWin = has(win);
        const hasLose = has(lose);
        if (!hasWin && !hasLose) return { status: EMPTY, reason: "not decided yet" };
        if (hasWin && hasLose) return { status: GREEN, reason: "" };
        return { status: YELLOW, reason: hasWin ? "add a lose condition" : "add a win condition" };
      },
      scoring(spec) {
        const scoring = spec.rules && spec.rules.scoring;
        const model = scoring && scoring.model;
        const rule = scoring && scoring.rules;
        if (!has(model)) return { status: EMPTY, reason: "not decided yet" };
        const validModels = ["score", "attempts", "time", "none"];
        if (!validModels.includes(model)) return { status: RED, reason: `scoring model "${model}" is invalid` };
        if (model === "none") return { status: GREEN, reason: "" };
        if (has(rule)) return { status: GREEN, reason: "" };
        return { status: YELLOW, reason: "describe the scoring" };
      },
      difficulty(spec) {
        const value = spec.game && spec.game.config && spec.game.config.difficulty;
        if (!Array.isArray(value) || value.length === 0) return { status: EMPTY, reason: "not decided yet" };
        const valid = ["easy", "medium", "hard"];
        const allValid = value.every((level) => valid.includes(level));
        return { status: allValid ? GREEN : RED, reason: allValid ? "" : "difficulty has an unknown level" };
      },
      pacing(spec) {
        const matchSeconds = spec.limits && spec.limits.matchSeconds;
        if (!Number.isInteger(matchSeconds) || matchSeconds <= 0) return { status: EMPTY, reason: "not decided yet" };
        if (matchSeconds > CAPABILITY.matchMaxSeconds) return { status: RED, reason: "the match is too long" };
        return { status: GREEN, reason: "" };
      },
      screens(spec) {
        const intro = spec.presentation && spec.presentation.intro;
        const outro = spec.presentation && spec.presentation.outro;
        const introSet = intro && has(intro.screen);
        const outroSet = outro && has(outro.screen);
        if (!introSet && !outroSet) return { status: EMPTY, reason: "not decided yet" };
        if (introSet && outroSet) return { status: GREEN, reason: "" };
        return { status: YELLOW, reason: introSet ? "add an outro screen" : "add an intro screen" };
      },
      sound(spec) {
        const intro = spec.presentation && spec.presentation.intro;
        const outro = spec.presentation && spec.presentation.outro;
        const i = intro && intro.sound;
        const o = outro && outro.sound;
        const iSet = has(i);
        const oSet = has(o);
        if (!iSet && !oSet) return { status: EMPTY, reason: "not decided yet" };
        const validSounds = ["default", "custom", "none"];
        if ((i && !validSounds.includes(i)) || (o && !validSounds.includes(o))) return { status: RED, reason: "invalid sound kind" };
        if (iSet && oSet) return { status: GREEN, reason: "" };
        return { status: YELLOW, reason: iSet ? "add an outro sound" : "add an intro sound" };
      },
      randomness(spec) {
        const seeded = spec.game && spec.game.rng && spec.game.rng.seeded;
        if (typeof seeded !== "boolean") return { status: EMPTY, reason: "not decided yet" };
        return { status: seeded ? GREEN : YELLOW, reason: seeded ? "" : "non-seeded randomness needs care" };
      },
      theme(spec) {
        const value = spec.presentation && spec.presentation.theme;
        if (!has(value)) return { status: EMPTY, reason: "not decided yet" };
        return { status: GREEN, reason: "" }; // "auto" is a valid, complete choice
      },
      feasibility(spec) {
        const assessment = assessFeasibility(spec);
        const type = spec.game && spec.game.type;
        if (!type) return { status: YELLOW, reason: "decide the game type to assess feasibility" };
        if (!assessment.runnableInBrowser1) return { status: RED, reason: assessment.reasons.join("; ") || "cannot be built in the MVP" };
        if (assessment.needs.length > 0) return { status: YELLOW, reason: assessment.needs.join("; ") };
        return { status: GREEN, reason: "" };
      },
    };

    /** The status of one field on a spec. */
    function statusOf(spec, key) {
      const validate = VALIDATORS[key];
      return validate ? validate(spec) : { status: EMPTY, reason: "" };
    }

    /**
     * The roadmap: every field's status, the counts, the blockers (red or yellow, with reasons),
     * and whether the whole design is complete (every field green). This is what the UI renders
     * and what the loop decides the confirm gate from — all a pure function of the spec.
     */
    function roadmap(spec) {
      const fields = {};
      for (const { key } of FIELD_KEYS) {
        fields[key] = statusOf(spec, key);
      }
      const counts = { empty: 0, yellow: 0, red: 0, green: 0 };
      for (const key of Object.keys(fields)) {
        counts[fields[key].status] += 1;
      }
      const blockers = Object.keys(fields)
        .filter((key) => fields[key].status === RED || fields[key].status === YELLOW)
        .map((key) => ({ key, ...fields[key] }));
      const isComplete = Object.keys(fields).every((key) => fields[key].status === GREEN);
      return { fields, counts, blockers, isComplete };
    }

    /** The confirm gate the loop uses: a design can be generated only when every field is green. */
    function canGenerate(spec) {
      return roadmap(spec).isComplete;
    }

    return {
      EMPTY,
      YELLOW,
      RED,
      GREEN,
      statusOf,
      roadmap,
      canGenerate,
    };
  },
);


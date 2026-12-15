/**
 * The design brief (D55): the *background* a game needs to be built as the user meant it.
 *
 * The sixteen checklist fields (promptplay/schema.js + fields.js) answer "is the game defined and
 * valid". They cannot carry the context a user assumes the agent already knows — who plays, on what
 * occasion, what the game should feel like, what counts as "right", and — critically — the scale and
 * visual conventions that make "make it a bit smaller" a number instead of a guess.
 *
 * This module is that background, as data, with the same discipline as the rest of PromptPlay:
 *   - the *deterministic* parts are derived here, never invented by a model: the scale baseline
 *     (`baseFor` — from the mechanic's knowledge entry or the board layout), the game's conventions
 *     (`conventionsFor` — from promptplay/knowledge.js) and the acceptance criteria (`acceptanceFor`
 *     — from the fields the design already decided);
 *   - the *inferred* parts are explicit and labelled: `assumptions` carry a confidence and whether
 *     the user confirmed them; `remarks` carry who said them (user / assistant / implementation) and
 *     whether they are resolved. A model may propose them; only the user (or the page's own accept
 *     action) flips `confirmed`/`resolved`;
 *   - `compose(spec)` renders the brief as one readable contract for the generation step, so the
 *     implementation agent reads the same background the designer had.
 *
 * UMD; depends on the schema (the empty brief shape) and knowledge (per-game base + conventions).
 * Pure: every function returns new values and never mutates its input.
 */
(function (root, factory) {
  const api = factory(
    typeof module !== "undefined" ? require("./schema.js") : root.FyelanPromptPlaySchema,
    typeof module !== "undefined" ? require("./knowledge.js") : root.FyelanPromptPlayKnowledge,
  );
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FyelanPromptPlayBrief = api;
})(
  typeof globalThis !== "undefined" ? globalThis : this,
  function (schema, knowledge) {
    /** Hard caps: a brief is a page of intent, not a transcript (the transcript is its own field). */
    const LIMITS = {
      text: 400,
      nonGoal: 120,
      nonGoals: 8,
      conventions: 8,
      convention: 240,
      assumptions: 12,
      assumptionText: 240,
      assumptionBasis: 200,
      remarks: 12,
      remarkText: 500,
      quotes: 8,
      quoteText: 240,
      acceptance: 16,
      acceptanceText: 300,
      openQuestions: 8,
      patchKeys: 8,
    };

    /** The neutral baseline every mechanic falls back to (a 360px surface, 40px cells). */
    const GENERIC_BASE = {
      surface: { maxWidthPx: 360, maxHeightPx: 640 },
      cell: { px: 40, gapPx: 2 },
      group: { cols: 1, rows: 1, borderPx: 2, shade: false },
      hitTargetMinPx: 32,
      type: { cellPx: 18, labelPx: 14 },
      colors: { surface: "auto", cell: "auto", groupBorder: "auto", accent: "auto" },
      labels: { show: true, exit: "" },
    };

    /** Per-layout defaults when the mechanic has no catalogue entry (canvas is pixels, not cells). */
    const LAYOUT_BASE = {
      canvas: { surface: { maxWidthPx: 480, maxHeightPx: 360 }, cell: { px: 24, gapPx: 0 } },
      lane: { surface: { maxWidthPx: 320, maxHeightPx: 560 }, cell: { px: 32, gapPx: 2 } },
      none: { surface: { maxWidthPx: 360, maxHeightPx: 360 } },
    };

    /** The numeric ranges a base leaf may take — the same ones schema.validateShape enforces. */
    const BASE_RANGES = {
      surface: { maxWidthPx: [160, 1280], maxHeightPx: [160, 1280] },
      cell: { px: [16, 128], gapPx: [0, 24] },
      group: { cols: [1, 12], rows: [1, 12], borderPx: [1, 8] },
      type: { cellPx: [8, 64], labelPx: [8, 64] },
      hitTargetMinPx: [16, 128],
    };

    /** The base leaves a remark patch may propose (flat dotted paths under `brief.base.`). */
    const PATCH_LEAVES = {
      "surface.maxWidthPx": [160, 1280],
      "surface.maxHeightPx": [160, 1280],
      "cell.px": [16, 128],
      "cell.gapPx": [0, 24],
      "group.cols": [1, 12],
      "group.rows": [1, 12],
      "group.borderPx": [1, 8],
      "hitTargetMinPx": [16, 128],
      "type.cellPx": [8, 64],
      "type.labelPx": [8, 64],
    };

    function isObject(value) {
      return value !== null && typeof value === "object" && !Array.isArray(value);
    }

    function clampInt(value, min, max) {
      const parsed = Number(value);
      if (!Number.isFinite(parsed)) return null;
      return Math.min(max, Math.max(min, Math.round(parsed)));
    }

    function text(value, max) {
      return typeof value === "string" ? value.trim().slice(0, max) : "";
    }

    /** A fresh empty brief — the same shape `schema.emptyDesign()` carries. */
    function empty() {
      return schema.emptyBrief();
    }

    /** Normalise a list of short strings (nonGoals, conventions): trimmed, deduped, bounded. */
    function normalizeStrings(value, maxItems, maxChars) {
      if (!Array.isArray(value)) return [];
      const out = [];
      const seen = new Set();
      for (const item of value) {
        const entry = text(item, maxChars);
        if (!entry) continue;
        const key = entry.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(entry);
        if (out.length >= maxItems) break;
      }
      return out;
    }

    /**
     * The sparse base: only the leaves that are present survive, clamped into their ranges. This is
     * what `spec.brief.base` stores — an *override* on the derived baseline, never the whole thing.
     */
    function normalizeBase(value) {
      if (!isObject(value)) return {};
      const out = {};
      for (const section of ["surface", "cell", "group", "type"]) {
        if (!isObject(value[section])) continue;
        const target = {};
        for (const [key, [min, max]] of Object.entries(BASE_RANGES[section])) {
          if (value[section][key] === undefined) continue;
          const clamped = clampInt(value[section][key], min, max);
          if (clamped !== null) target[key] = clamped;
        }
        if (section === "group" && typeof value.group.shade === "boolean") target.shade = value.group.shade;
        if (Object.keys(target).length > 0) out[section] = target;
      }
      if (value.hitTargetMinPx !== undefined) {
        const clamped = clampInt(value.hitTargetMinPx, ...BASE_RANGES.hitTargetMinPx);
        if (clamped !== null) out.hitTargetMinPx = clamped;
      }
      if (isObject(value.colors)) {
        const colors = {};
        for (const key of ["surface", "cell", "groupBorder", "accent"]) {
          const entry = text(value.colors[key], 40);
          if (entry) colors[key] = entry;
        }
        if (Object.keys(colors).length > 0) out.colors = colors;
      }
      if (isObject(value.labels)) {
        const labels = {};
        if (typeof value.labels.show === "boolean") labels.show = value.labels.show;
        const exit = text(value.labels.exit, 80);
        if (exit) labels.exit = exit;
        if (Object.keys(labels).length > 0) out.labels = labels;
      }
      return out;
    }

    /** Deep-merge two base objects (later wins), keeping only known leaves (normalizeBase order). */
    function mergeBase(current, patch) {
      const a = normalizeBase(current);
      const b = normalizeBase(patch);
      const out = {};
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (isObject(a[key]) || isObject(b[key])) {
          out[key] = { ...(isObject(a[key]) ? a[key] : {}), ...(isObject(b[key]) ? b[key] : {}) };
        } else {
          out[key] = key in b ? b[key] : a[key];
        }
      }
      return out;
    }

    /** Merge two *full* base objects (defaults + overrides): shallow per section. */
    function overlayBase(defaults, overrides) {
      const out = { ...defaults };
      for (const key of Object.keys(overrides || {})) {
        out[key] = isObject(defaults[key]) && isObject(overrides[key])
          ? { ...defaults[key], ...overrides[key] }
          : overrides[key];
      }
      return out;
    }

    /** The mechanic a spec targets (or ""), for the knowledge lookup. */
    function mechanicKindOf(spec) {
      const kind = spec && spec.rules ? spec.rules.mechanicKind : "";
      return typeof kind === "string" ? kind.trim() : "";
    }

    /**
     * The *derived* baseline for a design: the mechanic's catalogue entry (or the board layout's
     * generic defaults), then the spec's own sparse overrides on top. Deterministic and testable —
     * so "a bit smaller" changes a number both agents can read, not a sentence they must interpret.
     */
    function baseFor(spec) {
      const game = mechanicKindOf(spec) ? knowledge.byKind(mechanicKindOf(spec)) : null;
      const layout = spec && spec.game && spec.game.board ? spec.game.board.layout : "";
      const layoutBase = LAYOUT_BASE[layout] || {};
      let defaults = overlayBase(GENERIC_BASE, layoutBase);
      if (game && isObject(game.base)) defaults = overlayBase(defaults, game.base);
      const overrides = normalizeBase(spec && spec.brief ? spec.brief.base : {});
      return overlayBase(defaults, overrides);
    }

    /** The game's conventions (what it *is*), from the spec when recorded, else from knowledge. */
    function conventionsFor(spec, language) {
      const stored = spec && spec.brief ? normalizeStrings(spec.brief.conventions, LIMITS.conventions, LIMITS.convention) : [];
      if (stored.length > 0) return stored;
      const kind = mechanicKindOf(spec);
      const game = kind ? knowledge.byKind(kind) : null;
      if (!game) return [];
      return knowledge.conventionsFor(game, language || "en");
    }

    /**
     * The acceptance criteria, derived from what the design already decided (D55). These are facts
     * about the spec, not a model's opinion — and every one of them must still hold in the generated
     * engine. Entries the user or the agent added are appended after the derived ones.
     */
    function acceptanceFor(spec) {
      const list = [];
      const rules = (spec && spec.rules) || {};
      const game = (spec && spec.game) || {};
      const limits = (spec && spec.limits) || {};
      const board = game.board || {};
      const scoring = rules.scoring || {};
      const goal = isObject(rules.goal) ? rules.goal : {};
      const target = Number.isInteger(goal.target) && goal.target > 0 ? goal.target : 0;

      if (target > 0 && goal.kind === "collect") list.push({ id: "goal-target", text: `Reaching ${target} collected item(s) wins the run.`, source: "derived" });
      if (target > 0 && goal.kind === "clear") list.push({ id: "goal-target", text: `Clearing ${target} row(s) or level(s) wins the run.`, source: "derived" });
      if (target > 0 && goal.kind === "score") list.push({ id: "goal-target", text: `Reaching ${target} point(s) wins the run.`, source: "derived" });
      if (goal.kind === "survive") list.push({ id: "goal-target", text: "Surviving until the clock runs out is a win.", source: "derived" });
      const win = text(rules.win, 300);
      if (win) list.push({ id: "win-rule", text: `Win condition: ${win}`, source: "derived" });
      const lose = text(rules.lose, 300);
      if (lose) list.push({ id: "lose-rule", text: `Lose condition: ${lose}`, source: "derived" });
      const how = text(rules.howToPlay, 300);
      if (how) list.push({ id: "rules", text: `Rules: ${how}`, source: "derived" });
      const input = text(game.input, 40);
      if (input) list.push({ id: "controls", text: `Input: ${input}.`, source: "derived" });
      if (text(board.layout, 40)) {
        list.push({ id: "board", text: `Board: ${board.layout}${board.size ? ` × ${board.size}` : ""}.`, source: "derived" });
      }
      const difficulty = game.config && Array.isArray(game.config.difficulty) ? game.config.difficulty : [];
      if (difficulty.length > 0) list.push({ id: "difficulty", text: `Difficulty levels: ${difficulty.join(", ")}.`, source: "derived" });
      if (Number.isInteger(limits.matchSeconds) && limits.matchSeconds > 0) {
        list.push({ id: "bounds", text: `One match ends after at most ${limits.matchSeconds} seconds.`, source: "derived" });
      }
      const model = text(scoring.model, 40);
      if (model) {
        const scoringRules = text(scoring.rules, 300);
        list.push({ id: "scoring", text: `Scoring: ${model}${scoringRules ? ` — ${scoringRules}` : ""}.`, source: "derived" });
      }

      const extra = (spec && spec.brief && Array.isArray(spec.brief.acceptance) ? spec.brief.acceptance : [])
        .filter((entry) => isObject(entry) && text(entry.text, LIMITS.acceptanceText))
        .map((entry) => ({
          id: text(entry.id, 40) || "note",
          text: text(entry.text, LIMITS.acceptanceText),
          source: entry.source === "user" ? "user" : "assistant",
        }));
      const ids = new Set(list.map((entry) => entry.id));
      for (const entry of extra) {
        if (ids.has(entry.id)) continue;
        ids.add(entry.id);
        list.push(entry);
        if (list.length >= LIMITS.acceptance) break;
      }
      return list;
    }

    /** The open questions the brief suggests (missing background) — used in prompts, not a gate. */
    function deriveQuestions(spec) {
      const brief = (spec && spec.brief) || {};
      const out = [];
      if (!text(brief.audience, LIMITS.text)) {
        out.push({ id: "audience", text: "Who plays this, and on what occasion?", about: "brief.audience" });
      }
      if (!text(brief.experience, LIMITS.text)) {
        out.push({ id: "experience", text: "What should it feel like to play?", about: "brief.experience" });
      }
      return out;
    }

    /** Normalise model/user assumptions: bounded, deduped, confidence 0..1, never self-confirmed. */
    function normalizeAssumptions(value) {
      if (!Array.isArray(value)) return [];
      const out = [];
      const seen = new Set();
      for (const entry of value) {
        const raw = typeof entry === "string" ? { text: entry } : entry;
        if (!isObject(raw)) continue;
        const body = text(raw.text, LIMITS.assumptionText);
        if (!body) continue;
        const key = body.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const confidence = typeof raw.confidence === "number" && Number.isFinite(raw.confidence)
          ? Math.min(1, Math.max(0, raw.confidence))
          : 0.5;
        out.push({
          text: body,
          about: text(raw.about, 40),
          confidence,
          basis: text(raw.basis, LIMITS.assumptionBasis),
          confirmed: raw.confirmed === true,
        });
        if (out.length >= LIMITS.assumptions) break;
      }
      return out;
    }

    /** Normalise open questions (from the implementation step or the user). */
    function normalizeQuestions(value) {
      if (!Array.isArray(value)) return [];
      const out = [];
      const seen = new Set();
      for (const entry of value) {
        const raw = typeof entry === "string" ? { text: entry } : entry;
        if (!isObject(raw)) continue;
        const body = text(raw.text, LIMITS.acceptanceText);
        if (!body) continue;
        const key = body.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ text: body, about: text(raw.about, 40), resolved: raw.resolved === true });
        if (out.length >= LIMITS.openQuestions) break;
      }
      return out;
    }

    /** Normalise acceptance entries added by the user or the agent (the derived ones are computed). */
    function normalizeAcceptance(value) {
      if (!Array.isArray(value)) return [];
      const out = [];
      const seen = new Set();
      for (const entry of value) {
        const raw = typeof entry === "string" ? { text: entry } : entry;
        if (!isObject(raw)) continue;
        const body = text(raw.text, LIMITS.acceptanceText);
        if (!body) continue;
        const id = text(raw.id, 40) || "note";
        const key = `${id}:${body.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ id, text: body, source: raw.source === "user" ? "user" : "assistant" });
        if (out.length >= LIMITS.acceptance) break;
      }
      return out;
    }

    /** Normalise user quotes (the user's own words — deterministic, never model-written). */
    function normalizeQuotes(value) {
      if (!Array.isArray(value)) return [];
      const out = [];
      for (const entry of value) {
        const raw = typeof entry === "string" ? { text: entry } : entry;
        if (!isObject(raw)) continue;
        const body = text(raw.text, LIMITS.quoteText);
        if (!body) continue;
        out.push({ text: body, about: text(raw.about, 40) });
        if (out.length >= LIMITS.quotes) break;
      }
      return out;
    }

    /**
     * A suggested patch is a flat map of `brief.base.*` leaves (or the leaves themselves). Only the
     * known numeric leaves survive, clamped — so a model can propose "cells 36" but never rewrite
     * the object graph. A patch is a *suggestion*: nothing applies it until the user accepts it.
     */
    function normalizePatch(value) {
      if (!isObject(value)) return null;
      const out = {};
      let count = 0;
      for (const [rawPath, rawValue] of Object.entries(value)) {
        const path = String(rawPath).replace(/^brief\.base\./, "");
        if (path === "group.shade") {
          if (typeof rawValue === "boolean") out[`brief.base.${path}`] = rawValue;
          continue;
        }
        const range = PATCH_LEAVES[path];
        if (!range) continue;
        const clamped = clampInt(rawValue, range[0], range[1]);
        if (clamped === null) continue;
        out[`brief.base.${path}`] = clamped;
        count += 1;
        if (count >= LIMITS.patchKeys) break;
      }
      return Object.keys(out).length > 0 ? out : null;
    }

    /** Normalise remarks: free-form notes and suggested patches, with who said them and resolution. */
    function normalizeRemarks(value) {
      if (!Array.isArray(value)) return [];
      const out = [];
      const seen = new Set();
      for (const entry of value) {
        const raw = typeof entry === "string" ? { text: entry } : entry;
        if (!isObject(raw)) continue;
        const body = text(raw.text, LIMITS.remarkText);
        if (!body) continue;
        const source = ["user", "assistant", "implementation"].includes(raw.source) ? raw.source : "assistant";
        const kind = raw.kind === "patch" ? "patch" : "remark";
        const patch = kind === "patch" ? normalizePatch(raw.patch) : null;
        if (kind === "patch" && !patch) continue;
        const key = `${kind}:${body.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ text: body, source, kind, patch, resolved: raw.resolved === true });
        if (out.length >= LIMITS.remarks) break;
      }
      return out;
    }

    /** A complete, normalised brief from any partial value (old drafts, model output, restored). */
    function normalize(value) {
      const raw = isObject(value) ? value : {};
      return {
        audience: text(raw.audience, LIMITS.text),
        experience: text(raw.experience, LIMITS.text),
        nonGoals: normalizeStrings(raw.nonGoals, LIMITS.nonGoals, LIMITS.nonGoal),
        base: normalizeBase(raw.base),
        conventions: normalizeStrings(raw.conventions, LIMITS.conventions, LIMITS.convention),
        assumptions: normalizeAssumptions(raw.assumptions),
        openQuestions: normalizeQuestions(raw.openQuestions),
        acceptance: normalizeAcceptance(raw.acceptance),
        quotes: normalizeQuotes(raw.quotes),
        remarks: normalizeRemarks(raw.remarks),
      };
    }

    /** Merge incoming assumptions into the existing list (dedupe by text; existing wins). */
    function mergeAssumptions(existing, incoming) {
      const a = normalizeAssumptions(existing);
      const b = normalizeAssumptions(incoming);
      const byText = new Map(a.map((entry) => [entry.text.toLowerCase(), entry]));
      for (const entry of b) {
        const key = entry.text.toLowerCase();
        if (!byText.has(key)) byText.set(key, entry);
      }
      return Array.from(byText.values()).slice(-LIMITS.assumptions);
    }

    /** Merge incoming remarks into the existing list (dedupe by kind+text; existing wins). */
    function mergeRemarks(existing, incoming) {
      const a = normalizeRemarks(existing);
      const b = normalizeRemarks(incoming);
      const byKey = new Map(a.map((entry) => [`${entry.kind}:${entry.text.toLowerCase()}`, entry]));
      for (const entry of b) {
        const key = `${entry.kind}:${entry.text.toLowerCase()}`;
        if (!byKey.has(key)) byKey.set(key, entry);
      }
      return Array.from(byKey.values()).slice(-LIMITS.remarks);
    }

    /** Merge incoming open questions into the existing list (dedupe by text; existing wins). */
    function mergeQuestions(existing, incoming) {
      const a = normalizeQuestions(existing);
      const b = normalizeQuestions(incoming);
      const byText = new Map(a.map((entry) => [entry.text.toLowerCase(), entry]));
      for (const entry of b) {
        const key = entry.text.toLowerCase();
        if (!byText.has(key)) byText.set(key, entry);
      }
      return Array.from(byText.values()).slice(-LIMITS.openQuestions);
    }

    /** Keep the last few substantive user utterances verbatim as the brief's source quotes. */
    function appendQuote(existing, message) {
      const list = normalizeQuotes(existing).map((entry) => ({ text: entry.text, about: entry.about }));
      const body = text(message, LIMITS.quoteText);
      if (!body) return list.slice(-LIMITS.quotes);
      if (list.length > 0 && list[list.length - 1].text === body) return list.slice(-LIMITS.quotes);
      list.push({ text: body, about: "" });
      return list.slice(-LIMITS.quotes);
    }

    /**
     * What still needs the user's acknowledgement before the design is built: unconfirmed
     * assumptions, unresolved remarks and open questions. A brief with nothing recorded is at rest —
     * `count` is 0 — so an empty brief never turns the confirm self-check into a form (D55).
     */
    function unresolved(spec) {
      const brief = normalize(spec && spec.brief);
      const assumptions = brief.assumptions.filter((entry) => entry.confirmed !== true);
      const remarks = brief.remarks.filter((entry) => entry.resolved !== true);
      const questions = brief.openQuestions.filter((entry) => entry.resolved !== true);
      return {
        assumptions,
        remarks,
        questions,
        count: assumptions.length + remarks.length + questions.length,
      };
    }

    /** The review findings the brief contributes (advice, never a blocker — D41's rule). */
    function findings(spec) {
      const open = unresolved(spec);
      const out = [];
      if (open.assumptions.length > 0) {
        out.push({ id: "briefAssumptions", severity: "warn", fields: [], count: open.assumptions.length });
      }
      if (open.remarks.length > 0) {
        out.push({ id: "briefRemarks", severity: "warn", fields: [], count: open.remarks.length });
      }
      if (open.questions.length > 0) {
        out.push({ id: "briefQuestions", severity: "warn", fields: [], count: open.questions.length });
      }
      return out;
    }

    /** The user said "yes, those are mine": confirm every assumption, resolve every remark/question. */
    function acceptAll(value) {
      const brief = normalize(value);
      return {
        ...brief,
        assumptions: brief.assumptions.map((entry) => ({ ...entry, confirmed: true })),
        remarks: brief.remarks.map((entry) => ({ ...entry, resolved: true })),
        openQuestions: brief.openQuestions.map((entry) => ({ ...entry, resolved: true })),
      };
    }

    /**
     * The readable design brief for the generation step (and for tests): one block that states the
     * goal, the audience, the experience, the loop, the rules, the controls, the non-goals, the
     * game's conventions, the scale baseline, the acceptance criteria, the assumptions (marked),
     * the remarks, and the user's own words. Deterministic — no model writes this text.
     */
    function compose(spec) {
      if (!isObject(spec)) return "";
      const meta = spec.meta || {};
      const rules = spec.rules || {};
      const game = spec.game || {};
      const brief = normalize(spec.brief);
      const lines = ["DESIGN BRIEF (normative — the game must satisfy every acceptance criterion)"];
      const push = (label, value) => {
        const body = typeof value === "string" ? value.trim() : "";
        if (body) lines.push(`${label}: ${body}`);
      };
      push("Game", [text(meta.name, 120), text(meta.summary, 400)].filter(Boolean).join(" — "));
      push("Audience", brief.audience);
      push("Experience goal", brief.experience);
      push("Core loop", [text(rules.mechanic, 300), text(rules.howToPlay, 400)].filter(Boolean).join(" / "));
      push("Input", text(game.input, 40));
      if (game.board && text(game.board.layout, 40)) {
        push("Board", `${game.board.layout}${game.board.size ? ` × ${game.board.size}` : ""}`);
      }
      push("Win", text(rules.win, 300));
      push("Lose", text(rules.lose, 300));
      if (rules.scoring && text(rules.scoring.model, 40)) {
        push("Scoring", `${rules.scoring.model}${text(rules.scoring.rules, 300) ? ` — ${rules.scoring.rules}` : ""}`);
      }
      const difficulty = game.config && Array.isArray(game.config.difficulty) ? game.config.difficulty : [];
      if (difficulty.length > 0) push("Difficulty", difficulty.join(", "));
      if (spec.limits && Number.isInteger(spec.limits.matchSeconds) && spec.limits.matchSeconds > 0) {
        push("Pacing", `one match ends after at most ${spec.limits.matchSeconds}s`);
      }
      if (brief.nonGoals.length > 0) push("Non-goals", brief.nonGoals.join("; "));

      const conventions = conventionsFor(spec, "en");
      if (conventions.length > 0) {
        lines.push("Conventions (what this game is — keep them):");
        for (const entry of conventions) lines.push(`- ${entry}`);
        // The user's own words and the remarks below are newer than the catalogue conventions:
        // a build that obeys the generic convention and ignores an explicit request is wrong.
        lines.push(
          "When a confirmed assumption, a remark or a verbatim user request below conflicts with a convention, " +
            "the assumption, remark or request wins — implement the request.",
        );
      }

      const base = baseFor(spec);
      const groupPart = base.group && (base.group.cols > 1 || base.group.rows > 1)
        ? `, groups ${base.group.cols}×${base.group.rows} separated by a ${base.group.borderPx}px border${base.group.shade ? " and alternating shading" : ""}`
        : "";
      lines.push(
        `Base scale (px): surface ${base.surface.maxWidthPx}×${base.surface.maxHeightPx}, ` +
        `cell ${base.cell.px} with gap ${base.cell.gapPx}${groupPart}, min hit target ${base.hitTargetMinPx}.`,
      );

      const acceptance = acceptanceFor(spec);
      if (acceptance.length > 0) {
        lines.push("Acceptance criteria (every one must hold):");
        for (const entry of acceptance) lines.push(`- [${entry.id}] ${entry.text}`);
      }
      if (brief.assumptions.length > 0) {
        lines.push("Assumptions (guesses — do not contradict them, and do not treat them as facts):");
        for (const entry of brief.assumptions) {
          lines.push(`- ${entry.text}${entry.about ? ` (about ${entry.about})` : ""}${entry.confirmed ? " [confirmed]" : " [unconfirmed]"}`);
        }
      }
      if (brief.remarks.length > 0) {
        lines.push("Remarks / suggested patches:");
        for (const entry of brief.remarks) {
          const patch = entry.patch ? ` patch=${JSON.stringify(entry.patch)}` : "";
          lines.push(`- (${entry.source}${entry.kind === "patch" ? ", patch" : ""}${entry.resolved ? ", resolved" : ", open"}) ${entry.text}${patch}`);
        }
      }
      if (brief.openQuestions.length > 0) {
        lines.push("Open questions:");
        for (const entry of brief.openQuestions) {
          lines.push(`- ${entry.text}${entry.resolved ? " [resolved]" : ""}`);
        }
      }
      if (brief.quotes.length > 0) {
        lines.push("What the user said (verbatim):");
        for (const entry of brief.quotes) lines.push(`- "${entry.text}"`);
      }
      return lines.join("\n");
    }

    return {
      LIMITS,
      GENERIC_BASE,
      empty,
      normalize,
      normalizeBase,
      normalizeAssumptions,
      normalizeQuestions,
      normalizeAcceptance,
      normalizeQuotes,
      normalizeRemarks,
      normalizePatch,
      mergeBase,
      baseFor,
      conventionsFor,
      acceptanceFor,
      deriveQuestions,
      mergeAssumptions,
      mergeRemarks,
      mergeQuestions,
      appendQuote,
      unresolved,
      findings,
      acceptAll,
      compose,
    };
  },
);

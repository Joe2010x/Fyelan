/**
 * The design LLM endpoint (`/api/design/llm`): the server side of the PromptPlay model gateway
 * (promptplay/llm.js). The design page sends the design context here; this holds the key
 * (`EVROC_LLM_API_KEY`) and calls evroc's inference — the key never reaches the browser (D23).
 *
 * The contract is the two hooks the provider exposes:
 *   - extract — a user message → the { updates } the loop applies (field values only);
 *   - word    — a response object → { text, kind } in the current language.
 *
 * A field's status and the confirm gate are decided by promptplay/fields.js + loop.js, never here:
 * the model only *proposes* updates, and any error (no key, the model down, unparseable output)
 * answers 503 so the client's withFallback degrades to the deterministic stub. `src/` stays ESM.
 */
import { createAuth } from "./auth.js";
import schema from "../promptplay/schema.js";
import persona from "../promptplay/persona.js";

const DEFAULT_MODEL = "google/gemma-4-26B-A4B-it";
const DEFAULT_BASE_URL = "https://models.think.evroc.com";
// A model call the design page makes is interactive; keep it bounded so a slow call degrades to the
// stub (the client's withFallback) rather than hanging.
const MODEL_TIMEOUT_MS = 20_000;
// The top-level spec roots a field path may live under — the secondary check a proposed update only
// touches these (never `status`, `isComplete`, or an invented path).
const SPEC_ROOTS = ["meta", "game", "rules", "presentation", "limits"];

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

/**
 * Verify the session (the design page is login-gated, D14); a design attaches to an account. A test
 * may inject `env.getSession`; production uses the real Better Auth session from the cookie.
 */
async function currentUserId(env, request) {
  try {
    const session = typeof env.getSession === "function"
      ? await env.getSession(request.headers)
      : await createAuth(env).api.getSession({ headers: request.headers });
    return session?.user?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * The one evroc call: an OpenAI-compatible `/v1/chat/completions`. The key is a Worker secret
 * (`EVROC_LLM_API_KEY`), never the browser. Any failure (no key, non-200, no content) throws, so
 * the caller answers 503 and the client degrades to the stub.
 */
async function callModel(env, { system, user, temperature, maxTokens }) {
  const key = env.EVROC_LLM_API_KEY;
  if (!key) throw new Error("EVROC_LLM_API_KEY is not configured");

  const base = (env.EVROC_LLM_URL || DEFAULT_BASE_URL).replace(/\/$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODEL_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: env.EVROC_LLM_MODEL || DEFAULT_MODEL,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        temperature,
        max_tokens: maxTokens,
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) throw new Error(`evroc inference ${response.status}`);
  const result = await response.json();
  const content = result?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.length === 0) {
    throw new Error("evroc inference returned no content");
  }
  return content;
}

/** English field labels the model uses to word a nudge (a live provider localises; the stub does not). */
const FIELD_LABELS = {
  name: "Name", type: "Type", concept: "Concept", mechanic: "Core mechanic",
  board: "Board & layout", input: "Input", rules: "Rules", winlose: "Win & lose",
  scoring: "Scoring", difficulty: "Difficulty", pacing: "Pacing & bounds",
  screens: "Screens", sound: "Sound", randomness: "Randomness", theme: "Theme",
  feasibility: "Can this be built?",
};

function pathString(path) {
  return Array.isArray(path) ? path.join(".") : String(path);
}

function guardrails() {
  return persona.PERSONA.dont.join("; ");
}

/**
 * The extraction prompt: map the user's message to a value for the field the loop is nudging. The
 * model fills only that field and returns JSON; the guardrails (persona.dont) keep it from
 * inventing a field, skipping a state, or self-reporting completion.
 */
function buildExtractPrompt({ message, lastNudge, language }) {
  const field = schema.FIELD_KEYS.find((entry) => entry.key === lastNudge) || null;
  const label = field ? FIELD_LABELS[field.key] || field.key : "nothing";
  const path = field ? pathString(field.path) : "";
  const system = [
    `You are ${persona.PERSONA.name}, a game-design helper for single-player, browser-hosted games.`,
    `Tone: ${persona.PERSONA.tone.join(", ")}. Reply in ${language || "English"}.`,
    `Fill only the field currently being designed: ${label}${path ? ` (${path})` : ""}.`,
    `Never ${guardrails()}.`,
    `Output ONLY JSON: {"updates": {"<path>": <value>}}. If the message does not map to a value, output {"updates": {}}.`,
  ].join(" ");
  return { system, user: message || "" };
}

/** The wording prompt: word a response the loop produced, in the persona's voice and the current language. */
function buildWordPrompt({ response, language }) {
  const type = response?.type;
  let context = "";
  if (type === "nudge" && response.target) context = `The field to work on is ${FIELD_LABELS[response.target] || response.target}.`;
  else if (type === "not-ready") context = `${response?.blockers?.length ?? 0} field(s) still need work.`;
  else if (type === "reframe") {
    // A content guardrail declined the user's topic (D24): word a gentle redirect without echoing
    // the blocked content (the category is a safe name), and turn to the next field so the design
    // keeps moving.
    const label = response.target ? FIELD_LABELS[response.target] || response.target : "the next part";
    context = `The user asked for something outside a simple, family-facing game. Gently decline in one line, without naming the topic, then turn to ${label}.`;
  }
  else if (response.text) context = `Say: ${response.text}`;
  const system = [
    `You are ${persona.PERSONA.name}, a game-design helper. Tone: ${persona.PERSONA.tone.join(", ")}.`,
    `Reply in ${language || "English"}. Never ${guardrails()}.`,
    `Output only the line the user sees — no JSON, no field names, no labels.`,
  ].join(" ");
  return { system, user: `Response type: ${type}. ${context}`.trim() };
}

/** Parse the model's JSON; a malformed answer degrades to no updates (then the fallback to the stub). */
function parseUpdates(content) {
  try {
    const parsed = JSON.parse(content);
    const updates = parsed?.updates ?? parsed;
    return updates && typeof updates === "object" && !Array.isArray(updates) ? updates : {};
  } catch {
    return {};
  }
}

/**
 * The secondary check: a proposed update only touches the spec roots it may (meta/game/rules/…);
 * it can never carry a `status`, an `isComplete`, or an invented path. A field's status is decided
 * by promptplay/fields.js, so a red stays a red no matter what the model proposes.
 */
function validateUpdates(updates) {
  if (!updates || typeof updates !== "object" || Array.isArray(updates)) return {};
  const clean = {};
  for (const [key, value] of Object.entries(updates)) {
    if (typeof key === "string" && SPEC_ROOTS.includes(key.split(".")[0])) clean[key] = value;
  }
  return clean;
}

/** Entry point for `/api/design/llm`; `src/index.js` has already checked the bindings exist. */
export async function handleDesignLlm(request, env) {
  const userId = await currentUserId(env, request);
  if (!userId) return json({ error: "unauthenticated" }, 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad_json" }, 400);
  }

  const kind = body?.kind;
  const language = typeof body?.language === "string" ? body.language : "en";
  const lastNudge = typeof body?.lastNudge === "string" ? body.lastNudge : null;

  try {
    if (kind === "extract") {
      const { system, user } = buildExtractPrompt({ message: body?.message, lastNudge, language });
      const content = await callModel(env, { system, user, temperature: 0.2, maxTokens: 400 });
      return json({ updates: validateUpdates(parseUpdates(content)) });
    }
    if (kind === "word") {
      const { system, user } = buildWordPrompt({ response: body?.response, language });
      const text = await callModel(env, { system, user, temperature: 0.7, maxTokens: 300 });
      return json({ text, kind: "spark" });
    }
    return json({ error: "unknown_kind" }, 400);
  } catch {
    // The model is unavailable (no key, down, unparseable): the client's withFallback degrades to
    // the deterministic stub. 503, not 500, so the design page stays up.
    return json({ error: "llm_unavailable" }, 503);
  }
}
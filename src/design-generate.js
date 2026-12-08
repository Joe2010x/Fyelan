/**
 * The design generation endpoint (`/api/design/generate`): the server side of PromptPlay generation
 * (promptplay/generate.js). The confirmed design → a game package is the confirm gate's privilege
 * (D25); this is the seam the page calls from its `confirmed` hand-off, mirroring the model gateway
 * (`/api/design/llm`, D23).
 *
 * The contract mirrors D23's gateway: the page sends the confirmed design context here; on any
 * failure this answers 503 so the client degrades to the deterministic baseline it already holds
 * (promptplay/generate.js), so a generation that cannot run never blocks a confirmed design.
 *
 * For now generation is the deterministic baseline: the endpoint returns the same package the page
 * would generate locally, and the `try/catch → 503` is the seam where a future *live* provider
 * (the model specialising the engine) would run and, on failure, degrade to that same baseline. The
 * generator is pure, so nothing here holds a secret — but the endpoint keeps the login gate (D14):
 * a generated game attaches to an account, exactly as a design does. `src/` stays ESM.
 */
import { createAuth } from "./auth.js";
import generate from "../promptplay/generate.js";
import schema from "../promptplay/schema.js";

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

/**
 * Verify the session (the design page is login-gated, D14); a generated game attaches to an account.
 * A test may inject `env.getSession`; production uses the real Better Auth session from the cookie.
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

/** Entry point for `/api/design/generate`; `src/index.js` routes it, like `/api/design/llm`. */
export async function handleDesignGenerate(request, env) {
  const userId = await currentUserId(env, request);
  if (!userId) return json({ error: "unauthenticated" }, 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad_json" }, 400);
  }

  const spec = body && body.spec;
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    return json({ error: "bad_spec" }, 400);
  }

  try {
    // Structural shape first (the design's own gate, promptplay/schema.js): a malformed spec is a
    // client error (400), not a generation failure — the generator would still refuse it, but a
    // 400 tells the client the request itself was wrong.
    if (!schema.validateShape(spec).ok) {
      return json({ error: "invalid_spec" }, 400);
    }

    // The confirm gate (D25): generation is a *confirmed* design's privilege. A not-complete design
    // is refused (422) — a producer cannot turn a red into a game — the same gate the loop enforces.
    const result = generate.generatePackage(spec);
    if (!result.ok) {
      return json({ error: "not_confirmed", reason: result.reason }, 422);
    }

    // The package's *engine is code* (functions), which cannot cross a JSON boundary — so the
    // endpoint returns the package's data (manifest + ui), not the engine. The client rebuilds the
    // engine locally (the deterministic generator is in the page) or runs it in a container later
    // (②/6b). Server and client run the same generator, so they agree (D25: the generator is the
    // tested baseline; D6: it is pure/deterministic). A future live provider would specialise the
    // engine here and, on failure, fall to 503 (the client degrades to its local baseline).
    return json({ ok: true, kind: result.kind, manifest: result.package.manifest, ui: result.package.ui });
  } catch {
    // Generation is unavailable (a future live provider could fail, or the package threw): 503, not
    // 500, so the client's withFallback degrades to the deterministic baseline it already holds — the
    // page stays up, exactly as /api/design/llm degrades to the stub (D23).
    return json({ error: "generation_unavailable" }, 503);
  }
}

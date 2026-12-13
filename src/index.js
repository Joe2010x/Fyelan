import { createAuth } from "./auth.js";
import { handleProfile } from "./profile.js";
import { handleDesignLlm } from "./design-llm.js";
import { handleDesignGenerate } from "./design-generate.js";
import { handleDesignCompile } from "./design-compile.js";
import { handleDesignSession } from "./design-session.js";
import { handleDesignProjects } from "./design-projects.js";
import { handleDesignBuild } from "./design-build.js";
import { handleDesignArtifacts } from "./design-artifacts.js";
import { handleDesignRuns } from "./design-runs.js";
import { handleGameListings } from "./game-listings.js";
import { handleAdmin } from "./admin.js";
import { handleSession } from "./session.js";
import { noteResponseError, pruneEvents, recordEvent, routeName } from "./events.js";

/**
 * The Worker entry point.
 *
 * `fetch` is a thin wrapper around `handleRequest`: it turns a thrown handler and any `/api/*` 5xx
 * into one bounded `error` event (M0) and then returns the original response untouched. The wrapper
 * is deliberately the only place that knows about failure reporting, so no handler repeats it and a
 * logging failure can never change what the client sees.
 *
 * `scheduled` is the daily cron declared in `wrangler.jsonc`: it deletes events past their 90-day
 * retention. A cron is a timer, not hot state, so it does not conflict with the D1-only rule (D1).
 */
async function handleRequest(request, env, ctx) {
  const url = new URL(request.url);

  if (url.pathname.startsWith("/api/auth/")) {
    if (!env.DB) {
      return Response.json({ error: "Authentication database is not configured." }, { status: 503 });
    }

    if (!env.BETTER_AUTH_SECRET || !env.BETTER_AUTH_URL) {
      return Response.json({ error: "Authentication environment is not configured." }, { status: 503 });
    }

    return createAuth(env, ctx).handler(request);
  }

  // The runtime's session check (M1-5): a room socket is verified by forwarding its cookie here.
  // Only `{ user: { id, name } }` or a 401 comes back; a guest still plays.
  if (url.pathname === "/api/session") {
    return handleSession(request, env);
  }

  // Player profile: aggregates per-user game records. Same bindings as auth, because reading the
  // session needs the same secret and D1 database.
  if (url.pathname.startsWith("/api/profile/")) {
    if (!env.DB || !env.BETTER_AUTH_SECRET || !env.BETTER_AUTH_URL) {
      return Response.json({ error: "Authentication environment is not configured." }, { status: 503 });
    }

    return handleProfile(request, env);
  }

  // The admin API (Unit B): overview, users and moderation. Every route checks `role = 'admin'` (or
  // an allow-listed email) and writes an audit event; account operations go through better-auth's
  // admin plugin (src/admin.js).
  if (url.pathname === "/api/admin" || url.pathname.startsWith("/api/admin/")) {
    return handleAdmin(request, env, url, ctx);
  }

  // The design LLM endpoint: the PromptPlay model gateway (promptplay/llm.js). `GET` is the
  // availability probe (a boolean, never the key); `POST` runs a turn/word/extract. It holds the
  // key and calls evroc's inference, degrading to 503 (the client's withFallback then falls back
  // to the stub) on any failure — the key never reaches the browser (D23).
  if (url.pathname === "/api/design/llm") {
    return handleDesignLlm(request, env);
  }

  // The Studio's projects (D54): the left-hand list of games a signed-in user is building. Each
  // project owns its draft, its generated build and its code notes; the legacy draft endpoint below
  // delegates here, so an old page and the Studio read the same rows.
  if (url.pathname === "/api/designs" || url.pathname.startsWith("/api/designs/")) {
    return handleDesignProjects(request, env, url);
  }

  // The design draft (D38): the page saves after every turn and restores on load, so a design
  // survives a refresh. One draft per signed-in user; a guest gets 401 and the page stays usable.
  if (url.pathname === "/api/design/session") {
    return handleDesignSession(request, env);
  }

  // Builds (D47): a confirmed spec -> a stored, tested artifact with an immutable id. The first
  // step of the mature pipeline (spec → build → tests → publish); publishing/forking is P1.
  if (url.pathname === "/api/builds" || url.pathname.startsWith("/api/builds/")) {
    return handleDesignBuild(request, env, url);
  }

  // Published artifacts (D48): public read (spec + code + report), fork into a draft, lineage.
  if (url.pathname === "/api/artifacts" || url.pathname.startsWith("/api/artifacts/")) {
    return handleDesignArtifacts(request, env, url);
  }

  // Game listings (Unit A): the mutable face of an immutable build — private/public visibility,
  // the public list, the playable source, and the owner's dashboard (src/game-listings.js).
  if (url.pathname === "/api/games" || url.pathname.startsWith("/api/games/")) {
    return handleGameListings(request, env, url);
  }

  // Runs (D49): call a published artifact's game code in the sandbox. The Worker never evals; it
  // forwards the source to the sandbox service. 503 until SANDBOX_URL/SANDBOX_TOKEN are configured.
  if (url.pathname === "/api/runs") {
    return handleDesignRuns(request, env, url);
  }

  // The compiled-engine endpoint (D51): the only generation path. The model writes the engine
  // body, the VM sandbox validates it, and the build is stored. There is no template fallback.
  if (url.pathname === "/api/design/compile") {
    return handleDesignCompile(request, env);
  }

  // The generation endpoint (D25): a confirmed design → a game package (promptplay/generate.js).
  // The page calls it on the `confirmed` hand-off; it returns the deterministic baseline package
  // and degrades to 503 (the client falls back to the local generator) on any failure — the same
  // pattern as /api/design/llm (D23). A not-complete design is refused (422), the confirm gate.
  if (url.pathname === "/api/design/generate") {
    return handleDesignGenerate(request, env);
  }

  // The public game page is a real file (`g/index.html`), but the link people share carries a slug
  // (`/g/my-game`), so the path is rewritten before the asset handler sees it — the same pattern as
  // `/r/<code>`. `games/` (the room game packages) stays private; `g/` is the public page.
  if (url.pathname === "/g" || url.pathname.startsWith("/g/")) {
    const asset = new URL("/g/", url);
    return env.ASSETS.fetch(new Request(asset, request));
  }

  // The room page is a real file (`r/index.html`), but the link people share carries a room
  // code (`/r/k9x2`), so the path is rewritten before the asset handler sees it.
  if (url.pathname === "/r" || url.pathname.startsWith("/r/")) {
    const asset = new URL("/r/", url);
    return env.ASSETS.fetch(new Request(asset, request));
  }

  // One value tells the page where the gameplay server lives, so moving the runtime to another
  // host is a config change and not a code change (see docs/engineering-notes.md, D2).
  if (url.pathname === "/api/play/config") {
    return Response.json(
      {
        playUrl: env.PLAY_URL || null,
        gameId: env.PLAY_GAME_ID || "mastermind",
      },
      { headers: { "cache-control": "no-store" } },
    );
  }

  return env.ASSETS.fetch(request);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    let response;
    try {
      response = await handleRequest(request, env, ctx);
    } catch (error) {
      // A thrown handler is the one failure the response cannot describe: record it, then let the
      // platform answer exactly as it would have without this wrapper.
      const write = recordEvent(env, ctx, {
        kind: "error",
        route: routeName(url.pathname),
        status: 500,
        code: "unhandled",
        detail: { message: String((error && error.message) || error).slice(0, 200) },
      });
      try {
        await write;
      } catch {
        // `recordEvent` never rejects; the guard exists only so the original error is what escapes.
      }
      throw error;
    }

    // A 5xx from a handler is an incident worth counting; a 4xx is a client mistake. The helper
    // reads a clone, so the body the client receives is untouched.
    noteResponseError(env, ctx, url, response);
    return response;
  },

  // The daily cron (`wrangler.jsonc`): drop events past the retention window.
  async scheduled(controller, env, ctx) {
    const removed = await pruneEvents(env);
    if (removed > 0) {
      recordEvent(env, ctx, { kind: "admin_action", code: "events_pruned", detail: { removed } });
    }
  },
};

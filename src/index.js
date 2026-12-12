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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/auth/")) {
      if (!env.DB) {
        return Response.json({ error: "Authentication database is not configured." }, { status: 503 });
      }

      if (!env.BETTER_AUTH_SECRET || !env.BETTER_AUTH_URL) {
        return Response.json({ error: "Authentication environment is not configured." }, { status: 503 });
      }

      return createAuth(env).handler(request);
    }

    // Player profile: aggregates per-user game records. Same bindings as auth, because reading the
    // session needs the same secret and D1 database.
    if (url.pathname.startsWith("/api/profile/")) {
      if (!env.DB || !env.BETTER_AUTH_SECRET || !env.BETTER_AUTH_URL) {
        return Response.json({ error: "Authentication environment is not configured." }, { status: 503 });
      }

      return handleProfile(request, env);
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
  },
};


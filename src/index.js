import { createAuth } from "./auth.js";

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

    return env.ASSETS.fetch(request);
  },
};

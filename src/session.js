/**
 * The runtime's session check (M1-5): `GET /api/session`.
 *
 * The game runtime is a separate container and never sees the auth secret (D2). On a WebSocket
 * upgrade it forwards the browser's `Cookie` (or `Authorization`) header to this URL and expects
 * `{ user: { id, name } }` or a 401. Only those two fields cross the boundary — the email and the
 * rest of the account stay in D1.
 *
 * A guest gets a 401 and joins as before; the runtime treats any failure as a guest, so this
 * endpoint being down never blocks play.
 */
import { createAuth } from "./auth.js";

function json(data, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

export async function handleSession(request, env) {
  if (!env.DB || !env.BETTER_AUTH_SECRET || !env.BETTER_AUTH_URL) {
    return json({ error: "auth_not_configured" }, 503);
  }

  let session = null;
  try {
    session = typeof env.getSession === "function"
      ? await env.getSession(request.headers)
      : await createAuth(env).api.getSession({ headers: request.headers });
  } catch {
    session = null;
  }

  const user = session && session.user;
  if (!user || !user.id) return json({ error: "unauthenticated" }, 401);
  return json({ user: { id: user.id, name: user.name ?? null } });
}

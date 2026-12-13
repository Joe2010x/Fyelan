import { betterAuth } from "better-auth";
import { admin } from "better-auth/plugins";

import { recordEvent } from "./events.js";

/** An allow-listed email (comma list in `ADMIN_EMAILS`) is promoted once, so the plugin accepts it. */
async function promoteAllowListedAdmin(env, session) {
  try {
    const allowed = String(env.ADMIN_EMAILS || "")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);
    if (!env.DB || allowed.length === 0 || !session || !session.userId) return;
    const row = await env.DB.prepare('SELECT email, role FROM "user" WHERE id = ?')
      .bind(session.userId)
      .first();
    if (!row || row.role === "admin") return;
    if (!allowed.includes(String(row.email || "").toLowerCase())) return;
    await env.DB.prepare('UPDATE "user" SET role = ? WHERE id = ?').bind("admin", session.userId).run();
  } catch {
    // Promotion is a convenience; the admin API also accepts the allow-list per request.
  }
}

/**
 * M1-5: play.fyelan.com must receive the session cookie, which needs `domain=.fyelan.com`. That
 * must never apply to localhost or a workers.dev preview — the client would reject the cookie and
 * sign-in would silently "succeed" with no session. So the domain is enabled only when the auth URL
 * itself is on fyelan.com.
 */
function cookieDomainOptions(env) {
  const domain = typeof env.COOKIE_DOMAIN === "string" ? env.COOKIE_DOMAIN.trim() : "";
  if (!domain) return {};
  let host = "";
  try {
    host = new URL(env.BETTER_AUTH_URL).hostname;
  } catch {
    host = "";
  }
  if (host !== "fyelan.com" && !host.endsWith(".fyelan.com")) return {};
  return { crossSubDomainCookies: { enabled: true, domain } };
}

/**
 * The Better Auth instance, shared by every `/api` handler.
 *
 * `ctx` is the Worker's execution context when the caller has one: the database hooks below hand
 * their event write to `ctx.waitUntil`, so a sign-in response never waits for the operational log.
 * Callers without a context (the design endpoints read a session) still work — a hook that fires
 * there simply writes without it.
 */
export function createAuth(env, ctx = null) {
  const trustedOrigins = (env.BETTER_AUTH_TRUSTED_ORIGINS || env.BETTER_AUTH_URL)
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  return betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins,
    emailAndPassword: {
      enabled: true,
    },
    // Unit B: roles, bans and the admin API. The columns (`role`, `banned`, `banReason`,
    // `banExpires`, `session.impersonatedBy`) are migration 0010; the plugin owns their meaning.
    plugins: [
      admin({ defaultRole: "user", adminRoles: ["admin"] }),
    ],
    // Profile fields beyond the core identity. `input` defaults to true, so these can be set on
    // sign-up and through `update-user`; the `user` table columns are added in migration 0003.
    user: {
      additionalFields: {
        avatar: { type: "string", required: false, defaultValue: "fox" },
        bio: { type: "string", required: false },
      },
    },
    // Operational events (M0). These hooks are the only accurate source of "someone signed up" and
    // "someone signed in": a session row cannot tell a refresh from a sign-in, and the account page
    // cannot tell a fresh sign-up from a returning player. The write is bounded and best-effort
    // (`src/events.js`), so a logging failure can never break authentication.
    databaseHooks: {
      user: {
        create: {
          after: (user) => {
            recordEvent(env, ctx, { kind: "signup", userId: user && user.id });
          },
        },
      },
      session: {
        create: {
          after: async (session) => {
            recordEvent(env, ctx, { kind: "login", userId: session && session.userId });
            await promoteAllowListedAdmin(env, session);
          },
        },
      },
    },
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip"],
      },
      // M1-5: the runtime lives on play.fyelan.com and must receive the session cookie to verify a
      // socket. A domain cookie (".fyelan.com") is what makes that possible; the helper keeps it off
      // localhost and preview hosts, where the client would reject the cookie.
      ...cookieDomainOptions(env),
    },
  });
}

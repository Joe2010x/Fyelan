import { betterAuth } from "better-auth";

export function createAuth(env) {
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
    // Profile fields beyond the core identity. `input` defaults to true, so these can be set on
    // sign-up and through `update-user`; the `user` table columns are added in migration 0003.
    user: {
      additionalFields: {
        avatar: { type: "string", required: false, defaultValue: "fox" },
        bio: { type: "string", required: false },
      },
    },
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip"],
      },
    },
  });
}

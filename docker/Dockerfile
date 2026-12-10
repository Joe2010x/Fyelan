# syntax=docker/dockerfile:1
#
# The runtime image: only the game, only `ws`, no dev dependencies, non-root.
# Built in CI (D13) because the development machine cannot run containers (P8).

FROM node:26-alpine AS deps
WORKDIR /app
COPY game/package.json game/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:26-alpine AS runtime
ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY game/*.js ./game/
COPY game/migrations ./game/migrations
COPY games ./games
# The sandbox service runs from the same image (`node sandbox/server.js`); its runner is dependency-free.
COPY sandbox ./sandbox
# The compiled-engine validator (D51): the contract + the package gate. Read-only; the sandbox's
# runner loads it to validate a model-written engine before a build is stored. Copy the whole module
# directory: `fields.js` requires `persona.js`, which requires `phrases.js`, and a partial copy fails
# at `/validate` with a module-not-found error (caught by the live sandbox check).
COPY promptplay ./contract

# The database lives on a volume; the image only has to make the mount point writable for uid 65532.
RUN mkdir -p /data && chown 65532:65532 /data && chmod 755 /data

USER 65532:65532
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "game/server.js"]

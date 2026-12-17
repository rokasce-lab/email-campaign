# Single container: Next.js app + in-process job worker.
# Build and runtime must share an architecture — better-sqlite3 and sharp ship
# native binaries, and a linux/arm64 build will not run on linux/amd64.

FROM node:26-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
# .npmrc points the @aurora-reactkit and @nord scopes at the company registry.
COPY package.json package-lock.json* .npmrc ./
RUN npm ci

FROM node:26-bookworm-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build && npm run build:seed

FROM node:26-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 DATA_DIR=/data
RUN apt-get update && apt-get install -y --no-install-recommends sqlite3 curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 1001 app

COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static

# Next's output tracing does not reliably pick up native .node binaries, and the
# assembler reads .hbs files from disk at runtime. Copy both explicitly.
# better-sqlite3 13 loads its own prebuilt binary: no bindings package any more.
COPY --from=builder /app/node_modules/better-sqlite3 ./node_modules/better-sqlite3
COPY --from=builder /app/node_modules/sharp ./node_modules/sharp
COPY --from=builder /app/node_modules/@img ./node_modules/@img

# Migrations, templates and the seed/backup scripts run from the image.
COPY --from=builder /app/drizzle ./drizzle
# The bootstrap seed, bundled to plain JS so the runtime image needs no tsx.
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/src/server/templates/layouts ./src/server/templates/layouts
# The knowledge hub demo reads its example Confluence pages from disk.
COPY --from=builder /app/src/server/knowledge/examples ./src/server/knowledge/examples
COPY --from=builder /app/node_modules/drizzle-orm ./node_modules/drizzle-orm
COPY scripts/entrypoint.sh scripts/backup.sh scripts/restore.sh ./scripts/
COPY scripts/migrate.mjs ./scripts/

# /app stays root-owned: the server can read and run what is in the image but
# not rewrite it. Owning it let a compromised web process replace its own code
# or the scripts beside it. Only the volume and Next's cache are writable.
RUN mkdir -p /data .next/cache && chown -R app:app /data .next/cache \
    && chmod +x ./scripts/*.sh
USER app
VOLUME ["/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=20s \
  CMD curl -fsS http://localhost:3000/api/health || exit 1

ENTRYPOINT ["./scripts/entrypoint.sh"]

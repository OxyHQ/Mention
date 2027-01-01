# syntax=docker/dockerfile:1.7.1@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e

# Base images and the Dockerfile frontend are pinned by digest: the digest is
# what the build pulls, and the tag is kept only for readers and for
# scripts/validate-bun-pins.mjs. Bumping either (Bun release or base OS
# security fixes) needs a new multi-arch index digest, then an owner review and
# `python3 .github/scripts/reviewed-image.py pin`.

FROM oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a AS manifests
WORKDIR /app

COPY package.json bun.lock bunfig.toml tsconfig.json ./
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/backend/package.json packages/backend/
COPY packages/mcp/package.json packages/mcp/
COPY packages/frontend/package.json packages/frontend/
COPY packages/contracts/package.json packages/contracts/
COPY packages/sdk/package.json packages/sdk/
# Bun reads the client patches even for filtered and lockfile-only installs.
# Mount them read-only for each install so they never enter an image layer.
RUN --mount=type=bind,source=patches,target=/app/patches \
  bun install --frozen-lockfile --ignore-scripts --lockfile-only

FROM manifests AS builder
RUN --mount=type=bind,source=patches,target=/app/patches \
  --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --ignore-scripts --omit=peer --omit=optional \
    --filter @mention/shared-types --filter @mention/backend

COPY packages/shared-types/ packages/shared-types/
COPY packages/backend/ packages/backend/
COPY packages/contracts/ packages/contracts/

RUN bun run --cwd packages/shared-types build
RUN bun run --cwd packages/contracts build
RUN bun run --cwd packages/backend build

FROM oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a AS runtime
WORKDIR /app

# ffmpeg powers bounded local frame extraction for /media/poster.
RUN apk add --no-cache ffmpeg
RUN addgroup -g 1001 -S appgroup && adduser -u 1001 -S appuser -G appgroup

ENV NODE_ENV=production

COPY --from=manifests /app/package.json /app/bun.lock /app/bunfig.toml ./
COPY --from=manifests /app/packages/shared-types/package.json packages/shared-types/
COPY --from=manifests /app/packages/backend/package.json packages/backend/
COPY --from=manifests /app/packages/mcp/package.json packages/mcp/
COPY --from=manifests /app/packages/frontend/package.json packages/frontend/
COPY --from=manifests /app/packages/contracts/package.json packages/contracts/
COPY --from=manifests /app/packages/sdk/package.json packages/sdk/

RUN --mount=type=bind,source=patches,target=/app/patches \
  --mount=type=cache,target=/root/.bun/install/cache \
  bun install --frozen-lockfile --omit=dev --omit=peer --omit=optional --ignore-scripts \
    --filter @mention/shared-types --filter @mention/backend
RUN rm -rf packages/frontend packages/mcp packages/sdk

COPY --from=builder /app/packages/shared-types/dist/ packages/shared-types/dist/
COPY --from=builder /app/packages/backend/dist/ packages/backend/dist/
COPY --from=builder /app/packages/contracts/dist/ packages/contracts/dist/
# The SQL migrations, next to the compiled migrator that applies them
# (`dist/src/db/migrate.js`, run as a one-shot ECS task). Without this the
# migrator finds no journal and refuses to run rather than reporting a clean
# no-op — see `findMigrationsFolder` in src/db/migrationLedger.ts.
COPY --from=builder /app/packages/backend/drizzle/ packages/backend/drizzle/

# NodeInfo `software.version` when this process has no deployment manifest.
# deploy-aws.yml passes DEPLOY_SHA: the image tag and
# org.opencontainers.image.revision already name the build by that revision.
# Empty on a local or one-shot build; the process then reads package.json.
ARG MENTION_RELEASE_VERSION=
ENV MENTION_RELEASE_VERSION=${MENTION_RELEASE_VERSION}

USER appuser
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:3000/health/ready || exit 1

CMD ["bun", "packages/backend/dist/server.js"]

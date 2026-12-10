# syntax=docker/dockerfile:1.7

FROM node:22-bookworm-slim AS web-build

WORKDIR /app
ARG BUILD_NODE_OPTIONS
ARG NEXT_BUILD_CPUS
ARG PNPM_VERSION=11.9.0
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_STUDIO_ORIGIN
ENV NEXT_TELEMETRY_DISABLED=1
ENV CI=1
ENV NODE_OPTIONS=${BUILD_NODE_OPTIONS}
ENV NEXT_BUILD_CPUS=${NEXT_BUILD_CPUS}
ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}

RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,target=/pnpm/store pnpm install --frozen-lockfile --store-dir=/pnpm/store

COPY VERSION /app/VERSION
COPY CHANGELOG.md /app/CHANGELOG.md
COPY . .
RUN --mount=type=cache,target=/app/.next/cache pnpm run typecheck && NEXT_SKIP_BUILD_TYPECHECK=1 pnpm run build
RUN set -eux; \
    mkdir -p /app/sharp-runtime/node_modules/.pnpm; \
    find node_modules/.pnpm -mindepth 1 -maxdepth 1 -type d -name '@img+sharp-*' -exec cp -a {} /app/sharp-runtime/node_modules/.pnpm/ \;; \
    test -n "$(find /app/sharp-runtime/node_modules/.pnpm -mindepth 1 -maxdepth 1 -type d -name '@img+sharp-linux-*' -print -quit)"; \
    test -n "$(find /app/sharp-runtime/node_modules/.pnpm -mindepth 1 -maxdepth 1 -type d -name '@img+sharp-libvips-linux-*' -print -quit)"

FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
ENV VOZEB_PRO_DATA_DIR=/app/.data
ENV VOZEB_PRO_INTERNAL_ORIGIN=http://127.0.0.1:3000
ENV NODE_OPTIONS=--max-old-space-size=384
ENV UV_THREADPOOL_SIZE=2

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg fonts-noto-cjk postgresql-client && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /app/scripts

COPY VERSION /app/VERSION
COPY CHANGELOG.md /app/CHANGELOG.md
COPY --from=web-build /app/public /app/public
COPY --from=web-build /app/.next/standalone /app
COPY --from=web-build /app/.next/static /app/.next/static
COPY --from=web-build /app/sharp-runtime/node_modules/.pnpm /app/node_modules/.pnpm
COPY scripts/reset-admin-password.mjs /app/scripts/reset-admin-password.mjs
COPY scripts/generation-runtime.mjs /app/scripts/generation-runtime.mjs
COPY scripts/generation-worker-policy.mjs /app/scripts/generation-worker-policy.mjs
COPY scripts/generation-worker-slots.mjs /app/scripts/generation-worker-slots.mjs
COPY scripts/generation-worker.mjs /app/scripts/generation-worker.mjs
COPY scripts/disaster-recovery-core.mjs /app/scripts/disaster-recovery-core.mjs
COPY scripts/disaster-object-storage.mjs /app/scripts/disaster-object-storage.mjs
COPY scripts/disaster-backup.mjs /app/scripts/disaster-backup.mjs
COPY scripts/disaster-restore.mjs /app/scripts/disaster-restore.mjs

RUN cd /app && node -e "require('sharp')"
RUN mkdir -p /app/.data && chown -R node:node /app

EXPOSE 3000
USER node
CMD ["sh", "-c", "cd /app && PORT=3000 node server.js"]

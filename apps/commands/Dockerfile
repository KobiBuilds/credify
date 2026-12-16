# syntax=docker/dockerfile:1.7
FROM node:24-bookworm-slim AS builder

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@12.22.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json turbo.json ./
COPY libraries/helpers/package.json ./libraries/helpers/
COPY libraries/server/package.json ./libraries/server/
COPY apps/commands/package.json ./apps/commands/

RUN pnpm install --frozen-lockfile --filter @credify/commands...

COPY libraries/helpers ./libraries/helpers
COPY libraries/server ./libraries/server
COPY apps/commands ./apps/commands

RUN pnpm run db:generate
RUN pnpm --filter @credify/helpers run build \
 && pnpm --filter @credify/server run build \
 && pnpm --filter @credify/commands run build
RUN pnpm prune --prod --ignore-scripts

FROM node:24-bookworm-slim AS runner

ENV NODE_ENV=production
WORKDIR /app

RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

# Preserve production node_modules (including Prisma CLI from @credify/commands linked into libraries/server)
# plus compiled seed.js, prisma.config.ts, and SQL migrations for pre-deploy ops & DR drills (F019 §4.5)
COPY --from=builder --chown=node:node /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/libraries/helpers/package.json ./libraries/helpers/
COPY --from=builder --chown=node:node /app/libraries/helpers/dist ./libraries/helpers/dist
COPY --from=builder --chown=node:node /app/libraries/server/package.json /app/libraries/server/prisma.config.ts ./libraries/server/
COPY --from=builder --chown=node:node /app/libraries/server/node_modules ./libraries/server/node_modules
COPY --from=builder --chown=node:node /app/libraries/server/dist ./libraries/server/dist
COPY --from=builder --chown=node:node /app/libraries/server/src/database/prisma ./libraries/server/src/database/prisma
COPY --from=builder --chown=node:node /app/apps/commands/package.json ./apps/commands/
COPY --from=builder --chown=node:node /app/apps/commands/node_modules ./apps/commands/node_modules
COPY --from=builder --chown=node:node /app/apps/commands/dist ./apps/commands/dist

RUN mkdir -p /app/libraries/server/node_modules/.bin \
 && ln -sfn /app/apps/commands/node_modules/prisma /app/libraries/server/node_modules/prisma \
 && ln -sfn /app/apps/commands/node_modules/.bin/prisma /app/libraries/server/node_modules/.bin/prisma \
 && chown -h node:node /app/libraries/server/node_modules/prisma /app/libraries/server/node_modules/.bin/prisma

ARG CREDIFY_VERSION=0.0.0-dev
ENV CREDIFY_VERSION=${CREDIFY_VERSION}

USER node

CMD ["node", "apps/commands/dist/cli.js", "config:check"]

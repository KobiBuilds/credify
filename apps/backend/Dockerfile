# syntax=docker/dockerfile:1.7
FROM node:24-bookworm-slim AS builder

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN npm install -g pnpm@12.22.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json turbo.json ./
COPY libraries/helpers/package.json ./libraries/helpers/
COPY libraries/server/package.json ./libraries/server/
COPY apps/backend/package.json ./apps/backend/
COPY sdks/sdk/package.json ./sdks/sdk/
COPY sdks/cli/package.json ./sdks/cli/
COPY sdks/react-verify/package.json ./sdks/react-verify/
COPY sdks/react-certificate/package.json ./sdks/react-certificate/

RUN pnpm install --frozen-lockfile --filter @credify/backend...

COPY libraries/helpers ./libraries/helpers
COPY libraries/server ./libraries/server
COPY apps/backend ./apps/backend

RUN pnpm run db:generate
RUN pnpm --filter @credify/helpers run build \
 && pnpm --filter @credify/server run build \
 && pnpm --filter @credify/backend run build
RUN pnpm prune --prod --ignore-scripts

FROM node:24-bookworm-slim AS runner

ENV NODE_ENV=production
WORKDIR /app

RUN apt-get update && apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

COPY --from=builder --chown=node:node /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/libraries/helpers/package.json ./libraries/helpers/
COPY --from=builder --chown=node:node /app/libraries/helpers/dist ./libraries/helpers/dist
COPY --from=builder --chown=node:node /app/libraries/server/package.json ./libraries/server/
COPY --from=builder --chown=node:node /app/libraries/server/node_modules ./libraries/server/node_modules
COPY --from=builder --chown=node:node /app/libraries/server/dist ./libraries/server/dist
COPY --from=builder --chown=node:node /app/apps/backend/package.json ./apps/backend/
COPY --from=builder --chown=node:node /app/apps/backend/node_modules ./apps/backend/node_modules
COPY --from=builder --chown=node:node /app/apps/backend/dist ./apps/backend/dist

RUN mkdir -p /app/uploads && chown -R node:node /app/uploads

ARG CREDIFY_VERSION=0.0.0-dev
ENV CREDIFY_VERSION=${CREDIFY_VERSION}

USER node
EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||'4000')+'/api/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "apps/backend/dist/main.js"]

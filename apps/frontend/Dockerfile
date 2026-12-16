# syntax=docker/dockerfile:1.7
FROM node:24-bookworm-slim AS builder

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN npm install -g pnpm@12.22.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json turbo.json ./
COPY libraries/helpers/package.json ./libraries/helpers/
COPY libraries/react-shared/package.json ./libraries/react-shared/
COPY apps/frontend/package.json ./apps/frontend/
COPY sdks/sdk/package.json ./sdks/sdk/

RUN pnpm install --frozen-lockfile --filter @credify/frontend...

COPY libraries/helpers ./libraries/helpers
COPY libraries/react-shared ./libraries/react-shared
COPY sdks/sdk ./sdks/sdk
COPY apps/frontend ./apps/frontend

RUN pnpm --filter @credify/helpers run build \
 && pnpm --filter @credify/react-shared run build \
 && pnpm --filter @credify/sdk run build \
 && pnpm --filter @credify/frontend run build

RUN mkdir -p /app/apps/frontend/.next/standalone/apps/frontend/.next \
 && cp -r /app/apps/frontend/.next/static /app/apps/frontend/.next/standalone/apps/frontend/.next/static \
 && if [ -d /app/apps/frontend/public ]; then \
      cp -r /app/apps/frontend/public /app/apps/frontend/.next/standalone/apps/frontend/public; \
    fi

FROM node:24-bookworm-slim AS runner

ENV NODE_ENV=production
ENV HOSTNAME="0.0.0.0"
ENV PORT="3000"
WORKDIR /app

RUN apt-get update && apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack

COPY --from=builder --chown=node:node /app/apps/frontend/.next/standalone ./

ARG CREDIFY_VERSION=0.0.0-dev
ENV CREDIFY_VERSION=${CREDIFY_VERSION}

USER node
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||'3000')+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "apps/frontend/server.js"]

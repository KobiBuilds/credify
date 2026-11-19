FROM node:24-bookworm-slim

RUN npm install -g pnpm@12.22.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json turbo.json ./
COPY libraries/helpers/package.json ./libraries/helpers/
COPY libraries/server/package.json ./libraries/server/
COPY apps/orchestrator/package.json ./apps/orchestrator/

RUN pnpm install --frozen-lockfile --filter @credify/orchestrator...

COPY libraries/helpers ./libraries/helpers
COPY libraries/server ./libraries/server
COPY apps/orchestrator ./apps/orchestrator

RUN pnpm run db:generate
RUN pnpm --filter @credify/orchestrator... run build

ENV NODE_ENV=production
EXPOSE 4100
CMD ["node", "apps/orchestrator/dist/main.js"]

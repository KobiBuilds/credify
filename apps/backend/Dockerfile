FROM node:24-bookworm-slim

RUN npm install -g pnpm@12.22.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json turbo.json ./
COPY libraries/helpers/package.json ./libraries/helpers/
COPY libraries/server/package.json ./libraries/server/
COPY apps/backend/package.json ./apps/backend/

RUN pnpm install --frozen-lockfile --filter @credify/backend...

COPY libraries/helpers ./libraries/helpers
COPY libraries/server ./libraries/server
COPY apps/backend ./apps/backend

RUN pnpm run db:generate
RUN pnpm --filter @credify/backend... run build

ENV NODE_ENV=production
EXPOSE 4000
CMD ["node", "apps/backend/dist/main.js"]

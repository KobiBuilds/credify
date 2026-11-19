FROM node:24-bookworm-slim

RUN npm install -g pnpm@12.22.0
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json turbo.json ./
COPY libraries/helpers/package.json ./libraries/helpers/
COPY libraries/react-shared/package.json ./libraries/react-shared/
COPY apps/frontend/package.json ./apps/frontend/

RUN pnpm install --frozen-lockfile --filter @credify/frontend...

COPY libraries/helpers ./libraries/helpers
COPY libraries/react-shared ./libraries/react-shared
COPY apps/frontend ./apps/frontend

RUN pnpm --filter @credify/frontend... run build

ENV NODE_ENV=production
EXPOSE 3000
CMD ["pnpm", "--filter", "@credify/frontend", "start"]

#!/bin/sh
set -eu

export INTERNAL_API_URL="${INTERNAL_API_URL:-http://127.0.0.1:4000}"

echo "[credify-allinone] Validating runtime configuration..."
node /app/apps/commands/dist/cli.js config:check

if [ "${SKIP_DB_MIGRATE:-false}" != "true" ]; then
  echo "[credify-allinone] Applying Prisma 7 database migrations..."
  (cd /app/libraries/server && ./node_modules/.bin/prisma migrate deploy)
  echo "[credify-allinone] Ensuring idempotent system roles via compiled seed.js..."
  node /app/libraries/server/dist/database/prisma/seed.js
else
  echo "[credify-allinone] SKIP_DB_MIGRATE=true; skipping Prisma migrations and seed."
fi

echo "[credify-allinone] Starting Nginx reverse proxy on :5000..."
nginx

echo "[credify-allinone] Starting backend (:4000), orchestrator (:4100), and frontend (:3000) via pm2-runtime..."
exec pm2-runtime /app/var/docker/ecosystem.config.cjs

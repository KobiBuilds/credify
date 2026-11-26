---
name: local-e2e-stack
description: Boots and verifies Credify's local/cloud-VM live stack (PostgreSQL 18.7 credify_test, Redis 8, PG-backed Temporal without Elasticsearch) and runs isolated test:e2e, temporal:ping, and Playwright test:e2e:browser suites. Use whenever setting up a workspace or executing live QA checklists.
---
# Local & Live-Stack E2E Operations

1. **One-Command Bootstrap (Recommended):**
   ```bash
   bash .agents/setup-env.sh
   ```
   Activates Node 24 LTS + native `pnpm@12.22.0`, boots Docker Compose (`postgres:18.7-alpine`, `redis:8-alpine`, `temporal-db-init`, `temporalio/auto-setup:1.28.1` — falling back to local user-space daemons if Docker is absent), ensures both `credify` and `credify_test` databases exist, generates gitignored `.env` with ephemeral secrets, and runs `db:migrate:deploy`, `db:seed`, and `config:check`.

2. **Manual Docker Compose Stack (when preferred):**
   ```bash
   docker compose up -d postgres redis temporal-db-init temporal
   docker exec credify_postgres psql -U postgres -tc "SELECT 1 FROM pg_database WHERE datname = 'credify_test'" | grep -q 1 || \
     docker exec credify_postgres createdb -U postgres credify_test
   ```

3. **Required Test Environment Variables (`*_test` Guard per `ADR-007`):**
   ```bash
   export DATABASE_URL="postgresql://postgres:postgres_dev_only@127.0.0.1:5432/credify_test?schema=public"
   export REDIS_URL="redis://127.0.0.1:6379"
   export TEMPORAL_ADDRESS="127.0.0.1:7233"
   export TEMPORAL_NAMESPACE="default"
   export TEMPORAL_TLS="false"
   export JWT_SECRET="$(openssl rand -hex 32)"
   export ENCRYPTION_LOCAL_KEY="$(openssl rand -hex 32)"
   export MAIN_URL="http://localhost:3000"
   export FRONTEND_URL="http://localhost:3000"
   export API_BASE_URL="http://localhost:4000/api"
   export STORAGE_PROVIDER="local"
   export ENCRYPTION_PROVIDER="local"
   export EMAIL_PROVIDER="console"
   export BILLING_ENABLED="false"
   ```

4. **Run Live Verification Gates (`ADR-007` & `ADR-008`):**
   - **Parallel Isolated Node Integration & E2E Suites:**
     ```bash
     pnpm run test:e2e
     ```
     Each workspace runs in its own isolated PostgreSQL schema and Redis DB (`@credify/server` → `e2e_server`/DB `1`, `@credify/backend` → `e2e_backend`/DB `2`, `@credify/orchestrator` → `e2e_orchestrator`/DB `3`) with `FORCE_REDIS_IN_TESTS="true"` via `scripts/e2e-prepare-schema.mjs`.
   - **Playwright Chromium Browser E2E:**
     ```bash
     pnpm run db:migrate:deploy && pnpm run db:seed
     pnpm --filter @credify/frontend exec playwright install --with-deps chromium
     pnpm run test:e2e:browser
     ```
   - **Live Full-Stack Dev Servers (`:3000`, `:4000`, `:4100`):**
     ```bash
     pnpm run dev
     ```

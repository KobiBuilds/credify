# Deploying Credify on Railway

Deploy Credify's multi-arch all-in-one container (`var/docker/Dockerfile.allinone`) on Railway with managed PostgreSQL 18.7, Redis 8, and Temporal (or Temporal Cloud).

## Services

1. **PostgreSQL** (`postgres:18.7-alpine` or Railway managed Postgres)
2. **Redis** (`redis:8-alpine` or Railway managed Redis)
3. **Temporal** (`temporalio/auto-setup:1.28.1` backed by Postgres, or Temporal Cloud with `TEMPORAL_TLS=true` + `TEMPORAL_API_KEY`)
4. **Credify All-in-One App** (uses `deploy/railway/railway.json` targeting `var/docker/Dockerfile.allinone`, exposes `PORT=5000`, healthcheck `/api/health`)

## Required Environment Variables

| Variable | Example / Generation |
| :--- | :--- |
| `PORT` | `5000` |
| `MAIN_URL` | `https://<your-railway-domain>` |
| `FRONTEND_URL` | `https://<your-railway-domain>` |
| `API_BASE_URL` | `https://<your-railway-domain>/api` |
| `INTERNAL_API_URL` | `http://127.0.0.1:4000` |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `REDIS_URL` | `${{Redis.REDIS_URL}}` |
| `TEMPORAL_ADDRESS` | `${{Temporal.RAILWAY_PRIVATE_DOMAIN}}:7233` (or Temporal Cloud endpoint) |
| `JWT_SECRET` | Generate via `openssl rand -hex 32` |
| `ENCRYPTION_PROVIDER` | `local` |
| `ENCRYPTION_LOCAL_KEY` | Generate 64-char hex key via `openssl rand -hex 32` |
| `STORAGE_PROVIDER` | `local` (attach a Railway Volume at `/uploads`) or `s3` |
| `UPLOAD_DIRECTORY` | `/uploads` |
| `BILLING_ENABLED` | `false` |
| `TRUST_PROXY` | `1` |

## Operational Notes

- **Container Port:** The all-in-one container serves Nginx on port `5000` (proxying Next.js on `3000` and NestJS on `4000`). Ensure Railway targets `PORT=5000` with healthcheck path `/api/health`.
- **PostgreSQL 18 + Temporal Schema Setup:** `temporalio/auto-setup:1.28.1` bundles an older PostgreSQL client that can fail against PostgreSQL 18 if `SKIP_SCHEMA_SETUP` is left unset. When self-hosting Temporal on Railway against PostgreSQL 18, run the one-shot schema initializer (`temporalio/admin-tools:1.28.1-tctl-1.18.4-cli-1.4.1`) with `SQL_PLUGIN=postgres12` before starting Temporal with `SKIP_SCHEMA_SETUP=true` (see `docker-compose.selfhost.yml`), or connect to Temporal Cloud via `TEMPORAL_TLS=true` and `TEMPORAL_API_KEY`.


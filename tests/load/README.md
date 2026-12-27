# Credify `k6` Load & Soak Testing Suite (`F024` Pillar 4)

These scripts validate non-functional SLOs against a non-production or staging Credify deployment (`https://your-credify.example.com`). **Never execute destructive or high-VU load tests against production.**

## Prerequisites

- Install [`k6`](https://k6.io/docs/get-started/installation/).
- When executing high-concurrency bursts against a staging instance, temporarily raise `RATE_LIMIT_MULTIPLIER` (e.g., `RATE_LIMIT_MULTIPLIER=50` per `F019 §4.4` so `POST /api/verify`'s `60/60s` per-IP limit handles 20+ VUs from a single runner IP), then revert it to `1` afterward.

## 1. Public Portal & OBv3 Verification Load (`public-portal-verify.k6.js`)

Fetches the signed OBv3 JSON-LD once inside `setup()`, then ramps concurrent VUs against:
- `GET /api/public/portal/credentials/:id` (default `PORTAL_P95_MS=350`, configurable for cross-region WAN runners)
- `POST /api/verify` (default `VERIFY_P95_MS=300`, `http_req_failed < 0.5%`, configurable via `VERIFY_P95_MS`)

> **Note:** Use `PORTAL_MAX_VUS` and `PORTAL_DURATION` (not `K6_DURATION`, which k6 treats as a built-in `--duration` CLI override that replaces `options.stages` with 1 VU).

### Light Profile

```bash
API_BASE_URL="https://your-credify.example.com/api" \
CREDENTIAL_ID="<active-credential-uuid>" \
PORTAL_MAX_VUS=10 \
PORTAL_DURATION="30s" \
k6 run tests/load/public-portal-verify.k6.js
```

### Full Release Profile

```bash
API_BASE_URL="https://your-credify.example.com/api" \
CREDENTIAL_ID="<active-credential-uuid>" \
PORTAL_MAX_VUS=50 \
PORTAL_DURATION="3m" \
k6 run tests/load/public-portal-verify.k6.js
```

## 2. Batch Issuance & Async Jobs Polling (`batch-issuance.k6.js`)

Strictly requires a `cred_test_*` sandbox API key (`isTest: true`) with **both `credentials:write` and `jobs:read` scopes** so load benchmarks never consume live quotas or dispatch real recipient emails.

```bash
API_BASE_URL="https://your-credify.example.com/api" \
CREDIFY_TEST_API_KEY="cred_test_<replace-at-runtime>" \
BATCH_SIZE=15 \
K6_VUS=2 \
K6_ITERATIONS=4 \
k6 run tests/load/batch-issuance.k6.js
```

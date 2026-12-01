# Credify `k6` Load & Soak Testing Suite (`F024` Pillar 4)

These scripts validate non-functional SLOs against `dev` (light profile) and `stage` (full release profile). **Never execute destructive or high-VU load tests against production.**

## Prerequisites

- Install [`k6`](https://k6.io/docs/get-started/installation/).
- When executing high-concurrency bursts against `dev` or `stage`, coordinate with the operator to temporarily raise `RATE_LIMIT_MULTIPLIER` (e.g., `RATE_LIMIT_MULTIPLIER=10` per `F019 §4.4`) on the target environment, then revert it to `1` afterward.

## 1. Public Portal & OBv3 Verification Load (`public-portal-verify.k6.js`)

Fetches the signed OBv3 JSON-LD once inside `setup()`, then ramps concurrent VUs against:
- `GET /api/public/portal/credentials/:id` (`p(95) < 350ms`)
- `POST /api/verify` (`p(95) < 300ms`, `http_req_failed < 0.5%`)

### Light Profile (`dev`)

```bash
API_BASE_URL="https://dev-api.example.com/api" \
CREDENTIAL_ID="<active-credential-uuid>" \
K6_MAX_VUS=10 \
K6_DURATION="30s" \
k6 run tests/load/public-portal-verify.k6.js
```

### Full Release Profile (`stage`)

```bash
API_BASE_URL="https://stage-api.example.com/api" \
CREDENTIAL_ID="<active-credential-uuid>" \
K6_MAX_VUS=50 \
K6_DURATION="3m" \
k6 run tests/load/public-portal-verify.k6.js
```

## 2. Batch Issuance & Async Jobs Polling (`batch-issuance.k6.js`)

Strictly requires a `cred_test_*` sandbox API key (`isTest: true`) so load benchmarks never consume live quotas or dispatch real recipient emails.

```bash
API_BASE_URL="https://dev-api.example.com/api" \
CREDIFY_TEST_API_KEY="cred_test_<replace-at-runtime>" \
BATCH_SIZE=15 \
K6_VUS=2 \
K6_ITERATIONS=4 \
k6 run tests/load/batch-issuance.k6.js
```

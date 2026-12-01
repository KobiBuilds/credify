---
id: ADR-009
title: Lean Solopreneur Cloud Operations, Split Infra Repository, Smart-Hybrid GCP Topology, Billing Guardrails & 4-Pillar QA
status: accepted
date: 2026-11-30
---

# ADR-009 — Lean Cloud Operations, Split Infra Repo, Smart-Hybrid GCP & 4-Pillar QA

## Context

With Milestones 0–3 (`F001`–`F018`) verified, Credify is feature-complete for Commercial Open-Source (COSS) launch. Taking Credify live in real `dev`, `stage`, and `prod` environments on Google Cloud Platform (`europe-west1` primary, `europe-west4` DR backups) exposed four interrelated architectural and operational tensions:

1. **COSS Repository Boundary:** Credify's core application (`apps/*`, `libraries/*`) is public `AGPL-3.0` (with `MIT` SDKs under `sdks/*`). Storing Credify Cloud's production GCP project IDs, Terraform state bindings, Cloud Armor/Tunnel configurations, alerting webhooks, and incident runbooks directly in the public repo leaks operational topology and mixes Cloud-specific deployment mechanics with self-hostable product code. Conversely, putting product-level operational features (readiness probes, non-root hardened Dockerfiles, OpenTelemetry, GCP KMS/GCS adapters, user `/jobs` dashboard, `AuditLog`, GDPR DSAR, and live QA harnesses) into a private repo would violate `CONSTITUTION.md` Law #3 (Zero-Fork Self-Hosted Parity).
2. **Solopreneur Fixed-Cost Discipline vs. Seamless HA Scaling:** Deploying GKE Autopilot + Cloud SQL + Memorystore + External Application LB + Cloud Armor + Cloud NAT across `dev`, `stage`, and `prod` from Day 1 costs ~\$160–\$275/mo for `dev` alone and ~\$1,500–\$1,900/mo for all three environments — excessive burn for an early-stage solopreneur even with GCP credits. Yet naive "all-local-disk single VPS" setups create painful file-storage migrations, signing-key re-encryption, and rewrite debt when scaling later.
3. **Production Runtime & Governance Gaps:** A pre-deployment codebase audit revealed concrete gaps in `credify` itself:
   - Single-stage Dockerfiles running as `root` without `HEALTHCHECK` or a dedicated `@credify/commands` image.
   - Static `GET /api/health` in `apps/backend` (no `/health/live` vs. `/health/ready` dependency checks, no `app.enableShutdownHooks()`, no HTTP security headers middleware or `X-Powered-By` removal); `AuthRateLimitGuard` already protects auth and most public endpoints, but omits standard `X-RateLimit-Limit` / `X-RateLimit-Remaining` headers and `RATE_LIMIT_MULTIPLIER` scaling, and leaves a small set of remaining public read routes (`GET /api/public/credentials/:id`, `DidController`, `StatusListsController`, `LtiWellKnownController`, `StorageController`) unguarded.
   - No GCP-native keyless adapters (`gcp-kms`, `gcs`), unwired `SENTRY_DSN`, and no OpenTelemetry tracing, structured JSON logging, or Prometheus metrics.
   - No unified user-facing Async Jobs monitor (`/jobs`), no scheduled DB/GCS retention cleanup workflow for expired tokens/preflights/idempotency records, no immutable tenant `AuditLog`, and no GDPR DSAR export/erasure flow.
4. **Continuous Quality, Cost & Security Assurance:** Localhost CI tests alone cannot catch real-environment regressions (Cloudflare custom CNAMEs, GCS signed URLs, Cloud KMS envelope encryption, Resend email, Stripe webhooks, Google Wallet passes, or container/IaC vulnerabilities). Unchecked cloud resources also risk silent credit/cost overruns without mandatory budget alerts.

## Decision

1. **Strict Two-Repository COSS Split:**
   - **Public `credify` repository (`AGPL-3.0` + `MIT`):** Owns **100% of product-level production readiness** (`F019`–`F024`): hardened multi-stage non-root Dockerfiles, `/health/live` & `/health/ready`, `SIGTERM` drain, security middleware, runtime feature flags, `GcpKmsProvider` & `GcsStorageProvider`, OpenTelemetry/JSON logging/Prometheus/Sentry, `/jobs` Activity Center & data-hygiene cron, immutable `AuditLog` & GDPR DSAR, deployed-env E2E/agentic/human/`k6` QA harnesses, and CI DevSecOps pipelines (Gitleaks, CodeQL, Semgrep, Trivy, Cosign + SBOM, SonarCloud, OWASP ZAP). Self-hosters receive every capability with zero paywall gating (`Law #3`).
   - **Private `credify-cloud-infra` repository:** Owns Credify Cloud's GCP Terraform modules (`dev`, `stage`, `prod` stacks), environment Compose/Helm overlays, GitHub Actions WIF deployment pipelines, Cloudflare for SaaS + Tunnel IaC, GCP Monitoring SLO policies & Billing Budget alerts, backup/DR restore-drill jobs, and operator runbooks.

2. **Three-Project Environment Isolation & Immutable Digest Promotion:**
   - Isolate `dev`, `stage`, and `prod` into three dedicated GCP projects (`credify-dev`, `credify-stage`, `credify-prod`) linked to one GCP Billing Account (`europe-west1` primary, `europe-west4` DR backups). Provision `credify-dev` immediately; parameterize `stage` and `prod` from the exact same Terraform modules.
   - Build immutable multi-arch container images (`@sha256:...`) once in `credify` CI, sign with Cosign + attach SBOM, push to Artifact Registry (`europe-west1`), and promote the exact same digest across `dev` (auto on `main`) → `stage` (manual approval) → `prod` (manual approval + rollout verification).

3. **Smart-Hybrid Fixed-Cost Stage 1 Topology with Zero-Rewrite 3-Stage Scaling:**
   - **Stage 1 (Solopreneur Launch — ~\$36/mo `dev`, ~\$115/mo all 3 envs):**
     - Run `frontend`, `backend`, `orchestrator`, PG-backed `Temporal Server`, `PostgreSQL 18.7` (on a dedicated attached `pd-balanced` data disk), `Redis 8`, internal HTTP-only `Caddy`, and `cloudflared` via Docker Compose on one GCE VM per environment (`e2-medium` 4 GB in `dev`; on-demand/auto-sleep `e2-medium` in `stage`; dedicated `e2-standard-2` 8 GB in `prod`).
     - Keep **near-\$0, hard-to-migrate cloud primitives managed on GCP from Day 1 (< \$3/mo):** `GCS` (`STORAGE_PROVIDER=gcs`), `Cloud KMS` (`ENCRYPTION_PROVIDER=gcp-kms` with 30-day destroy delay & IAM separation), `Secret Manager` (hydrated into root-only `tmpfs` `/run/credify/env` at deploy), `Artifact Registry`, and `Cloud Logging / Monitoring / Trace / Uptime Checks` via GCP Ops Agent.
     - **Least-Privilege GCP IAM Separation:** The runtime VM Service Account (and later GKE Workload Identity SA) receives `roles/cloudkms.cryptoKeyEncrypterDecrypter` + `roles/cloudkms.viewer` (scoped to the single CryptoKey, never destroy/admin permissions), `roles/storage.objectAdmin` + `roles/storage.legacyBucketReader` (scoped to the environment bucket), and `roles/iam.serviceAccountTokenCreator` (scoped to itself for keyless V4 signed URLs via `iamcredentials.googleapis.com`). The DR restore-drill SA receives `roles/cloudkms.cryptoKeyDecrypter` + `roles/cloudkms.viewer` only (paired with `ENCRYPTION_READ_ONLY="true"`).
     - Route all inbound HTTP/HTTPS and white-label custom CNAMEs via **Cloudflare for SaaS (`DOMAIN_PROVIDER=cloudflare`) → Cloudflare Tunnel (`cloudflared`) catch-all ingress → dedicated internal HTTP-only Caddyfile** (distinct from self-host `var/docker/Caddyfile` which runs public `:443` On-Demand TLS), preserving `X-Forwarded-Proto: https` and `X-Forwarded-Host` with `TRUST_PROXY` configured in `apps/backend`. This leaves **zero open inbound firewall ports** on any VM (deployments and operator access use keyless GitHub WIF + **GCP IAP SSH** exclusively).
     - Back up PostgreSQL 18 to a versioned/retention-locked `europe-west4` GCS bucket (daily encrypted `pg_dump` + disk snapshots in `dev`; continuous `WAL-G`/`pgBackRest` PITR with RPO `< 5 min` in `prod`) plus an automated restore-and-verify drill that decrypts a canary `OrganizationKey` via Cloud KMS (`ENCRYPTION_READ_ONLY=true`) and verifies a canary OBv3 credential.
   - **Stage 2 (Managed Data Extraction — zero app changes):** Provision Cloud SQL PG 18 HA + Memorystore Redis HA in the same VPC, restore/cut over Postgres, swap `DATABASE_URL` and `REDIS_URL` in Secret Manager, and remove `postgres`/`redis` from Compose.
   - **Stage 3 (Multi-Zone Enterprise HA — zero app changes):** Apply the `gke-autopilot` Terraform module + Helm chart in the same GCP project using the identical `@sha256` images, GCS buckets, Cloud KMS key ring, Cloud SQL, Memorystore, and Cloudflare for SaaS fallback origin.

4. **Mandatory Cost Control & GCP Billing Budget Alerts:**
   - Every GCP environment (`dev`, `stage`, `prod`) **must** provision Terraform-managed **GCP Cloud Billing Budget alerts** (`google_billing_budget`) as a non-negotiable launch gate — never optional.
   - Thresholds fire notifications at **50%, 80%, 100%, and 120%** of forecasted and actual monthly spend (e.g., \$50/mo budget in `dev` alerting at \$25, \$40, \$50, \$60; \$25/mo in `stage`; tuned per stage in `prod`) routed via Cloud Monitoring / Pub/Sub to operator email & Slack, paired with Artifact Registry cleanup policies (prune untagged images `> 14d`) and non-prod VM stop/start scheduling to guarantee predictable solopreneur spend.

5. **4-Pillar Testing Infrastructure & DevSecOps Gate (`F024`):**
   - Extend `ADR-007` with four continuous verification pillars: (1) post-deploy & scheduled deployed-environment E2E (`test:e2e:live`) against an isolated synthetic QA org (`qa-synthetic-*`), (2) continuous agentic exploratory & regression QA (`.agents/skills/live-qa-agent/SKILL.md` + CI workflow), (3) versioned Human UAT checklists + deterministic `qa:seed` generator, and (4) `k6` load/soak + Playwright visual & rendered artifact golden diffs.
   - Enforce automated security gates across PRs, images, IaC, and live `dev`: Gitleaks, CodeQL, Semgrep, SonarCloud (free for public `credify`), Trivy (`fs`/`image`/`config`), Syft SBOM + Cosign signing, weekly OWASP ZAP DAST (`specs/openapi/v1.openapi.json`), and GCP Security Command Center (Standard) with a pre-prod Credify threat-model/IDOR/crypto audit checklist.

## Alternatives Considered

- **Day-1 GKE Autopilot + Cloud SQL + Memorystore + Cloud Armor:** Cleanest multi-zone HA immediately, but costs ~\$160–\$275/mo for `dev` alone and ~\$1,500+/mo across three environments — unsustainable fixed burn for a solopreneur pre-revenue. Deferred cleanly to Stage 3 with zero app rewrites.
- **All-on-VM Local Disk Uploads & Local AES Master Key:** Saves ~\$2/mo initially, but couples binary artifacts and signing-key custody to a single VM disk and requires a risky live storage + envelope re-encryption migration before horizontal scaling.
- **Single Public Repo Containing GCP Terraform & Prod Runbooks:** Leaks Credify Cloud operational details into the AGPL repository and invites accidental credential/config coupling.
- **Commercial Enterprise CNAPP (Wiz) on Day 1:** Requires ~\$25k–\$30k+/yr enterprise contract; OSS/GCP-native scanners (Trivy + Semgrep + CodeQL + SonarCloud + ZAP + GCP SCC) deliver comparable coverage at \$0 in `dev` while keeping IAM hooks ready for Wiz when enterprise revenue justifies it.

## Consequences

- `credify` remains 100% self-hostable and cloud-agnostic (`AWS`, `GCP`, or `local` providers via Law #9) while gaining enterprise-grade runtime hardening, observability, `/jobs` UX, `AuditLog`, GDPR DSAR, and 4-pillar QA (`F019`–`F024`).
- Credify Cloud can launch `dev` on GCP for **~\$36/mo** (and all three environments for **~\$115/mo**) with **\$0/mo** third-party dev cash outlay, hard GCP Billing Budget guardrails, zero open inbound VM ports, and a mechanical drop-in upgrade path to Cloud SQL + GKE Autopilot.
- Every future change in `credify` is automatically guarded by unit tests, localhost live-stack E2E/Playwright, post-deploy live-env regression, agentic exploratory QA, and DevSecOps scanning.

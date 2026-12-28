---
id: ADR-011
title: Pre-Launch v1.0.0 Protocol Seams, B2B API 2027-01-01 Reliability & Day-1 UX Polish
status: accepted
date: 2026-12-27
---

# ADR-011 — Pre-Launch `v1.0.0` Protocol Seams, B2B API `2027-01-01` Reliability & Day-1 UX Polish

## Context

Following completion of Milestones 0–9 (`F001`–`F038`, `v1.0.0-rc.2`), Credify remains deployed only to internal `dev` with **zero production tenants** (`stage` and `prod` are unlaunched). A pre-launch architectural, cryptographic, API, operational, and UX audit identified structural seams and integrity bugs that are inexpensive to resolve before `v1.0.0` ships to production, but permanently breaking or costly once external B2B/EdTech integrators, learners, and multi-standard wallets adopt the platform:

1. **Forward-Compatibility & Key Custody Seams:** `CredentialStandardProvider` currently passes raw `privateKeyPkcs8Pem` strings across the signing boundary (blocking future Cloud KMS / AWS KMS asymmetric HSM signing), `OrganizationKey` enforces `encryptedPrivateKey NOT NULL` and a single active key per `(organization_id, algorithm)` (blocking HSM keys and simultaneous P-256 Multikey + X.509 DS keys), `IssuedCredential` enforces `signedPayloadJson NOT NULL` and a strict Bitstring-only `CHECK` constraint (blocking native `VC-JWT`, `SD-JWT-VC`, and status-less/Token-Status-List standards such as OBv4, CLR v2, and OpenID4VCI/VP), and `EncryptionService` ciphertexts (`enc:v1:...`) carry no provider discriminator for zero-downtime provider migration.
2. **Custom Domain DID Anchoring & Live Crypto Integrity:** Auto-switching `issuer.id` to `did:web:<custom>` without persisting per-credential `issuerDid` mutates `issuer.id` on `PATCH`/GDPR erasure (breaking OB-30 §10 refresh), deleting a custom domain has no active-credential guard and leaves platform StatusLists cached under the dead DID (breaking up to 131,072 credentials per shard), `ecdsa-sd-2023` public endpoints have fail-open / PII redaction leaks and a verifier base-proof refresh downgrade bug, `patchCredential` lacks optimistic CAS (risking lost updates, Temporal workflow ID collisions, and GDPR PII resurrection), and `SigningKeyService` key rotation/revocation + `PrivacyDsarService` erasure run serial KMS/signing inside default 5-second Prisma transactions.
3. **B2B API (`2027-01-01`), SDK, MCP & Pre-Freeze `v1` Workflow Reliability:** `POST /api/v1/credentials` returns two incompatible `200` shapes (`DryRunCredentialResponseDto` for `?dry_run=true` vs `IssuedCredentialDto` for `externalId` dedup), OpenAPI `3.1.0` uses OpenAPI 3.0 `nullable: true` (stripping nullability on `certificateDesign`/`badgeDesign` in `@credify/sdk`), `POST /api/v1/credentials/batch` sits on Express's `100kb` body limit (failing `413` well below 500 items), MCP `resources/read` uses legacy UUID regexes (failing `404` on `dsn_`/`ach_`/`crd_` IDs), `deliver-webhook.v1.ts` only retries for 2.7 minutes without dual-secret rotation grace windows, `issue-credential.v1.ts` sends claim emails immediately for future `validFrom` (with `409` preview images) and aborts webhooks on email/velocity-ramp errors, `flushBillingMetersWorkflowV1` is unscheduled, and Redis clients can permanently latch `redisReady = false` or lose daily quotas to `volatile-lru` eviction from cached 24h idempotency payloads.
4. **Broken/High-Friction Day-1 UX Surfaces:** Design Studio's Image layer has no upload endpoint (`seal.png` placeholder), Preview overwrites live DB designs, SVG import retains placeholder `<rect>`s, and only sans-serif fonts are bundled; issuers have no "Resend Claim Email" action or Issued Detail drawer; `/register` hides OAuth buttons; `/billing` hides paid plan entitlements and exposes a misleading per-org `sso` label; Brand Kit is split across `/settings` and `/domains` inside collapsed "Advanced Settings"; and `/c/[id]` lacks LinkedIn Feed/X/Email shares and light-brand-color contrast protection.

## Decision

We authorize **Milestone 10 (`F039`–`F041`)** in `KobiBuilds/credify` (paired with `I008`/`I009` in `KobiBuilds/credify-cloud-infra`) as the final pre-`v1.0.0` hardening wave:

1. **Final Pre-`v1.0.0` Baseline Migration Squash & Pre-Freeze `v1` Workflow Hardening (`F039`, `F040`):**
   - Squash the incremental pre-launch migrations (`00000000000000_init_v1` through `20261224010000_f036_*`) together with `F039`'s polymorphic envelope, key custody, `IssuedEndorsement.issuerDid`, and dual-secret webhook columns into a single clean `00000000000000_init_v1` baseline migration (executed with one final clean `dev` reset before `stage` and `prod` launch).
   - Harden `deliver-webhook.v1.ts` (~22.3h exponential backoff, `maximumAttempts: 1`, `workflowExecutionTimeout: "36h"`), extract deferred/resent claim email dispatch into a detached `send-credential-email.v1.ts` (`ParentClosePolicy.ABANDON`, sleeping until future `validFrom` without blocking `issue-batch.v1.ts` or hitting the 15-minute `issue-credential.v1.ts` timeout), and decouple email failures from webhook emission / batch `failedCount` in-place while zero production Temporal histories exist. Once `v1.0.0` deploys to `stage`/`prod`, Law #7 immutability and additive-only migration rules apply permanently.
2. **Hybrid Custom-Domain Anchoring & Async `CredentialSigner` Port (`F039`):**
   - Keep `credential.id`, `statusListCredential`, and `achievement.id` platform-hosted (resilient to customer DNS lapses), persist immutable `issuerDid` per `IssuedCredential`, sign platform StatusLists exclusively with the immutable platform DID (`did:web:<platform>:orgs:<orgId>`), and block deleting custom domains referenced by active credentials unless an explicit break-glass confirmation is supplied and audit-logged.
   - Replace raw `privateKeyPkcs8Pem` on `SigningKeyMaterial` with an async `CredentialSigner` port (`sign(data, algorithm)`), add `enc:v2:<provider>:<keyId>:<base64>` multi-provider envelope format in `EncryptionService` (while reading `enc:v1:...`), and add polymorphic `proofFormat` / `signedPayloadCompact` / `OrganizationKey.signerProvider` + `keyUsage` seams.
3. **Clean Dedicated B2B Dry-Run Endpoint & Strict OpenAPI 3.1.0 (`F040`):**
   - Move B2B dry-run to `POST /api/v1/credentials/dry-run` so `POST /api/v1/credentials` unambiguously returns `IssuedCredentialDto` for both `201 Created` and `200 OK` (`externalId` dedup), fix all OpenAPI 3.1.0 JSON Schema 2020-12 nullability, honor `Accept` negotiation on `GET /api/public/credentials/:id`, fix MCP prefixed-ID resource URIs, and harden Redis/PG Pool/batch/playground concurrency.
4. **Surgical Day-1 UX Polish (`F041`):**
   - Fix the 4 verified Day-1 UX gaps (Resend Email + Issued Detail Drawer, Funnel/Portal/Billing honesty, Design Studio overlay asset upload + non-destructive draft Preview + OFL Serif/Script fonts, and Sidebar IA + unified Brand Kit) without expanding into post-launch roadmap items (per-org SAML/SCIM, pathways, automated reminder crons, i18n, or full WYSIWYG Undo/Redo).

## Alternatives Considered

- **Moving `credential.id` and `statusListCredential` onto customer custom domains:** Rejected because an expired customer DNS/CNAME would immediately break status-list revocation checks and JSON-LD resolution for every issued credential, whereas hybrid anchoring preserves white-label `did:web:<custom>` identity and `/c/<code>` portals while keeping resolution resilient.
- **Making `recipientEmail` and `achievementName` nullable in `v1.0.0`:** Deferred to the future CLR v2 / OpenID4VCI specs (`DROP NOT NULL` is an instant, non-blocking metadata operation in PostgreSQL) to avoid unnecessary 40-file TypeScript ripple right before launch.
- **Keeping `?dry_run=true` on `POST /api/v1/credentials` with an OpenAPI `oneOf` union:** Rejected because splitting `POST /api/v1/credentials/dry-run` while zero external integrators exist yields strictly typed generated SDKs across TypeScript, Python, and Go.

## Consequences

- `v1.0.0` launches to `stage` and `prod` with a single clean baseline migration, forward-compatible polymorphic payload/signer/encryption seams, compliant OpenAPI 3.1.0 + `@credify/sdk`, reliable ~24h webhook delivery with dual-key secret rotation, and zero known crypto/privacy/transaction-timeout defects.
- `CONSTITUTION.md` Laws #1–#10 remain fully upheld (including 100% zero-paywall self-hosted parity under Law #3 and strict MIT SDK isolation under Law #2).

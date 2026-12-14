---
id: F027
title: Open Badges 3.0 Rich Data Model & TrustEd Credentials Profile, Dereferenceable HTTPS Achievements & §9.2 EndorsementCredential Platform
milestone: M5
wedge: W1 / W3
license_zone: AGPL-3.0 + MIT
status: in-progress
depends_on: [F026]
---

# F027 — Open Badges 3.0 Rich Data Model, Dereferenceable HTTPS Achievements & `§9.2` `EndorsementCredential` Platform

> **Sequential Implementation Prerequisite:** `F027` depends on [`F025`](./F025-obv3-core-conformance-baking-and-validator-gate.md) and [`F026`](./F026-obv3-lifecycle-refresh-and-verifier-parity.md) (`Obv3SchemaValidator`, `VerificationKeyResolverService`, `vc-jwt.util.ts`, `1EdTechCredentialRefresh`, and `W3C Bitstring Status List v1.0`). Both `F025` and `F026` MUST be implemented and `verified` before `F027` implementation begins.

## 1. Objective & Market Link

Elevate Credify from basic Open Badges 3.0 compliance (`F025`/`F026`) into a full **enterprise, higher-education, and accreditor-grade OB 3.0 & TrustEd Credentials platform** (`Wedge #1` & `Wedge #3`):

1. **Rich OB 3.0 `Achievement` & `AchievementSubject` Data Model (`OB-30 §B.1.1`, `§B.1.3`, `§D.4`–`§D.7`):**
   - Support the complete OB 3.0 `v1.4.5` achievement & subject vocabulary across templates (inheritable defaults) and issued credentials (per-recipient values & overrides, including single, B2B `/api/v1`, batch, Roster, LTI 1.3, and MCP issuance):
     - **`Achievement`:** `achievementType` (all 31 standard OB 3.0 enum values + `ext:` extensions), `alignment[]` (CASE, Credential Engine CTDL, ESCO, O*NET frameworks), `creditsAvailable`, `criteria.id` (external rubric/syllabus URL), `resultDescription[]`, `humanCode`, `fieldOfStudy`, `specialization`, `tag[]`, `version`, and `inLanguage` (BCP-47).
     - **`AchievementSubject`:** `result[]` (`value`, `achievedLevel`, `status`, `resultDescription`, `alignment`), `creditsEarned`, `activityStartDate`, `activityEndDate`, `licenseNumber`, `role`, `term`, `narrative`, and optional `credentialSubject.id` (learner DID/URI).
2. **Dereferenceable HTTPS `achievement.id` URLs (Replacing `urn:uuid:...`):**
   - Emit canonical, dereferenceable HTTPS `achievement.id` URIs so wallets, job boards, registries, and third-party endorsers can resolve and endorse achievements directly:
     - Explicit external `https://` `externalAchievementId` override when configured (e.g., Credential Engine CTID URL);
     - Otherwise canonical template URL `https://<apiOrigin>/api/public/achievements/<templateId>` for template-backed credentials (`GET /api/public/achievements/:templateId`);
     - Otherwise per-credential fallback `https://<apiOrigin>/api/public/credentials/<id>/achievement` (`GET /api/public/credentials/:id/achievement`).
3. **End-to-End `OB-30 §9.2` `EndorsementCredential` Verification, Issuance & Attachment:**
   - **Verify (`VerifierService`):** Verify standalone `EndorsementCredential`s (JSON-LD or `VC-JWT`, VC `2.0` or VC `1.1`) AND embedded `endorsement` / `endorsementJwt` arrays across `AchievementCredential`, `Achievement`, `issuer`, and `achievement.creator` (capped at `10` entries, recursion depth `1`, bounded concurrency & `6s` wall-clock budget, non-fatal per-endorsement reporting on valid parent credentials).
   - **Issue (`EndorsementsService`):** Allow Credify organizations to issue signed OB 3.0 `EndorsementCredential`s via `CredentialStandardManager.getProvider("OBV3").signEndorsement(...)` (`eddsa-rdfc-2022`, `credentialSchema`, `refreshService`, `BitstringStatusListEntry` revocation via existing `StatusList` shards, Cloud quota gating per Law #3, and public dereferenceable `GET /api/public/endorsements/:id`).
   - **Attach (`Organization` & `CredentialTemplate`):** Allow organizations to attach up to **`5`** pre-verified endorsements on their issuer `Profile` and up to **`5`** on each `CredentialTemplate` (guaranteeing `<= 10` total embedded endorsements per Credify credential, strictly requiring `valid === true`, exact `credentialSubject.id` target match, and VC `2.0` strict schema + nested parent `jsonld` `safe: true` compatibility for JSON-LD attachments).
4. **Full Vertical Slice:** Expose across session APIs, B2B `/api/v1` + regenerated OpenAPI (`specs/openapi/v1.openapi.json`), MCP tools, MIT `@credify/sdk` & `@credify/react-verify`, Template Studio, Settings/Endorsements UI, Public Portal `/c/[id]`, and `/verify`.

---

## 2. Explicit Non-Goals

- OB 3.0 Host / Wallet OAuth 2.0 REST API (`/ims/ob/v3p0/credentials`, `/ims/ob/v3p0/profile`, `/ims/ob/v3p0/service-description`) and W3C `ecdsa-sd-2023` selective disclosure cryptosuite — explicitly split into planned **`F028`**.
- Recursive endorsement-of-endorsement verification (depth > 1) — embedded endorsement verification is strictly bounded at depth `1`, max `10` entries, concurrency `4`, and `6_000ms` total wall-clock budget to eliminate amplification/DoS vectors.
- Retroactively re-signing already-issued credentials when a `CredentialTemplate` or `Organization` attaches/removes an endorsement (newly attached endorsements apply to future issuances and explicit live `PATCH` re-signs; historical issued credentials remain immutable unless patched).
- Adding new RBAC `Permission` enum entries or `ApiKeyScope` enum values — `F027` maps cleanly onto existing `workspace:credentials:*`, `workspace:templates:manage`, and `org:read`/`org:update` permissions and `credentials:*` / `templates:manage` API key scopes so zero `roles` seed migrations are needed.
- Modifying private `credify-cloud-infra` Terraform or Compose files.

---

## 3. Data Model & Migrations

**Prisma Schema Changes ([`libraries/server/src/database/prisma/schema.prisma`](../../libraries/server/src/database/prisma/schema.prisma) — 1 non-breaking named SQL migration `f027_obv3_rich_metadata_and_endorsements`):**

1. **`Organization` (additive nullable column):**
   - `attachedEndorsementsJson Json? @map("attached_endorsements_json")` — stores up to **`5`** verified attached `EndorsementCredential` records (`AttachedEndorsementRecord[]`) embedded into `issuer.endorsement` / `issuer.endorsementJwt` when signing credentials.
   - Add back-relation `issuedEndorsements IssuedEndorsement[]`.
2. **`CredentialTemplate` (additive nullable columns + index):**
   - `achievementType String? @map("achievement_type")`
   - `achievementMetadataJson Json? @map("achievement_metadata_json")` — stores typed `AchievementMetadataDto` (`criteriaUrl`, `externalAchievementId`, `creditsAvailable`, `humanCode`, `fieldOfStudy`, `specialization`, `tag`, `version`, `inLanguage`, `alignment`, `resultDescription`).
   - `attachedEndorsementsJson Json? @map("attached_endorsements_json")` — stores up to **`5`** verified attached `EndorsementCredential` records embedded into `achievement.endorsement` / `achievement.endorsementJwt`.
   - Add index `@@index([organizationId, workspaceId, achievementType])`.
3. **`IssuedCredential` (additive nullable columns + indexes):**
   - `achievementType String? @map("achievement_type")`
   - `achievementMetadataJson Json? @map("achievement_metadata_json")` — resolved snapshot of `AchievementMetadataDto` used at issuance/`PATCH` time.
   - `subjectMetadataJson Json? @map("subject_metadata_json")` — per-recipient `AchievementSubjectMetadataDto` (`recipientDid`, `creditsEarned`, `activityStartDate`, `activityEndDate`, `licenseNumber`, `role`, `term`, `narrative`, `result`). **Contains recipient PII — scrubbed to `Prisma.JsonNull` during GDPR Art. 17 erasure and included in GDPR Art. 15 export.**
   - Add indexes `@@index([organizationId, workspaceId, achievementType])` and **`@@index([templateId, deletedAt])`** (so soft-deleted template link-rot lookup on `GET /api/public/achievements/:templateId` uses an index scan instead of a table seq-scan).
4. **New `IssuedEndorsement` Model (Law #4 & Law #5):**
   ```prisma
   enum EndorsedTargetType {
     PROFILE
     ACHIEVEMENT
     CREDENTIAL

     @@map("endorsed_target_type")
   }

   model IssuedEndorsement {
     id                 String             @id @default(uuid())
     organizationId     String             @map("organization_id")
     workspaceId        String             @map("workspace_id")
     signingKeyId       String?            @map("signing_key_id")
     status             CredentialStatus   @default(ACTIVE)
     name               String
     description        String?
     endorsedTargetId   String             @map("endorsed_target_id")
     endorsedTargetType EndorsedTargetType @map("endorsed_target_type")
     endorsementComment String?            @map("endorsement_comment")
     signedPayloadJson  Json               @map("signed_payload_json")
     proofSummaryJson   Json               @map("proof_summary_json")
     statusListId       String             @map("status_list_id")
     statusListIndex    Int                @map("status_list_index")
     issuedAt           DateTime           @default(now()) @map("issued_at")
     expiresAt          DateTime?          @map("expires_at")
     revokedAt          DateTime?          @map("revoked_at")
     revocationReason   String?            @map("revocation_reason")
     externalId         String?            @map("external_id")
     isTest             Boolean            @default(false) @map("is_test")
     deletedAt          DateTime?          @map("deleted_at")
     createdAt          DateTime           @default(now()) @map("created_at")
     updatedAt          DateTime           @updatedAt @map("updated_at")

     organization Organization     @relation(fields: [organizationId], references: [id], onDelete: Cascade)
     workspace    Workspace        @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
     signingKey   OrganizationKey? @relation(fields: [signingKeyId], references: [id], onDelete: SetNull)
     statusList   StatusList       @relation(fields: [statusListId], references: [id], onDelete: Restrict)

     @@unique([statusListId, statusListIndex])
     @@index([organizationId, workspaceId, deletedAt, createdAt])
     @@index([organizationId, status, deletedAt])
     @@index([workspaceId, isTest, deletedAt])
     @@index([workspaceId, externalId])
     @@map("issued_endorsements")
   }
   ```
   - Add `issuedEndorsements IssuedEndorsement[]` back-relations on `Workspace`, `OrganizationKey`, and `StatusList`.
   - `IssuedEndorsement` reuses `StatusListService.allocateIndex(tx, organizationId)` and **`StatusListService.setBit(tx, statusListId, statusListIndex, true)`** inside Prisma transactions — monotonic shard allocation guarantees zero slot collisions between `IssuedCredential` and `IssuedEndorsement`.
   - `IssuedEndorsement.externalId` is opaque, workspace-scoped filterable correlation metadata (non-unique, matching `IssuedCredential.externalId`).
   - **Law #5 (Decoupled Revocation vs Soft Delete):** Revoking an `IssuedEndorsement` sets `status: REVOKED`, `revokedAt`, `revocationReason`, and flips the Bitstring bit via `StatusListService.setBit`, while **never** setting `deletedAt` — so `GET /api/public/endorsements/:id` continues returning `200 OK` with its signed JSON-LD for cryptographic revocation verification.
5. **Explicit Repository `select` Projections & Mechanical Enforcement (`CONSTITUTION.md` Law #4):**
   - Keep `ORGANIZATION_PUBLIC_SELECT`, `ORGANIZATION_BRANDING_SELECT`, and `ORGANIZATION_PORTAL_SELECT` in [`organization.repository.ts`](../../libraries/server/src/database/repositories/organization.repository.ts) **untouched** (preventing attachment JSON bloat on every authenticated `OrgContextGuard` request!). Add a dedicated `ORGANIZATION_ENDORSEMENTS_SELECT = { id: true, slug: true, attachedEndorsementsJson: true }` with `findAttachedEndorsementsById(orgId)` and `updateAttachedEndorsements(orgId, records)` used solely by credential signing and `/api/orgs/current/endorsements`.
   - Update `CREDENTIAL_TEMPLATE_SELECT` ([`credential-template.repository.ts`](../../libraries/server/src/database/repositories/credential-template.repository.ts)) to include `achievementType`, `achievementMetadataJson`, `attachedEndorsementsJson`, and add `findPublicById(id)` (selecting `deletedAt` and filtering `organization: { deletedAt: null }`).
   - Update `ISSUED_CREDENTIAL_PUBLIC_SELECT`, `ISSUED_CREDENTIAL_ISSUER_SELECT`, and `ISSUED_CREDENTIAL_INTERNAL_SIGN_SELECT` ([`issued-credential.repository.ts`](../../libraries/server/src/database/repositories/issued-credential.repository.ts)) to include `achievementType`, `achievementMetadataJson`, `subjectMetadataJson`, and add `hasAnyActiveForTemplate(templateId)` using the new `(templateId, deletedAt)` index.
   - Add [`libraries/server/src/database/repositories/issued-endorsement.repository.ts`](../../libraries/server/src/database/repositories/issued-endorsement.repository.ts) with explicit `ISSUED_ENDORSEMENT_SELECT`, `findPublicById(id)`, `findPublicByStatusListEntry(statusListId, statusListIndex)`, `findByIdInWorkspace`, `listInWorkspace`, `create`, and `markRevoked`.
   - Add `"issuedEndorsement"` to `SENSITIVE_PRISMA_MODELS` in [`scripts/repo-check.mjs`](../../scripts/repo-check.mjs) so Law #4 explicit `select:` projections are mechanically enforced.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Shared AGPL Contracts (`@credify/helpers`)

Add [`libraries/helpers/src/contracts/obv3-rich.contracts.ts`](../../libraries/helpers/src/contracts/obv3-rich.contracts.ts) (re-exported from `libraries/helpers/src/index.ts`) and update [`credentials.contracts.ts`](../../libraries/helpers/src/contracts/credentials.contracts.ts), [`templates.contracts.ts`](../../libraries/helpers/src/contracts/templates.contracts.ts), and [`governance.contracts.ts`](../../libraries/helpers/src/contracts/governance.contracts.ts):

1. **OB 3.0 `v1.4.5` Vocabulary Constants (Verbatim Live Schema Enum Values):**
   - `OBV3_ACHIEVEMENT_TYPES` (all 31 standard values: `"Achievement"`, `"ApprenticeshipCertificate"`, `"Assessment"`, `"Assignment"`, `"AssociateDegree"`, `"Award"`, `"Badge"`, `"BachelorDegree"`, `"Certificate"`, `"CertificateOfCompletion"`, `"Certification"`, `"CommunityService"`, `"Competency"`, `"Course"`, `"CoCurricular"`, `"Degree"`, `"Diploma"`, `"DoctoralDegree"`, `"Fieldwork"`, `"GeneralEducationDevelopment"`, `"JourneymanCertificate"`, `"LearningProgram"`, `"License"`, `"Membership"`, `"ProfessionalDoctorate"`, `"QualityAssuranceCredential"`, `"MasterCertificate"`, `"MasterDegree"`, `"MicroCredential"`, `"ResearchDoctorate"`, `"SecondarySchoolDiploma"`) + `OBV3_EXT_VOCAB_REGEX = /^ext:[a-zA-Z0-9.\-_]+$/`.
   - `OBV3_ALIGNMENT_TARGET_TYPES`: `["ceasn:Competency", "ceterms:Credential", "CFItem", "CFRubric", "CFRubricCriterion", "CFRubricCriterionLevel", "CTDL"]` (+ `OBV3_EXT_VOCAB_REGEX`).
   - `OBV3_RESULT_TYPES`: `["GradePointAverage", "LetterGrade", "Percent", "PerformanceLevel", "PredictedScore", "RawScore", "Result", "RubricCriterion", "RubricCriterionLevel", "RubricScore", "ScaledScore", "Status"]` (+ `OBV3_EXT_VOCAB_REGEX`).
   - `OBV3_RESULT_STATUS_TYPES`: `["Completed", "Enrolled", "Failed", "InProgress", "OnHold", "Provisional", "Withdrew"]`.
   - `OBV3_IN_LANGUAGE_REGEX = /^[a-z]{2,4}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$/` (matches live `ob_v3p0_achievementcredential_schema.json` BCP-47 pattern verbatim).
2. **Typed Metadata Contracts:**
   ```ts
   export interface Obv3AlignmentItem {
     targetName: string;
     targetUrl: string;
     targetCode?: string;
     targetDescription?: string;
     targetFramework?: string;
     targetType?: string;
   }

   export interface Obv3ResultDescriptionItem {
     id?: string; // URI; defaults to urn:uuid:<uuid> when omitted
     name: string;
     resultType: string;
     valueMin?: string;
     valueMax?: string;
     requiredValue?: string;
     requiredLevel?: string; // xsd:anyURI
     allowedValue?: string[];
     alignment?: Obv3AlignmentItem[];
   }

   export interface Obv3ResultItem {
     value?: string;
     achievedLevel?: string; // xsd:anyURI
     status?: (typeof OBV3_RESULT_STATUS_TYPES)[number];
     resultDescription?: string; // xsd:anyURI referencing ResultDescription.id
     alignment?: Obv3AlignmentItem[];
   }

   export interface AchievementMetadataDto {
     criteriaUrl?: string;
     externalAchievementId?: string;
     creditsAvailable?: number;
     humanCode?: string;
     fieldOfStudy?: string;
     specialization?: string;
     tag?: string[];
     version?: string;
     inLanguage?: string;
     alignment?: Obv3AlignmentItem[];
     resultDescription?: Obv3ResultDescriptionItem[];
   }

   export interface AchievementSubjectMetadataDto {
     recipientDid?: string;
     creditsEarned?: number;
     activityStartDate?: string;
     activityEndDate?: string;
     licenseNumber?: string;
     role?: string;
     term?: string;
     narrative?: string;
     result?: Obv3ResultItem[];
   }
   ```
3. **Endorsement Contracts:**
   ```ts
   export type EndorsementTargetType = "credential" | "achievement" | "issuer" | "creator";

   export interface AttachedEndorsementRecord {
     id: string; // UUID attachment record ID
     credentialId: string; // EndorsementCredential.id URI
     format: "DATA_INTEGRITY" | "VC_JWT";
     endorserDid: string;
     endorserName: string | null;
     endorsementComment: string | null;
     payload: Record<string, unknown> | string; // signed JSON-LD or Compact JWS (<= 32 KB)
     attachedAt: string;
   }

   export interface AttachEndorsementResponseDto {
     attachment: AttachedEndorsementRecord;
     items: AttachedEndorsementRecord[];
   }

   export interface DetachEndorsementResponseDto {
     deleted: true;
     items: AttachedEndorsementRecord[];
   }

   export interface OrgEndorsementsListResponseDto {
     issuerDid: string;
     items: AttachedEndorsementRecord[];
   }

   export interface EndorsementVerificationSummary {
     targetType: EndorsementTargetType;
     targetId: string;
     endorsementId: string | null;
     endorserDid: string | null;
     endorserName: string | null;
     endorsementComment: string | null;
     proofFormat: "DATA_INTEGRITY" | "VC_JWT" | null;
     valid: boolean;
     status: VerificationStatusKey;
     issuedAt: string | null;
     expiresAt: string | null;
     checks: Array<{ name: string; passed: boolean; detail: string }>;
   }

   export interface IssuedEndorsementDto {
     id: string;
     organizationId: string;
     workspaceId: string;
     status: string;
     name: string;
     description: string | null;
     endorsedTargetId: string;
     endorsedTargetType: "PROFILE" | "ACHIEVEMENT" | "CREDENTIAL";
     endorsementComment: string | null;
     publicUrl: string;
     signedPayloadJson: Record<string, unknown>;
     issuedAt: string;
     expiresAt: string | null;
     revokedAt: string | null;
     revocationReason: string | null;
     externalId: string | null;
     isTest: boolean;
     createdAt: string;
     updatedAt: string;
   }

   export interface PublicEndorsementResponseDto {
     id: string;
     organizationId: string;
     status: string;
     name: string;
     description: string | null;
     endorsedTargetId: string;
     endorsedTargetType: "PROFILE" | "ACHIEVEMENT" | "CREDENTIAL";
     endorsementComment: string | null;
     signedPayloadJson: Record<string, unknown>;
     issuedAt: string;
     expiresAt: string | null;
     revokedAt: string | null;
     revocationReason: string | null;
   }

   export interface PaginatedEndorsementsDto {
     items: IssuedEndorsementDto[];
     total: number;
     page: number;
     limit: number;
     totalPages: number;
   }
   ```
4. **Extend Existing Contracts:**
   - `VerificationResultDto` ([`credentials.contracts.ts`](../../libraries/helpers/src/contracts/credentials.contracts.ts)): add optional `credentialType?: "AchievementCredential" | "EndorsementCredential" | null`, `endorsedTargetId?: string | null`, `endorsementComment?: string | null`, and `endorsements?: EndorsementVerificationSummary[]`.
   - `CredentialTemplateDto` ([`templates.contracts.ts`](../../libraries/helpers/src/contracts/templates.contracts.ts)): add `achievementType: string | null`, `achievementMetadata: AchievementMetadataDto | null`, `attachedEndorsements: AttachedEndorsementRecord[]`, `publicAchievementUrl: string` (`${baseOrigin}/api/public/achievements/${id}`), and `canonicalAchievementId: string` (`achievementMetadata?.externalAchievementId ?? publicAchievementUrl` — exact target URI enforced by `POST /api/templates/:id/endorsements`).
   - `IssuedCredentialDto` & **`PublicCredentialResponseDto`** ([`credentials.contracts.ts`](../../libraries/helpers/src/contracts/credentials.contracts.ts) lines 101–131 — automatically propagated inside `PublicPortalCredentialDto.credential` without altering top-level `PublicPortalCredentialDto` shape!): add `achievementType: string | null`, `achievementMetadata: AchievementMetadataDto | null`, `subjectMetadata: AchievementSubjectMetadataDto | null`.
   - `DsarExportPayloadDto` ([`governance.contracts.ts`](../../libraries/helpers/src/contracts/governance.contracts.ts) lines 97–117): include `achievementType: string | null`, `achievementMetadata: AchievementMetadataDto | null`, and `subjectMetadata: AchievementSubjectMetadataDto | null` per exported credential (GDPR Art. 15).
   - `AUDIT_ACTIONS` ([`governance.contracts.ts`](../../libraries/helpers/src/contracts/governance.contracts.ts)): add exact action strings:
     - `ENDORSEMENT_ISSUED: "endorsement.issued"`
     - `ENDORSEMENT_REVOKED: "endorsement.revoked"`
     - `ENDORSEMENT_ATTACHED: "endorsement.attached"`
     - `ENDORSEMENT_DETACHED: "endorsement.detached"`

### 4.2 Provider Interface, Rich OB 3.0 Signing, HTTPS `achievement.id`, Batch/GDPR Wiring & `EndorsementCredential` Signing

1. **Pluggable Provider Interface ([`credential-standard-provider.interface.ts`](../../libraries/server/src/providers/credentials/credential-standard-provider.interface.ts), Law #9):**
   - Extend `CredentialSubjectInput` with `achievementId?: string`, `achievementType?: string`, `achievementMetadata?: AchievementMetadataDto`, `subjectMetadata?: AchievementSubjectMetadataDto`, `achievementEndorsements?: AttachedEndorsementRecord[]`, `credentialEndorsements?: AttachedEndorsementRecord[]`.
   - Extend `CredentialSignRequest["issuer"]` with `endorsements?: AttachedEndorsementRecord[]`.
   - Define `EndorsementSignRequest` and `SignedEndorsementEnvelope`, and add optional `signEndorsement?(request: EndorsementSignRequest): Promise<SignedEndorsementEnvelope>` on `CredentialStandardProvider`. Domain services (`EndorsementsService`) resolve the provider via `CredentialStandardManager.getProvider("OBV3")` and invoke `provider.signEndorsement(...)` — zero OB 3.0 JSON-LD formatting in domain services (`CONSTITUTION.md` Law #9).
2. **`OpenBadgesV3Provider.sign` ([`open-badges-v3.provider.ts`](../../libraries/server/src/providers/credentials/open-badges-v3.provider.ts)):**
   - Emit `achievement.id = request.subject.achievementId ?? \`urn:uuid:${randomUUID()}\``.
   - Emit `achievement.criteria = { ...(criteriaUrl ? { id: criteriaUrl } : {}), narrative }`.
   - Emit all populated `Achievement` fields (`achievementType`, `creditsAvailable`, `humanCode`, `fieldOfStudy`, `specialization`, `tag`, `version`, `inLanguage`, `alignment` with `type: ["Alignment"]`, `resultDescription` with `type: ["ResultDescription"]` and auto-generated `urn:uuid:<uuid>` `id` if absent).
   - Emit all populated `AchievementSubject` fields (`id` from `subjectMetadata.recipientDid ?? request.subject.id`, `creditsEarned`, `activityStartDate` / `activityEndDate` normalized to ISO-8601 UTC, `licenseNumber`, `role`, `term`, `narrative`, `result` with `type: ["Result"]`).
   - Embed attached endorsements cleanly separated by format (`DATA_INTEGRITY` → `endorsement: [...]`, `VC_JWT` → `endorsementJwt: [...]`) on `issuer`, `credentialSubject.achievement`, and (if provided) top-level `document`.
3. **`OpenBadgesV3Provider.signEndorsement`:**
   - Emits spec-compliant OB 3.0 `EndorsementCredential`:
     - `@context`: `[W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL]`
     - `id`: `request.endorsementUri` (`https://<apiOrigin>/api/public/endorsements/<id>`)
     - `type`: `["VerifiableCredential", "EndorsementCredential"]`
     - `name`, optional `description`, `issuer` (org `Profile` with `F025`-resolved `url` and absolute `image.id`), `awardedDate`, `validFrom`, optional `validUntil`
     - `credentialSubject`: `{ id: request.endorsedTargetId, type: ["EndorsementSubject"], ...(endorsementComment ? { endorsementComment } : {}) }`
     - `credentialSchema`: `[{ id: "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_endorsementcredential_schema.json", type: "1EdTechJsonSchemaValidator2019" }]`
     - `refreshService`: `{ id: request.endorsementUri, type: "1EdTechCredentialRefresh" }`
     - `credentialStatus`: single-object `BitstringStatusListEntry` (`statusPurpose: "revocation"`)
     - Signed with `eddsa-rdfc-2022` (`safe: true`).
4. **HTTPS `achievement.id` Resolution, Template Inheritance, Batch Pipeline, Live `PATCH` & GDPR DSAR Alignment:**
   - **Precedence (`resolveCanonicalAchievementId`):**
     1. Explicit `achievementMetadata.externalAchievementId` (validated `https://` URL);
     2. If `templateId` is present → `${baseOrigin}/api/public/achievements/${encodeURIComponent(templateId)}`;
     3. Otherwise → `${baseOrigin}/api/public/credentials/${encodeURIComponent(credentialId)}/achievement`.
   - **Template Inheritance & Target-Match Filtering:**
     - Inject `@Optional() private readonly templateRepository?: CredentialTemplateRepository` into `CredentialsService` (and load `organizationRepository.findAttachedEndorsementsById(orgId)` outside `prisma.$transaction`).
     - Merge template defaults with per-issuance overrides cleanly (`achievementType = overrideType ?? template.achievementType`, shallow key merge `achievementMetadata = { ...templateMeta, ...overrideMeta }` omitting `null` keys on explicit `PATCH` clears).
     - Before embedding attached endorsements during sign or `PATCH`, **filter** `orgEndorsements` to entries whose embedded `credentialSubject.id === issuerDid` and `templateEndorsements` to entries whose `credentialSubject.id === resolvedAchievementId` — guaranteeing that changing a template's `externalAchievementId` or an org's custom domain `did:web` never embeds target-mismatched endorsements!
   - **Batch Pipeline (`B2bCredentialsService` & Temporal Law #7):** Add optional additive fields `achievementType?`, `achievementMetadata?`, `subjectMetadata?` to `StoredBatchItemV2` (`b2b-credentials.service.ts:68–73`), `issueBatchV1`, and `signSingleBatchItemV2`, plus `B2bCredentialsService.dryRunCredential` (preserving backward-compatible Temporal workflow arguments).
   - **Live `PATCH` (`CredentialsService.patchCredential`):** Preserve existing `achievement.id` from `existing.signedPayloadJson.credentialSubject.achievement.id` (falling back to `resolveCanonicalAchievementId`) unless caller explicitly updates `externalAchievementId`, support explicit `null` to clear optional metadata keys, and re-embed target-matching org/template endorsements.
   - **GDPR Art. 17 Erasure & Art. 15 Export ([`PrivacyDsarService`](../../libraries/server/src/domains/governance/privacy-dsar.service.ts)):**
     - **`eraseRecipientData` (`lines 397–490`):** Add `templateId: true`, `achievementType: true`, `achievementMetadataJson: true` to `issuedCredential.findMany` `select` (alongside `F026`'s `signedPayloadJson: true`). When re-signing, preserve `achievement.id`, `achievementType`, and `achievementMetadata` (non-PII achievement definition) while **omitting `subjectMetadata`** completely, and update the DB row with **`subjectMetadataJson: Prisma.JsonNull`** so zero recipient PII (`recipientDid`, `licenseNumber`, `narrative`, `role`, `term`, `result[]`) survives erasure!
     - **`exportRecipientData` (`lines 136–155, 204–229`):** Select and export `achievementType`, `achievementMetadata`, and `subjectMetadata` per credential in `DsarExportPayloadDto`.

### 4.3 Bundled Endorsement Schemas & Offline `§9.2` Verification (`Obv3SchemaValidator` & `VerifierService`)

1. **Additional Bundled Static Schemas (Both Verified Live `200 OK`, Tracked in `obv3-spec-manifest.json`):**
   - Vendor verbatim under `libraries/server/src/providers/credentials/obv3-schemas/`:
     - `ob_v3p0_endorsementcredential_schema.json` (`https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_endorsementcredential_schema.json`)
     - `ob_v3p0_anyendorsementcredential_schema.json` (`https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_anyendorsementcredential_schema.json`; note: `anyOf[0]` = VC `2.0`, `anyOf[1]` = VC `1.1`)
   - *(Note: `ob_v3p0_achievement_schema.json` returns HTTP `404` upstream and is NOT vendored.)*
   - Extend `Obv3SchemaValidator` (`obv3-schema-validator.util.ts`):
     - Strict verbatim issuance validator `validateStrictEndorsementSchema(payload)` compiling unmodified `ob_v3p0_endorsementcredential_schema.json` (used in `obv3-conformance.spec.ts` AND JSON-LD endorsement attachment pre-flight!).
     - Verifier-mode validators (cloning in memory and widening `credentialStatus` & `refreshService` to single-object-or-array — including inside `#/$defs/EndorsementCredential` of `ob_v3p0_achievementcredential_schema.json` and `ob_v3p0_anyachievementcredential_schema.json`!):
       - `.../ob_v3p0_endorsementcredential_schema.json` (and `...-endorsementcredential-jsonschema1.json`) → verifier VC `2.0` `EndorsementCredential` validator
       - `.../ob_v3p0_anyendorsementcredential_schema.json` (and `...-anyendorsementcredential-jsonschema1.json`) → verifier `AnyEndorsementCredential` validator
       - `.../ob_v3p0_endorsementcredentialv1p1-jsonschema1.json` (and `.../ob_v3p0_endorsementcredentialv1p1_schema.json`) → programmatic verifier VC `1.1` `EndorsementCredentialv1p1` validator derived in memory from `{ $schema: anyEndorsement.$schema, $defs: anyEndorsement.$defs, ...relaxedAnyOf1 }`.
   - Update `OpenBadgesV3Provider.supportsPayload` to also recognize `"EndorsementCredential"` (JSON-LD and unwrapped Compact JWS).
   - Update `OpenBadgesV3Provider.validateConformance(payload)`: detect `EndorsementCredential` vs `AchievementCredential`/`OpenBadgeCredential`; for `EndorsementCredential`, validate against bundled endorsement schema(s) and assert `credentialSubject.id` is a non-empty string URI (`OB-30 §9.2`).
2. **`VerifierService` (`§9.2` Standalone + Bounded Embedded Endorsement Verification):**
   - **Standalone `EndorsementCredential` (`POST /api/verify` / `POST /api/verify/file`):**
     - Runs the full `F026` pipeline (Step 1 endorsement schema + `credentialSubject.id` → Step 2 `DataIntegrityProof` or `VC-JWT` proof → Step 3 single refresh including local in-process short-circuit for `/api/public/endorsements/:id` via `IssuedEndorsementRepository.findPublicById` with exact platform origin or verified custom-domain `row.organizationId === customOrg.organizationId` isolation → Step 4 Bitstring status list including local revocation metadata lookup from `IssuedEndorsementRepository.findPublicByStatusListEntry` → Step 5 `NOT_YET_VALID`/`EXPIRED`).
     - Populates `credentialType: "EndorsementCredential"`, `endorsedTargetId: endorsementSubject.id`, `endorsementComment: endorsementSubject.endorsementComment ?? null`, `subjectName: endorsementSubject.id`, `achievementName: payload.name`.
     - If `options?.recipientIdentifier` is passed on a standalone `EndorsementCredential`, skip `§9.3` email hashing and compare `recipientIdentifier` against `credentialSubject.id` when type is `"id"`, else return `recipientVerified: null`.
   - **Embedded `endorsement` & `endorsementJwt` Verification on `AchievementCredential` (Step 7, Bounded Latency & Depth `= 1`):**
     - **Trigger:** Runs strictly **after** Steps 1–6 pass (`status === "VALID"`) on the active (post-refresh) `AchievementCredential`, avoiding unnecessary outbound fetches on already-failed/revoked/expired credentials.
     - Collects embedded entries in deterministic order from all 4 OB 3.0 attachment slots (handling single object/string OR array per schema):
       1. `credential.endorsement` / `credential.endorsementJwt` → `targetType: "credential"`, `targetId: credential.id`
       2. `credentialSubject.achievement.endorsement` / `endorsementJwt` → `targetType: "achievement"`, `targetId: achievement.id`
       3. `issuer.endorsement` / `issuer.endorsementJwt` → `targetType: "issuer"`, `targetId: issuer.id`
       4. `credentialSubject.achievement.creator.endorsement` / `endorsementJwt` → `targetType: "creator"`, `targetId: creator.id`
     - **Safety & Latency Bounds (Protecting `/c/[id]` & `POST /api/verify`):**
       - Hard cap of **`10`** total embedded endorsements per credential (if > 10 present, verify the first 10 and record an informational check noting truncation).
       - Strict recursion depth `= 1` (`includeEmbeddedEndorsements: false`) and **`skipRefresh: true`** inside embedded endorsement verification (eliminating double-RTT refresh latency inside embedded checks).
       - Bounded parallel execution (**concurrency `4`**), **`2_500ms`** per outbound fetch timeout, and **`6_000ms`** total wall-clock budget across all embedded endorsements (any remaining uncompleted entry after `6_000ms` records `valid: false`, `status: "UNTRUSTED_ISSUER"`, check `endorsement_timeout`, non-fatal to the parent credential).
     - **Per-Endorsement Checks:**
       1. If the enclosing entity omits `id` (`!targetId`), fail closed on that endorsement (`valid: false`, `status: "MALFORMED"`, `endorsement_target_match` `passed: false`).
       2. Run full standalone `EndorsementCredential` verification (`schema`, `proof`, `Bitstring` status list, `validity window`).
       3. Enforce **target-ID binding (`OB-30 §9.2`):** normalized `endorsement.credentialSubject.id` MUST strictly equal normalized `targetId`; mismatch marks that endorsement entry `valid: false`, `status: "MALFORMED"`.
       4. Push `EndorsementVerificationSummary` into `result.endorsements`.
     - **Non-Fatal Parent Policy:** Failed, revoked, expired, timed-out, or target-mismatched embedded endorsements mark their individual entry `valid: false` in `result.endorsements` and emit a passing summary check (`embedded_endorsements`, `"Verified X of Y embedded endorsements."`) without invalidating the parent `AchievementCredential`.

### 4.4 Backend Endpoints, `ValidationPipe` DTOs & Body Limits (`apps/backend` & `libraries/server`)

1. **Express Body Limits & Cookie-Free Public CORS ([`apps/backend/src/app.bootstrap.ts`](../../apps/backend/src/app.bootstrap.ts)):**
   - Raise route-scoped `/api/verify` JSON body limit from `"256kb"` (`F026`) to **`"512kb"`** (`app.use("/api/verify", express.json({ limit: "512kb", verify: captureRawBody }))`) so credentials carrying up to 10 embedded `<= 32 KB` endorsements never fail with `413 Payload Too Large`. (`/api/templates` and `/api/v1/templates` already use `"8mb"` at lines 289–290; `/api/orgs/current/endorsements` fits cleanly inside the `"100kb"` default for single `<= 32 KB` attachments.)
   - Register all 3 public JSON-LD regexes in `isCookieFreePublicCorsPath`:
     - `/^\/api\/public\/achievements\/[^/]+$/`
     - `/^\/api\/public\/credentials\/[^/]+\/achievement$/`
     - `/^\/api\/public\/endorsements\/[^/]+$/`
   - All `GET` endpoints are automatically allowed during maintenance mode via `SAFE_READ_METHODS` in [`maintenance-mode.guard.ts`](../../apps/backend/src/common/guards/maintenance-mode.guard.ts).

2. **New Public Unauthenticated JSON-LD Endpoints (Custom-Domain Isolated, `Vary: Host`):**

| Method | Path | Controller / Guards / Rate Limit | Behavior & Response (`200 OK`) |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/public/achievements/:templateId` | New `PublicAchievementsController` + `AuthRateLimitGuard` (`180 req/min/IP`) | Loads template via `CredentialTemplateRepository.findPublicById(templateId)` (verifying active non-deleted org). Serves active templates AND soft-deleted templates where `IssuedCredentialRepository.hasAnyActiveForTemplate(templateId)` is true (link-rot protection). Enforces custom-domain `organizationId` isolation (`404` on mismatch). Resolves `defaultBadgeImageKey` via `StorageService.getUrl(...)` + `F025` `resolveAbsoluteCredentialAssetUrl(url, baseOrigin)` (omitting `image` if null/invalid). Emits pure OB 3.0 JSON-LD `Achievement` with `@context: [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL]`, `id`, `type: ["Achievement"]`, `name`, `description`, `criteria` (with fallback `defaultCriteriaNarrative?.trim() || defaultAchievementDescription`), all rich `AchievementMetadata` fields, and target-matching template `endorsement`/`endorsementJwt`. `Content-Type: application/ld+json; charset=utf-8`, `Cache-Control: public, max-age=300`. |
| `GET` | `/api/public/credentials/:id/achievement` | [`PublicCredentialsController`](../../apps/backend/src/api/credentials/public-credentials.controller.ts) (**declared ahead of `@Get(":id")`**!) + `AuthRateLimitGuard` (`180 req/min/IP`) | Extracts `signedPayloadJson.credentialSubject.achievement` from non-deleted credential (enforcing custom-domain `organizationId` isolation; `REVOKED` returns `200 OK` per Law #5), wrapped with `@context: [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL]`. `Content-Type: application/ld+json; charset=utf-8`, `Cache-Control: public, max-age=300`. |
| `GET` | `/api/public/endorsements/:id` | New `PublicEndorsementsController` + `AuthRateLimitGuard` (`180 req/min/IP`) | Returns raw signed OB 3.0 `EndorsementCredential` JSON-LD (`Content-Type: application/vc+ld+json; charset=utf-8`, `Cache-Control: no-store`) by default, OR `{ endorsement: PublicEndorsementResponseDto }` when `?format=envelope` is passed (matching `F025 §4.3`). Enforces custom-domain `organizationId` isolation and Law #5 (`REVOKED` returns `200 OK`). |

3. **Concrete `ValidationPipe` DTOs & Shared Service-Layer Validator (`forbidNonWhitelisted: true`, no `enableImplicitConversion`):**
   - **Shared Rich Metadata Nested DTO Classes (`libraries/server/src/dtos/credentials/obv3-rich.dto.ts`):**
     - `Obv3AlignmentInputDto`: `@IsString() @MinLength(1) @MaxLength(200) targetName`, `@IsHttpsUrl() @MaxLength(2048) targetUrl`, optional `targetCode` (`<= 100`), `targetDescription` (`<= 1000`), `targetFramework` (`<= 200`), `targetType` (`OBV3_ALIGNMENT_TARGET_TYPES` or `OBV3_EXT_VOCAB_REGEX`).
     - `Obv3ResultDescriptionInputDto`: optional `@IsObv3Uri() @MaxLength(2048) id` (`https://`, `did:`, `urn:uuid:`), `@IsString() @MinLength(1) @MaxLength(200) name`, `resultType` (`OBV3_RESULT_TYPES` or `OBV3_EXT_VOCAB_REGEX`), optional `valueMin`/`valueMax`/`requiredValue` (`<= 100`), optional `@IsObv3Uri() @MaxLength(2048) requiredLevel`, optional `@IsArray() @ArrayMaxSize(50) allowedValue: string[]`, optional `@ValidateNested({ each: true }) @ArrayMaxSize(10) @Type(() => Obv3AlignmentInputDto) alignment`.
     - `Obv3ResultInputDto`: optional `value` (`<= 100`), optional `@IsObv3Uri() @MaxLength(2048) achievedLevel`, optional `@IsIn(OBV3_RESULT_STATUS_TYPES) status`, optional `@IsObv3Uri() @MaxLength(2048) resultDescription`, optional `@ValidateNested({ each: true }) @ArrayMaxSize(10) @Type(() => Obv3AlignmentInputDto) alignment`.
     - `AchievementMetadataInputDto`: optional `@IsHttpsUrl() @MaxLength(2048) criteriaUrl`, optional `@IsHttpsUrl() @MaxLength(2048) externalAchievementId`, optional `@IsNumber() @Min(0) @Max(10000) creditsAvailable`, optional `humanCode` (`<= 100`), `fieldOfStudy` (`<= 200`), `specialization` (`<= 200`), optional `@IsArray() @ArrayMaxSize(25) @IsString({ each: true }) @MaxLength(100, { each: true }) tag`, optional `version` (`<= 64`), optional `@Matches(OBV3_IN_LANGUAGE_REGEX) inLanguage`, optional `@ValidateNested({ each: true }) @ArrayMaxSize(25) @Type(() => Obv3AlignmentInputDto) alignment`, optional `@ValidateNested({ each: true }) @ArrayMaxSize(25) @Type(() => Obv3ResultDescriptionInputDto) resultDescription`.
     - `AchievementSubjectMetadataInputDto`: optional `@IsObv3Uri() @MaxLength(512) recipientDid` (`https://` or `did:`), optional `@IsNumber() @Min(0) @Max(10000) creditsEarned`, optional `@IsISO8601() activityStartDate`, optional `@IsISO8601() activityEndDate`, optional `licenseNumber` (`<= 128`), `role` (`<= 200`), `term` (`<= 100`), `narrative` (`<= 4000`), optional `@ValidateNested({ each: true }) @ArrayMaxSize(25) @Type(() => Obv3ResultInputDto) result`.
   - **Endorsement DTOs (`libraries/server/src/dtos/endorsements/endorsement.dto.ts`):**
     - `CreateEndorsementDto`: `@IsString() @MinLength(1) @MaxLength(200) name`, optional `@IsString() @MaxLength(2000) description`, `@IsString() @MaxLength(2048) @Validate(IsEndorsedTargetUriConstraint) endorsedTargetId` (accepts `https://` or `did:`, plus `http://` strictly for loopback `localhost`/`127.0.0.1`/`[::1]` when `ALLOW_HTTP_DID_WEB === "true"` to support local/E2E suites!), `@IsIn(["PROFILE", "ACHIEVEMENT", "CREDENTIAL"]) endorsedTargetType`, optional `@IsString() @MaxLength(2000) endorsementComment`, optional `@IsISO8601() expiresAt`, optional `@IsBoolean() isTest`, optional `@IsString() @MinLength(1) @MaxLength(255) externalId`.
     - `AttachEndorsementDto`: `@IsDefined() @Validate(IsEndorsementPayloadConstraint) endorsement!: Record<string, unknown> | string` (accepts plain non-array JSON object OR non-empty UTF-8 string whose serialized UTF-8 byte length is `<= 32_768`, mirroring `F026`'s `VerifyCredentialDto`).
     - `ListEndorsementsQueryDto`: `@IsOptional() @Type(() => Number) @IsInt() @Min(1) page`, `@IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit`, `@IsOptional() @IsIn(["ACTIVE", "REVOKED", "EXPIRED"]) status`, `@IsOptional() @IsIn(["true", "false"]) isTest?: "true" | "false"`, `@IsOptional() @IsString() @MaxLength(200) q` (matching `ListCredentialsQueryDto`).
     - Revocation uses existing [`RevokeCredentialDto`](../../libraries/server/src/dtos/credentials/revoke-credential.dto.ts) (`reason!: string`, required `1–500` chars).
   - **Shared Service-Layer Validation (Closing MCP `ValidationPipe` Bypass):** Provide a shared `validateObv3RichInputs` helper (using `class-transformer` `plainToInstance` + `class-validator` `validateSync` with `{ whitelist: true, forbidNonWhitelisted: true }`) invoked inside `TemplatesService`, `CredentialsService`, `B2bCredentialsService`, and `EndorsementsService` so MCP JSON-RPC tool calls receive the exact same strict validation as HTTP requests.

4. **Session & B2B `/api/v1` Endpoints (Status Codes, Quota, Idempotency & Attachment Pre-Flight):**
   - **Rich Metadata on Existing Endpoints:** Extend `CreateTemplateDto`, `UpdateTemplateDto`, `CreateCredentialDto`, `PatchCredentialDto`, `IssueV1CredentialDto`, and `BatchIssueCredentialsDto` with optional `achievementType` (`OBV3_ACHIEVEMENT_TYPES` or `ext:`), `@ValidateNested() @Type(() => AchievementMetadataInputDto) achievementMetadata`, and (on credential DTOs) `@ValidateNested() @Type(() => AchievementSubjectMetadataInputDto) subjectMetadata`.
   - **Endorsement Attachment Pre-Flight (Shared Service Logic):**
     - Enforce `<= 32_768` bytes, max **`5`** attachments per `CredentialTemplate` and max **`5`** per `Organization` (deduplicating by `EndorsementCredential.id`).
     - Verify via `VerifierService.verifyCredential(payload)`: strictly require `valid === true` AND `credentialType === "EndorsementCredential"`.
     - Enforce exact `endorsedTargetId === expectedTargetId`:
       - Template attach: `expectedTargetId = template.achievementMetadata?.externalAchievementId ?? ${baseOrigin}/api/public/achievements/${template.id}`.
       - Org profile attach: `expectedTargetId = await this.didService.resolveActiveIssuerDid(organizationId)`.
     - **Nested JSON-LD `safe: true` & Strict VC `2.0` Pre-Flight (for `DATA_INTEGRITY` JSON-LD attachments):** Require BOTH (a) `Obv3SchemaValidator.validateStrictEndorsementSchema(payload)` passes (rejecting VC `1.1` or non-strict JSON-LD attachments with `400 BadRequestException` advising VC `2.0` JSON-LD or `VC-JWT` format), AND (b) `jsonld.toRDF(syntheticParentWrapper, { safe: true, documentLoader: offlineDocumentLoader })` succeeds where `syntheticParentWrapper` wraps `endorsement: [payload]` inside Credify's exact outer `@context: [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL]` — preventing nested protected-term redefinition crashes during subsequent parent credential signing! (`VC-JWT` attachments are opaque strings in `endorsementJwt` and never affect parent JSON-LD expansion.)
   - **Attachment Routes & Exact Contracts:**
     - `POST /api/templates/:id/endorsements` (`workspace:templates:manage`, `201 Created`) → `AttachEndorsementResponseDto` (`ENDORSEMENT_ATTACHED` audit log)
     - `DELETE /api/templates/:id/endorsements/:attachmentId` (`workspace:templates:manage`, `200 OK`) → `DetachEndorsementResponseDto` (`ENDORSEMENT_DETACHED` audit log)
     - `GET /api/orgs/current/endorsements` (`org:read`, `200 OK`) → `OrgEndorsementsListResponseDto`
     - `POST /api/orgs/current/endorsements` (`org:update`, `201 Created`) → `AttachEndorsementResponseDto` (`ENDORSEMENT_ATTACHED` audit log)
     - `DELETE /api/orgs/current/endorsements/:attachmentId` (`org:update`, `200 OK`) → `DetachEndorsementResponseDto` (`ENDORSEMENT_DETACHED` audit log)
     - `POST /api/v1/templates/:id/endorsements` (`templates:manage`, `201 Created`) → `AttachEndorsementResponseDto`
     - `DELETE /api/v1/templates/:id/endorsements/:attachmentId` (`templates:manage`, `200 OK`) → `DetachEndorsementResponseDto`
   - **Workspace Endorsement Issuance & Revocation (`EndorsementsController` `@Controller("endorsements")` & `V1EndorsementsController` `@Controller("v1/endorsements")`):**
     - `EndorsementsService.issueEndorsement`: validates `expiresAt > issuedAt` (`400` otherwise), resolves `issuer.url` (`PortalUrlService.resolveIssuerProfileUrl`) and absolute `issuer.image` (`resolveAbsoluteCredentialAssetUrl`) **outside** `prisma.$transaction`, reserves Cloud quota via `billingService.reserveCredentialsQuota` for non-test endorsements (no-op when `BILLING_ENABLED !== "true"` per Law #3), allocates a Bitstring slot via `StatusListService.allocateIndex(tx, orgId)`, signs via `CredentialStandardManager.getProvider("OBV3").signEndorsement(...)`, persists `IssuedEndorsement`, and writes `ENDORSEMENT_ISSUED` audit log.
     - `EndorsementsService.revokeEndorsement`: requires `reason` (`RevokeCredentialDto`), flips the Bitstring bit via `StatusListService.setBit(tx, statusListId, statusListIndex, true)`, marks `REVOKED` (`deletedAt: null`), and writes `ENDORSEMENT_REVOKED` audit log.
     - Session routes (`JwtAuthGuard`, `OrgContextGuard`, `WorkspaceContextGuard`, `WorkspaceRolesGuard`):
       - `GET /api/endorsements` (`workspace:credentials:read`, `200 OK`) → `PaginatedEndorsementsDto`
       - `POST /api/endorsements` (`workspace:credentials:write` + `PlanGateGuard` + `@RequiresPlanLimit("credentials", () => 1, (req) => req.body?.isTest === true)`, `201 Created`) → `IssuedEndorsementDto`
       - `GET /api/endorsements/:id` (`workspace:credentials:read`, `200 OK`) → `IssuedEndorsementDto`
       - `POST /api/endorsements/:id/revoke` (`workspace:credentials:revoke`, `200 OK`) → `IssuedEndorsementDto`
     - B2B `/api/v1` routes (`CombinedAuthGuard`, `ScopesGuard`, `CredifyVersionInterceptor`, enforcing `B2bCredentialsService.resolveIsTestFlag` parity — `400` on `TEST` key + `isTest: false` or `LIVE` key + `isTest: true`):
       - `GET /api/v1/endorsements` (`credentials:read`, `200 OK`) → `PaginatedEndorsementsDto`
       - `POST /api/v1/endorsements` (`credentials:write` + `IdempotencyGuard`/`IdempotencyInterceptor` + `PlanGateGuard` + `@RequiresPlanLimit("credentials", () => 1, (req) => isTestIssuanceRequest(req))`, `201 Created`) → `IssuedEndorsementDto`
       - `GET /api/v1/endorsements/:id` (`credentials:read`, `200 OK`) → `IssuedEndorsementDto`
       - `POST /api/v1/endorsements/:id/revoke` (`credentials:revoke` + `IdempotencyGuard`/`IdempotencyInterceptor`, `200 OK`) → `IssuedEndorsementDto`
   - **OpenAPI, MCP & DI Wiring:**
     - Update [`apps/backend/src/openapi/v1-openapi.builder.ts`](../../apps/backend/src/openapi/v1-openapi.builder.ts) and regenerate [`specs/openapi/v1.openapi.json`](../../specs/openapi/v1.openapi.json) (`pnpm --filter @credify/backend run openapi:export`) and [`sdks/sdk/src/generated/v1-openapi.ts`](../../sdks/sdk/src/generated/v1-openapi.ts) (`pnpm --filter @credify/sdk run openapi:types`).
     - Update [`McpServerService`](../../libraries/server/src/domains/mcp/mcp-server.service.ts) (injecting `@Optional() private readonly endorsementsService?: EndorsementsService` to preserve existing unit test constructors): accept optional `achievementType`, `achievementMetadata`, `subjectMetadata` on `issue_credential` and `update_credential` (validated via shared service-layer validator); add 3 tools: `list_endorsements` (`credentials:read`), `issue_endorsement` (`credentials:write`), and `revoke_endorsement` (`credentials:revoke`, requiring `reason`).
     - Register `IssuedEndorsementRepository` and `EndorsementsService` in [`libraries/server/src/server.module.ts`](../../libraries/server/src/server.module.ts) and export all new services, DTOs, and helpers from [`libraries/server/src/index.ts`](../../libraries/server/src/index.ts). Register `EndorsementsController`, `V1EndorsementsController`, `PublicAchievementsController`, and `PublicEndorsementsController` in [`apps/backend/src/app.module.ts`](../../apps/backend/src/app.module.ts).

### 4.5 Frontend UI (`libraries/react-shared` & `apps/frontend`) & MIT SDKs (`sdks/*`)

1. **`libraries/react-shared` (`AGPL-3.0`, native UI only):**
   - Add typed SWR hooks and mutations (`useEndorsements`, `issueEndorsement`, `revokeEndorsement`, `attachTemplateEndorsement`, `detachTemplateEndorsement`, `useOrgEndorsements`, `attachOrgEndorsement`, `detachOrgEndorsement`) and pass rich metadata fields through template/credential mutations.
2. **`apps/frontend` (`AGPL-3.0`, owned native UI primitives only — zero third-party UI kits):**
   - **Template Studio ([`apps/frontend/src/app/(dashboard)/templates/`](../../apps/frontend/src/app/(dashboard)/templates/)):** Add a collapsible **"OB 3.0 Skills, Credits & Endorsements"** panel supporting `achievementType` select (31 OB 3.0 values), `creditsAvailable`, `criteriaUrl`, `externalAchievementId`, `humanCode`, `fieldOfStudy`, `specialization`, `tag` chips, dynamic `alignment[]` row editor, `resultDescription[]` row editor, and attached template endorsements (displaying and copying `template.canonicalAchievementId` for third-party endorsers, paste JSON-LD/VC-JWT to verify & attach, detach button).
   - **Settings / Endorsements Panel ([`apps/frontend/src/app/(dashboard)/settings/`](../../apps/frontend/src/app/(dashboard)/settings/)):** Add an **"OB 3.0 Endorsements"** section allowing admins to attach/detach verified endorsements to the organization's `did:web` issuer profile (showing `issuerDid` with copy button) and issue, list, copy public URL / signed JSON-LD, and revoke (with required reason) workspace `EndorsementCredential`s.
   - **Public Recipient Portal ([`apps/frontend/src/components/recipient-portal-client.tsx`](../../apps/frontend/src/components/recipient-portal-client.tsx)):** Render rich achievement details from `portal.credential` when present (`achievementType` badge, `creditsAvailable` / `creditsEarned`, `humanCode` / `fieldOfStudy` / `specialization` / `tag` pills, `activityStartDate`–`activityEndDate`, `result[]` scores/grades/statuses, clickable `alignment[]` competency links guarded strictly to `https://` with `rel="noopener noreferrer"`, and a **"Verified Endorsements"** section from `portal.verification.endorsements`).
   - **Public Verifier ([`apps/frontend/src/app/(public)/verify/page.tsx`](../../apps/frontend/src/app/(public)/verify/page.tsx)):** Support verifying standalone `EndorsementCredential`s (rendering `EndorsementCredential` badge, `result.endorsedTargetId`, and `result.endorsementComment`) AND render the `Verified Endorsements (X/Y)` list for verified `AchievementCredential`s (using unique React keys `${e.endorsementId ?? idx}-${idx}`).
3. **MIT Public SDKs (`sdks/sdk` & `sdks/react-verify`, `CONSTITUTION.md` Law #2 — zero AGPL imports, preserving `< 15 KB` gzipped bundle budgets):**
   - [`sdks/sdk/src/client.ts`](../../sdks/sdk/src/client.ts) & [`sdks/sdk/src/index.ts`](../../sdks/sdk/src/index.ts):
     - Add rich optional fields (`achievementType`, `achievementMetadata`, `subjectMetadata`) on `CreateTemplateInput`, `UpdateTemplateInput`, `IssueCredentialInput`, `PatchCredentialInput`, `CredentialTemplate`, `IssuedCredential`.
     - Add `credentialType?: "AchievementCredential" | "EndorsementCredential" | null`, `endorsedTargetId?: string | null`, `endorsementComment?: string | null`, and `endorsements?: EndorsementVerificationSummary[]` on `VerificationResult`.
     - Add `client.endorsements` (`list`, `create`, `get`, `revoke(id, { reason })`) and `client.templates.attachEndorsement` / `detachEndorsement` methods, and re-export `IssuedEndorsement`, `IssueEndorsementInput`, `ListEndorsementsParams`, `PaginatedEndorsements`, `AttachEndorsementInput`, `AttachedEndorsement`, and `EndorsementVerificationSummary` from `sdks/sdk/src/index.ts`.
     - Regenerate `sdks/sdk/src/generated/v1-openapi.ts` from `specs/openapi/v1.openapi.json`.
   - [`sdks/react-verify/src/index.tsx`](../../sdks/react-verify/src/index.tsx):
     - Add `credentialType`, `endorsedTargetId`, `endorsementComment`, and `endorsements?: EndorsementVerificationSummary[]` to `VerifiedCredentialData`, propagate all four fields on **both** the `credentialId` (portal) and `credentialJson` (`/api/verify`) fetch branches (`lines 244–330`), and render compact verified endorsement badges inside `<CredentialVerifier />` (preserving `< 15 KB` gzipped bundle budget).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **URL Protocol & XSS Hardening on Rich Fields:** All caller-supplied URLs (`criteriaUrl`, `externalAchievementId`, `alignment[].targetUrl`, `resultDescription[].id`, `resultDescription[].requiredLevel`, `result[].achievedLevel`, `result[].resultDescription`, `endorsedTargetId`, `recipientDid`) MUST pass strict scheme validation in both HTTP DTOs and shared service-layer validators (protecting MCP calls that bypass `ValidationPipe`). Public web links require `https://`; OB 3.0 URI fields permit `https://`, `did:`, or `urn:uuid:`; `endorsedTargetId` allows `http://` strictly for loopback (`localhost`, `127.0.0.1`, `[::1]`) when `ALLOW_HTTP_DID_WEB === "true"`. Reject `javascript:`, `data:`, `file:`, and `vbscript:` in backend validation and frontend `href` rendering.
- **Nested JSON-LD `safe: true` & Strict VC `2.0` Pre-Flight on Attachment:** Every `DATA_INTEGRITY` JSON-LD endorsement attached to a template or org MUST pass both `Obv3SchemaValidator.validateStrictEndorsementSchema(payload)` AND `jsonld.toRDF(syntheticParentWrapper, { safe: true, documentLoader: offlineDocumentLoader })` wrapped in Credify's exact outer VC `2.0` + `context-3.0.3.json` + `extensions.json` `@context` — preventing protected-term redefinition crashes or VC `1.1` schema poisoning on subsequent issuances.
- **GDPR Art. 17 Erasure & Art. 15 Export (`PrivacyDsarService`):** `eraseRecipientData` scrubs `subjectMetadataJson: Prisma.JsonNull` and omits `subjectMetadata` during re-signing while preserving non-PII `achievement.id`, `achievementType`, and `achievementMetadata`. `exportRecipientData` includes `achievementType`, `achievementMetadata`, and `subjectMetadata` in `DsarExportPayloadDto`.
- **Endorsement Amplification, Latency & Body-Limit Alignment:** Attachment caps are `5` per `Organization` + `5` per `CredentialTemplate` (`<= 32 KB` each) so every Credify-issued credential stays `<= 10` embedded endorsements and `<= ~350 KB`, fitting inside the raised `"512kb"` `/api/verify` JSON body limit. `VerifierService` Step 7 enforces max `10` entries, recursion depth `= 1`, `skipRefresh: true`, concurrency `4`, `2_500ms` per-fetch timeout, and `6_000ms` total wall-clock budget.
- **Custom-Domain Tenant Isolation & Link-Rot Prevention:** `GET /api/public/achievements/:templateId`, `GET /api/public/credentials/:id/achievement`, and `GET /api/public/endorsements/:id` enforce custom-domain `organizationId` matching (`404` on mismatch). Soft-deleted templates with `>= 1` non-deleted credential still resolve on `GET /api/public/achievements/:templateId` via the indexed `(templateId, deletedAt)` lookup.
- **Cloud Quota Parity & Test-Mode Isolation (`Law #3`):** Live `POST /api/endorsements` and `POST /api/v1/endorsements` enforce `PlanGateGuard` + `@RequiresPlanLimit("credentials")` + `reserveCredentialsQuota` (no-op when `BILLING_ENABLED !== "true"`). `IssuedEndorsement` queries are workspace-scoped with `resolveIsTestFlag` parity (`TEST` vs `LIVE` API key isolation).
- **Dual-License & Bundle Budget Enforcement (`CONSTITUTION.md` Law #2):** `@credify/sdk` and `@credify/react-verify` remain 100% self-contained MIT packages with zero imports from `apps/*` or `libraries/*`, passing `pnpm run repo:check`, `eslint`, and `< 15 KB` gzipped bundle tests.

---

## 6. Acceptance Criteria

- `AC-1`: Prisma migration `f027_obv3_rich_metadata_and_endorsements` applies cleanly (`pnpm run db:generate` + `db:migrate`), adding `achievementType`, `achievementMetadataJson`, `subjectMetadataJson`, `attachedEndorsementsJson`, `IssuedCredential(templateId, deletedAt)` index, and `IssuedEndorsement` with explicit `select` projections (`ORGANIZATION_ENDORSEMENTS_SELECT` isolated from `ORGANIZATION_PUBLIC_SELECT`; `"issuedEndorsement"` added to `SENSITIVE_PRISMA_MODELS` in `scripts/repo-check.mjs`).
- `AC-2`: `OpenBadgesV3Provider.sign` emits all populated Rich OB 3.0 `Achievement` and `AchievementSubject` fields (including BCP-47 `inLanguage`, `alignment`, `creditsAvailable`/`creditsEarned`, `criteria.id`, `resultDescription`/`result`, `tag`, `activityStartDate`/`activityEndDate`, `credentialSubject.id`) across single, `/api/v1`, batch (`StoredBatchItemV2`), and `dryRunCredential`, passing `jsonld` `safe: true` and strict verbatim `Ajv2019` `ob_v3p0_achievementcredential_schema.json` validation with 0 errors.
- `AC-3`: Issued credentials emit dereferenceable HTTPS `achievement.id` URLs (`externalAchievementId` → `/api/public/achievements/:templateId` → `/api/public/credentials/:id/achievement`), preserved across live `PATCH` and GDPR erasure; `PrivacyDsarService.eraseRecipientData` scrubs `subjectMetadataJson: Prisma.JsonNull` while retaining non-PII achievement metadata, and `exportRecipientData` exports `achievementType`/`achievementMetadata`/`subjectMetadata`; `GET /api/public/achievements/:templateId` (resolving `defaultBadgeImageKey` to an absolute URL) and `GET /api/public/credentials/:id/achievement` return `200 OK` JSON-LD with cookie-free CORS, custom-domain isolation, and soft-deleted template link-rot protection.
- `AC-4`: `EndorsementsService` issues OB 3.0 `EndorsementCredential`s via `CredentialStandardManager.getProvider("OBV3").signEndorsement(...)` (resolving `issuer.url`/`issuer.image` outside `prisma.$transaction`, enforcing `expiresAt > issuedAt`, Cloud quota via `PlanGateGuard` per Law #3, and `StatusListService.allocateIndex`), serves raw signed JSON-LD (or `?format=envelope`) at `GET /api/public/endorsements/:id` (`200 OK` even when `REVOKED` per Law #5), and revokes cleanly (requiring `reason`) via `StatusListService.setBit` + `endorsement.revoked` audit log.
- `AC-5`: Attaching endorsements (`POST /api/templates/:id/endorsements`, `POST /api/orgs/current/endorsements`, `POST /api/v1/templates/:id/endorsements`, returning `201 Created` `AttachEndorsementResponseDto`) enforces `<= 32 KB`, max `5` per org & `5` per template, `valid === true`, `credentialType === "EndorsementCredential"`, exact `credentialSubject.id` match (`template.canonicalAchievementId` or `DidService.resolveActiveIssuerDid`), AND strict VC `2.0` schema + nested parent `jsonld` `safe: true` pre-flight for JSON-LD attachments; sign/`PATCH` filters attached endorsements by exact target match before embedding into `endorsement` / `endorsementJwt`.
- `AC-6`: `VerifierService` verifies standalone `EndorsementCredential`s (VC `2.0` + VC `1.1`, `DataIntegrityProof` + `VC-JWT`, local short-circuit refresh for `/api/public/endorsements/:id`, Bitstring revocation/suspension, populating `credentialType`, `endorsedTargetId`, `endorsementComment`) using bundled `ob_v3p0_endorsementcredential_schema.json` and `ob_v3p0_anyendorsementcredential_schema.json`.
- `AC-7`: `VerifierService` Step 7 verifies embedded `endorsement` and `endorsementJwt` on valid `AchievementCredential`s across `credential`, `achievement`, `issuer`, and `creator` (max `10` entries, depth `1`, `skipRefresh: true`, concurrency `4`, `2_500ms` per-fetch / `6_000ms` total budget, enforcing `endorsement.credentialSubject.id === targetId`, `/api/verify` body limit `"512kb"`), reporting each entry in `result.endorsements[]` without invalidating a valid parent credential.
- `AC-8`: B2B `/api/v1/endorsements*` (with `IdempotencyGuard`/`IdempotencyInterceptor` on both issue and revoke and `resolveIsTestFlag` parity), `/api/v1/templates*`, `/api/v1/credentials*`, regenerated `specs/openapi/v1.openapi.json`, `sdks/sdk/src/generated/v1-openapi.ts`, MCP tools (`list_endorsements`, `issue_endorsement`, `revoke_endorsement`, rich `issue_credential`/`update_credential` via shared service-layer validator), and MIT `@credify/sdk` & `@credify/react-verify` (propagating endorsement fields on both `credentialId` and `credentialJson` branches) pass all tests and `< 15 KB` gzipped bundle budgets with zero AGPL imports.
- `AC-9`: Template Studio, Settings/Endorsements UI, Public Portal `/c/[id]`, and `/verify` render rich OB 3.0 alignments, credits, results, and verified endorsements (plus standalone endorsement target/comment) using owned native UI primitives only (rejecting non-`https://` link schemes).
- `AC-10`: `pnpm run verify`, `pnpm run test:e2e`, `pnpm run test:e2e:browser`, and `node scripts/check-obv3-upstream-drift.mjs` (monitoring all 10 contexts + 5 schemas) pass with zero errors, and a live credential with rich fields, HTTPS `achievement.id`, and embedded `EndorsementCredential` achieves `outcome === "VALID"` (0 fatals, 0 errors, 0 warnings) on `https://vc.1ed.tech/` (`OB30Inspector`).

---

## 7. Verification Plan

```bash
# 1. Prisma schema generation & migration check
pnpm run db:generate
pnpm run db:migrate

# 2. Regenerate OpenAPI spec & MIT SDK generated types
pnpm --filter @credify/backend build && pnpm --filter @credify/backend run openapi:export
pnpm --filter @credify/sdk run openapi:types

# 3. Unit tests across server (rich OBv3, HTTPS achievements, §9.2 endorsements, GDPR erasure/export), backend, react-shared, frontend & MIT SDKs
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/react-shared test
pnpm --filter @credify/frontend test
pnpm --filter @credify/sdk test
pnpm --filter @credify/react-verify test

# 4. Full monorepo constitutional, MIT boundary, lint, format, typecheck, test & build gate
pnpm run verify

# 5. Live PostgreSQL 18.7 + Redis 8 + Temporal E2E suites + Playwright Chromium browser E2E
pnpm run config:check
pnpm run test:e2e
pnpm run test:e2e:browser

# 6. Upstream OB 3.0 context & schema manifest alignment check (all 10 contexts + 5 schemas)
node scripts/check-obv3-upstream-drift.mjs

# 7. Live external 1EdTech vc.1ed.tech validation against deployed dev credential with rich fields & endorsement (post-deploy)
python3 .agents/skills/obv3-conformance/scripts/verify-obv3.py --bundle "https://dev-api.opencredify.com/api/public/credentials/<credential-id>"
```

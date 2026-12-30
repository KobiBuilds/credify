import type {
  AchievementMetadataDto,
  AchievementSubjectMetadataDto,
  EndorsementVerificationSummary,
} from "./obv3-rich.contracts.js";
import type { SelectiveDisclosureVerificationSummary } from "./obv3-host.contracts.js";

export const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;

export type CredentialStandardKey = "OBV3" | (string & {});

export type CredentialProofFormat =
  "DATA_INTEGRITY" | "VC_JWT" | "SD_JWT" | "MDOC_CBOR" | (string & {});

export type SigningKeyAlgorithm = "Ed25519" | "P-256";

export type CredentialCryptosuiteKey = "eddsa-rdfc-2022" | "ecdsa-sd-2023" | (string & {});

export type OrgKeyStatusKey = "ACTIVE" | "RETIRED" | "REVOKED";

export type OrgKeyOriginKey = "GENERATED" | "BYOK";

export type OrgKeySignerProvider = "LOCAL_ENCRYPTED" | "GCP_KMS_ASYMMETRIC" | "AWS_KMS_ASYMMETRIC";

export type OrgKeyUsage = "ASSERTION" | "MDOC_DS" | "AUTH";

export interface Ed25519PublicJwk {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
}

export interface P256PublicJwk {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
}

export interface PublicOrganizationKeyDto {
  id: string;
  organizationId: string;
  keyFragment: string;
  algorithm: string;
  origin: OrgKeyOriginKey;
  status: OrgKeyStatusKey;
  signerProvider?: OrgKeySignerProvider | string;
  keyUsage?: OrgKeyUsage | string;
  publicKeyMultibase: string;
  publicKeyJwk: Ed25519PublicJwk | P256PublicJwk;
  fingerprint: string;
  didUri: string;
  verificationMethodId: string;
  rotatedAt: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
  createdAt: string;
}

export interface OrganizationDidSummaryDto {
  organizationId: string;
  slug: string;
  rootDidUri: string;
  pathDidUri: string;
  activeDidUri: string;
  pathDidDocumentUrl: string;
  rootDidDocumentUrl: string | null;
  keys: PublicOrganizationKeyDto[];
}

export type Obv3CredentialStatusMode =
  "REVOCATION_ONLY" | "SUSPENSION_ONLY" | "REVOCATION_AND_SUSPENSION";

export type CredentialStatusMode = Obv3CredentialStatusMode | "NONE";

export const ALL_CREDENTIAL_STATUS_MODES: readonly Obv3CredentialStatusMode[] = [
  "REVOCATION_ONLY",
  "SUSPENSION_ONLY",
  "REVOCATION_AND_SUSPENSION",
];

export type CredentialStatusKey =
  "PENDING" | "PROCESSING" | "ACTIVE" | "SUSPENDED" | "REVOKED" | "EXPIRED" | "FAILED";

export type EffectiveCredentialStatusKey = CredentialStatusKey | "NOT_YET_VALID";

export type CredentialStatusFilter = EffectiveCredentialStatusKey;

export const ALL_CREDENTIAL_STATUS_FILTERS: readonly CredentialStatusFilter[] = [
  "PENDING",
  "PROCESSING",
  "ACTIVE",
  "NOT_YET_VALID",
  "SUSPENDED",
  "REVOKED",
  "EXPIRED",
  "FAILED",
];

export interface EffectiveCredentialStatusInput {
  status: CredentialStatusKey;
  validFrom?: Date | string | null;
  expiresAt?: Date | string | null;
}

function toTimestampMs(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Deterministic effective credential status precedence (F032 §4.1):
 * `REVOKED > SUSPENDED > NOT_YET_VALID > EXPIRED > status`.
 */
export function computeEffectiveCredentialStatus(
  cred: EffectiveCredentialStatusInput,
  now: Date = new Date(),
): EffectiveCredentialStatusKey {
  if (cred.status === "REVOKED") {
    return "REVOKED";
  }
  if (cred.status === "SUSPENDED") {
    return "SUSPENDED";
  }
  if (cred.status === "ACTIVE") {
    const nowMs = now.getTime();
    const validFromMs = toTimestampMs(cred.validFrom);
    if (validFromMs !== null && validFromMs > nowMs) {
      return "NOT_YET_VALID";
    }
    const expiresAtMs = toTimestampMs(cred.expiresAt);
    if (expiresAtMs !== null && expiresAtMs <= nowMs) {
      return "EXPIRED";
    }
  }
  return cred.status;
}

export interface CredentialEvidenceItem {
  id?: string;
  name?: string;
  narrative?: string;
}

export type ArtifactKind =
  | "CERTIFICATE"
  | "BADGE"
  | "TRANSCRIPT"
  | "LETTER"
  | "SYLLABUS"
  | "TRAINING_RECORD"
  | "ASSESSMENT"
  | "TRANSLATION"
  | "ATTACHMENT";

export const ALL_ARTIFACT_KINDS: readonly ArtifactKind[] = [
  "CERTIFICATE",
  "BADGE",
  "TRANSCRIPT",
  "LETTER",
  "SYLLABUS",
  "TRAINING_RECORD",
  "ASSESSMENT",
  "TRANSLATION",
  "ATTACHMENT",
] as const;

export type CredentialVisibility = "PUBLIC" | "UNLISTED_NOINDEX" | "OWNER_OTP_ONLY";

export const ALL_CREDENTIAL_VISIBILITIES: readonly CredentialVisibility[] = [
  "PUBLIC",
  "UNLISTED_NOINDEX",
  "OWNER_OTP_ONLY",
] as const;

export interface IssuedCredentialArtifactDto {
  id: string;
  kind: ArtifactKind;
  label: string;
  locale: string | null;
  sortOrder: number;
  visibility: CredentialVisibility;
  hasPdf: boolean;
  hasPng: boolean;
  hasSvg: boolean;
  createdAt: string;
}

export type ReRenderDesignSource = "live" | "snapshot";

export interface ReRenderCredentialResponseDto {
  credentialId: string;
  jobId: string;
  temporalWorkflowId: string;
  designSource: ReRenderDesignSource;
  status: "QUEUED";
}

export interface IssuedCredentialDto {
  id: string;
  publicCode: string;
  organizationId: string;
  workspaceId: string;
  issuerDid: string;
  standardType: CredentialStandardKey;
  proofFormat: CredentialProofFormat;
  cryptosuite?: CredentialCryptosuiteKey;
  mandatoryPointers?: string[] | null;
  status: CredentialStatusKey;
  statusMode: CredentialStatusMode;
  visibility?: CredentialVisibility;
  effectiveStatus: EffectiveCredentialStatusKey;
  revision: number;
  recipientName: string;
  recipientEmail: string;
  achievementName: string;
  achievementDescription: string;
  achievementCriteriaNarrative: string | null;
  achievementImageUrl: string | null;
  achievementType?: string | null;
  achievementMetadata?: AchievementMetadataDto | null;
  subjectMetadata?: AchievementSubjectMetadataDto | null;
  evidence: CredentialEvidenceItem[] | null;
  customFields: Record<string, string | number | boolean> | null;
  signedPayloadJson: Record<string, unknown> | null;
  signedPayloadCompact?: string | null;
  proofSummaryJson: Record<string, unknown>;
  publicCredentialUrl: string;
  portalUrl: string;
  issuedAt: string;
  validFrom: string;
  expiresAt: string | null;
  suspendedAt: string | null;
  suspensionReason: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
  certificatePdfKey: string | null;
  certificatePngKey: string | null;
  certificateSvgKey: string | null;
  badgePngKey: string | null;
  badgeSvgKey: string | null;
  ogImageKey: string | null;
  artifacts?: IssuedCredentialArtifactDto[];
  achievementId?: string | null;
  certificateDesignId?: string | null;
  badgeDesignId?: string | null;
  batchId?: string | null;
  externalId?: string | null;
  isTest?: boolean;
  sendRecipientEmail?: boolean;
  temporalWorkflowId?: string | null;
  firstViewedAt?: string | null;
  claimedAt?: string | null;
  erasedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedCredentialsDto {
  items: IssuedCredentialDto[];
  total: number;
  page: number;
  limit: number;
}

export interface PublicCredentialResponseDto {
  id: string;
  publicCode: string;
  organizationId: string;
  workspaceId: string;
  issuerDid: string;
  standardType: CredentialStandardKey;
  proofFormat: CredentialProofFormat;
  cryptosuite?: CredentialCryptosuiteKey;
  status: CredentialStatusKey;
  statusMode: CredentialStatusMode;
  visibility?: CredentialVisibility;
  effectiveStatus: EffectiveCredentialStatusKey;
  revision: number;
  recipientName: string;
  achievementName: string;
  achievementDescription: string;
  achievementCriteriaNarrative: string | null;
  achievementImageUrl: string | null;
  achievementType?: string | null;
  achievementMetadata?: AchievementMetadataDto | null;
  subjectMetadata?: AchievementSubjectMetadataDto | null;
  evidence: CredentialEvidenceItem[] | null;
  signedPayloadJson: Record<string, unknown> | null;
  signedPayloadCompact?: string | null;
  proofSummaryJson: Record<string, unknown>;
  publicCredentialUrl: string;
  portalUrl: string;
  issuedAt: string;
  validFrom: string;
  expiresAt: string | null;
  suspendedAt: string | null;
  suspensionReason: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
  certificatePdfKey: string | null;
  certificatePngKey: string | null;
  certificateSvgKey: string | null;
  badgePngKey: string | null;
  badgeSvgKey: string | null;
  ogImageKey: string | null;
  artifacts?: IssuedCredentialArtifactDto[];
  achievementId?: string | null;
  certificateDesignId?: string | null;
  badgeDesignId?: string | null;
  isTest?: boolean;
  erasedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type VerificationStatusKey =
  | "VALID"
  | "REVOKED"
  | "SUSPENDED"
  | "EXPIRED"
  | "NOT_YET_VALID"
  | "RECIPIENT_MISMATCH"
  | "INVALID_SIGNATURE"
  | "UNTRUSTED_ISSUER"
  | "MALFORMED";

export interface VerificationResultDto {
  valid: boolean;
  status: VerificationStatusKey;
  standardType: string | null;
  credentialType?: "AchievementCredential" | "EndorsementCredential" | null;
  endorsedTargetId?: string | null;
  endorsementComment?: string | null;
  endorsements?: EndorsementVerificationSummary[];
  issuerDid: string | null;
  subjectName: string | null;
  achievementName: string | null;
  issuedAt: string | null;
  awardedAt?: string | null;
  expiresAt: string | null;
  suspendedAt?: string | null;
  suspensionReason?: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
  statusMessage?: string | null;
  refreshed?: boolean;
  originalValidFrom?: string | null;
  recipientVerified?: boolean | null;
  proofFormat?: CredentialProofFormat | null;
  cryptosuite?: string | null;
  selectiveDisclosure?: SelectiveDisclosureVerificationSummary | null;
  checks: Array<{ name: string; passed: boolean; detail: string }>;
}

export interface ResendCredentialEmailResponseDto {
  credentialId: string;
  jobId: string;
  status: "QUEUED";
}

export type EmailDeliveryKindKey =
  | "INITIAL_CLAIM"
  | "RESEND"
  | "REMINDER_OPEN"
  | "REMINDER_SHARE"
  | "REMINDER_EXPIRY"
  | "REMINDER_EXPIRED"
  | "TEST";

export type EmailDeliveryStatusKey =
  | "QUEUED"
  | "SENT"
  | "DELIVERED"
  | "OPENED"
  | "CLICKED"
  | "SOFT_BOUNCED"
  | "HARD_BOUNCED"
  | "COMPLAINED"
  | "FAILED"
  | "SUPPRESSED";

export interface EmailDeliverySummaryDto {
  id: string;
  kind: EmailDeliveryKindKey;
  provider: string;
  status: EmailDeliveryStatusKey;
  bounceType: string | null;
  bounceReason: string | null;
  errorSummary: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  openedAt: string | null;
  clickedAt: string | null;
  bouncedAt: string | null;
  complainedAt: string | null;
  createdAt: string;
}

import type {
  AchievementMetadataDto,
  AchievementSubjectMetadataDto,
  EndorsementVerificationSummary,
} from "./obv3-rich.contracts.js";
import type { SelectiveDisclosureVerificationSummary } from "./obv3-host.contracts.js";

export const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;

export type CredentialStandardKey = "OBV3";

export type SigningKeyAlgorithm = "Ed25519" | "P-256";

export type CredentialCryptosuiteKey = "eddsa-rdfc-2022" | "ecdsa-sd-2023";

export type OrgKeyStatusKey = "ACTIVE" | "RETIRED" | "REVOKED";

export type OrgKeyOriginKey = "GENERATED" | "BYOK";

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

export type CredentialStatusMode =
  "REVOCATION_ONLY" | "SUSPENSION_ONLY" | "REVOCATION_AND_SUSPENSION";

export const ALL_CREDENTIAL_STATUS_MODES: readonly CredentialStatusMode[] = [
  "REVOCATION_ONLY",
  "SUSPENSION_ONLY",
  "REVOCATION_AND_SUSPENSION",
];

export type CredentialStatusKey =
  "PENDING" | "PROCESSING" | "ACTIVE" | "SUSPENDED" | "REVOKED" | "EXPIRED" | "FAILED";

export type EffectiveCredentialStatusKey = CredentialStatusKey | "NOT_YET_VALID";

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
  standardType: CredentialStandardKey;
  cryptosuite?: CredentialCryptosuiteKey;
  mandatoryPointers?: string[] | null;
  status: CredentialStatusKey;
  statusMode: CredentialStatusMode;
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
  signedPayloadJson: Record<string, unknown>;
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
  standardType: CredentialStandardKey;
  cryptosuite?: CredentialCryptosuiteKey;
  status: CredentialStatusKey;
  statusMode: CredentialStatusMode;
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
  signedPayloadJson: Record<string, unknown>;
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
  proofFormat?: "DATA_INTEGRITY" | "VC_JWT" | null;
  cryptosuite?: string | null;
  selectiveDisclosure?: SelectiveDisclosureVerificationSummary | null;
  checks: Array<{ name: string; passed: boolean; detail: string }>;
}

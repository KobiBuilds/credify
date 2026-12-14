import type {
  AchievementMetadataDto,
  AchievementSubjectMetadataDto,
  AttachedEndorsementRecord,
  CredentialStandardKey,
} from "@credify/helpers";

export interface SigningKeyMaterial {
  keyId: string;
  verificationMethodId: string;
  issuerDid: string;
  publicKeyMultibase: string;
  privateKeyPkcs8Pem: string;
}

export interface CredentialSubjectInput {
  id?: string;
  recipientName: string;
  recipientEmail: string;
  identitySalt?: string;
  achievementId?: string;
  achievementName: string;
  achievementDescription: string;
  achievementCriteriaNarrative?: string;
  achievementImageUrl?: string;
  achievementType?: string;
  achievementMetadata?: AchievementMetadataDto;
  subjectMetadata?: AchievementSubjectMetadataDto;
  achievementEndorsements?: AttachedEndorsementRecord[];
  credentialEndorsements?: AttachedEndorsementRecord[];
  awardedAt?: Date;
  issuedAt: Date;
  expiresAt?: Date;
  statusListEntry?: {
    id: string;
    statusListCredential: string;
    statusListIndex: string;
    statusPurpose: "revocation";
  };
  customFields?: Record<string, string | number | boolean>;
  evidence?: Array<{ id?: string; name?: string; narrative?: string }>;
}

export interface CredentialSignRequest {
  credentialId: string;
  credentialUri: string;
  refreshServiceUrl?: string;
  issuer: {
    did: string;
    name: string;
    url?: string;
    imageUrl?: string;
    email?: string;
    endorsements?: AttachedEndorsementRecord[];
  };
  subject: CredentialSubjectInput;
  signingKey: SigningKeyMaterial;
}

export interface EndorsementSignRequest {
  endorsementId: string;
  endorsementUri: string;
  refreshServiceUrl?: string;
  name: string;
  description?: string;
  endorsedTargetId: string;
  endorsementComment?: string;
  awardedAt?: Date;
  issuedAt: Date;
  expiresAt?: Date;
  statusListEntry?: {
    id: string;
    statusListCredential: string;
    statusListIndex: string;
    statusPurpose: "revocation";
  };
  issuer: {
    did: string;
    name: string;
    url?: string;
    imageUrl?: string;
    email?: string;
  };
  signingKey: SigningKeyMaterial;
}

export interface SignedCredentialEnvelope {
  standardType: CredentialStandardKey;
  signedPayloadJson: Record<string, unknown>;
  proofSummaryJson: {
    type: "DataIntegrityProof";
    cryptosuite: string;
    verificationMethod: string;
    created: string;
    proofPurpose: "assertionMethod";
    issuerDid: string;
  };
  identitySalt: string;
  recipientIdentityHash: string;
}

export interface SignedEndorsementEnvelope {
  standardType: CredentialStandardKey;
  signedPayloadJson: Record<string, unknown>;
  proofSummaryJson: {
    type: "DataIntegrityProof";
    cryptosuite: string;
    verificationMethod: string;
    created: string;
    proofPurpose: "assertionMethod";
    issuerDid: string;
  };
}

export interface CredentialVerificationCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface ResolvedVerificationMethod {
  id: string;
  controller: string;
  publicKeyMultibase?: string;
  publicKeyJwk?: Record<string, unknown>;
  revoked?: boolean;
}

export interface VerificationKeyReference {
  verificationMethodId?: string;
  issuerId: string | null;
  inlineJwk?: Record<string, unknown>;
  expectedAlg?: "RS256" | "ES256" | "EdDSA";
  timeoutMs?: number;
}

export interface NormalizedCredentialPayload {
  normalizedPayload: Record<string, unknown>;
  proofFormat: "DATA_INTEGRITY" | "VC_JWT";
  checks: CredentialVerificationCheck[];
  malformedReason?: string;
}

export interface CredentialVerificationInput {
  payload: Record<string, unknown> | string;
  resolveVerificationMethod: (
    verificationMethodId: string,
  ) => Promise<ResolvedVerificationMethod | null>;
  resolvePublicKey?: (
    keyRef: VerificationKeyReference,
  ) => Promise<ResolvedVerificationMethod | null>;
}

export interface CredentialVerificationOutput {
  standardType: CredentialStandardKey;
  signatureValid: boolean;
  untrustedIssuer?: boolean;
  cryptosuite: string | null;
  issuerDid: string | null;
  verificationMethodId: string | null;
  expired: boolean;
  notYetValid: boolean;
  proofFormat: "DATA_INTEGRITY" | "VC_JWT" | null;
  normalizedPayload?: Record<string, unknown>;
  checks: CredentialVerificationCheck[];
}

export interface CredentialStandardProvider {
  readonly id: CredentialStandardKey;
  readonly displayName: string;
  supportsPayload(payload: Record<string, unknown> | string): boolean;
  normalizePayload?(payload: Record<string, unknown> | string): NormalizedCredentialPayload;
  validateConformance?(payload: Record<string, unknown>): {
    valid: boolean;
    checks: CredentialVerificationCheck[];
  };
  sign(request: CredentialSignRequest): Promise<SignedCredentialEnvelope>;
  signEndorsement?(request: EndorsementSignRequest): Promise<SignedEndorsementEnvelope>;
  verifyProof(input: CredentialVerificationInput): Promise<CredentialVerificationOutput>;
}

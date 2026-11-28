import type { CredentialStandardKey } from "@credify/helpers";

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
  achievementName: string;
  achievementDescription: string;
  achievementCriteriaNarrative?: string;
  achievementImageUrl?: string;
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
  issuer: {
    did: string;
    name: string;
    url?: string;
    imageUrl?: string;
    email?: string;
  };
  subject: CredentialSubjectInput;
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

export interface CredentialVerificationInput {
  payload: Record<string, unknown>;
  resolveVerificationMethod: (
    verificationMethodId: string,
  ) => Promise<ResolvedVerificationMethod | null>;
}

export interface CredentialVerificationOutput {
  standardType: CredentialStandardKey;
  signatureValid: boolean;
  cryptosuite: string | null;
  issuerDid: string | null;
  verificationMethodId: string | null;
  expired: boolean;
  checks: CredentialVerificationCheck[];
}

export interface CredentialStandardProvider {
  readonly id: CredentialStandardKey;
  readonly displayName: string;
  supportsPayload(payload: Record<string, unknown>): boolean;
  sign(request: CredentialSignRequest): Promise<SignedCredentialEnvelope>;
  verifyProof(input: CredentialVerificationInput): Promise<CredentialVerificationOutput>;
}

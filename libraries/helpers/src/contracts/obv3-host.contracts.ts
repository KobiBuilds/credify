import type { CredentialCryptosuiteKey } from "./credentials.contracts.js";

export const OBV3_OAUTH_SCOPES = {
  CREDENTIAL_READONLY: "https://purl.imsglobal.org/spec/ob/v3p0/scope/credential.readonly",
  CREDENTIAL_UPSERT: "https://purl.imsglobal.org/spec/ob/v3p0/scope/credential.upsert",
  PROFILE_READONLY: "https://purl.imsglobal.org/spec/ob/v3p0/scope/profile.readonly",
  PROFILE_UPDATE: "https://purl.imsglobal.org/spec/ob/v3p0/scope/profile.update",
  OFFLINE_ACCESS: "offline_access",
} as const;

export type Obv3OAuthScope = (typeof OBV3_OAUTH_SCOPES)[keyof typeof OBV3_OAUTH_SCOPES];

export const ALL_OBV3_OAUTH_SCOPES: readonly Obv3OAuthScope[] = [
  OBV3_OAUTH_SCOPES.CREDENTIAL_READONLY,
  OBV3_OAUTH_SCOPES.CREDENTIAL_UPSERT,
  OBV3_OAUTH_SCOPES.PROFILE_READONLY,
  OBV3_OAUTH_SCOPES.PROFILE_UPDATE,
  OBV3_OAUTH_SCOPES.OFFLINE_ACCESS,
] as const;

export interface SelectiveDisclosureVerificationSummary {
  isBaseProof: boolean;
  isDerivedProof: boolean;
  mandatoryPointersCount?: number;
  revealedStatementCount?: number;
}

export interface DeriveSelectiveDisclosureRequestDto {
  selectivePointers: string[];
}

export interface DeriveSelectiveDisclosureResponseDto {
  derivedCredential: Record<string, unknown>;
  cryptosuite: "ecdsa-sd-2023";
  revealedPointers: string[];
  mandatoryPointers: string[];
}

export interface GetOpenBadgeCredentialsResponseDto {
  credential: Record<string, unknown>[];
  compactJwsString: string[];
}

export interface Obv3ImsxStatusInfoDto {
  imsx_codeMajor: "failure" | "success" | "unsupported";
  imsx_severity: "error" | "status" | "warning";
  imsx_description: string;
  imsx_codeMinor?: {
    imsx_codeMinorField: Array<{
      imsx_codeMinorFieldName: string;
      imsx_codeMinorFieldValue: string;
    }>;
  };
}

export interface Obv3OAuthClientSummaryDto {
  clientId: string;
  clientName: string;
  clientUri: string;
  logoUri: string | null;
  tosUri: string | null;
  policyUri: string | null;
}

export interface Obv3AuthorizeContextDto {
  client: Obv3OAuthClientSummaryDto;
  redirectUri: string;
  requestedScopes: Obv3OAuthScope[];
  state: string | null;
  codeChallenge: string | null;
  codeChallengeMethod: string | null;
  learner: {
    id: string;
    email: string;
    displayName: string;
  };
}

export interface Obv3ConnectedAppGrantDto {
  familyId: string;
  clientId: string;
  clientName: string;
  clientUri: string;
  logoUri: string | null;
  scopes: Obv3OAuthScope[];
  createdAt: string;
  lastUsedAt: string | null;
  refreshExpiresAt: string;
}

export interface LearnerExternalCredentialDto {
  id: string;
  credentialUri: string;
  issuerId: string;
  issuerName: string | null;
  achievementName: string | null;
  proofFormat: "DATA_INTEGRITY" | "VC_JWT";
  cryptosuite: CredentialCryptosuiteKey | string | null;
  recipientVerified: boolean;
  validFrom: string | null;
  validUntil: string | null;
  isVisible: boolean;
  sourceClientId: string | null;
  canDeriveSelectiveDisclosure: boolean;
  disclosablePointers: string[];
  createdAt: string;
  updatedAt: string;
}

export const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;

export type CredentialStandardKey = "OBV3";

export type OrgKeyStatusKey = "ACTIVE" | "RETIRED" | "REVOKED";

export type OrgKeyOriginKey = "GENERATED" | "BYOK";

export interface Ed25519PublicJwk {
  kty: "OKP";
  crv: "Ed25519";
  x: string;
}

export interface PublicOrganizationKeyDto {
  id: string;
  organizationId: string;
  keyFragment: string;
  algorithm: string;
  origin: OrgKeyOriginKey;
  status: OrgKeyStatusKey;
  publicKeyMultibase: string;
  publicKeyJwk: Ed25519PublicJwk;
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

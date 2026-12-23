import type { CredentialStatusKey, WalletProviderId, WalletShareActionDto } from "@credify/helpers";

export interface WalletShareInput {
  organizationId: string;
  credentialId: string;
  recipientName: string;
  achievementName: string;
  issuerName: string;
  linkedinOrganizationId?: string | null;
  brandPrimaryColor?: string | null;
  issuerLogoUrl?: string | null;
  badgeImageUrl?: string | null;
  apiBaseUrl: string;
  status: CredentialStatusKey;
  isTest: boolean;
  issuedAt: Date;
  expiresAt: Date | null;
  portalUrl: string;
}

export interface WalletPassRenderInput {
  organizationId: string;
  credentialId: string;
  recipientName: string;
  achievementName: string;
  achievementDescription: string;
  issuerName: string;
  brandPrimaryColor?: string | null;
  issuerLogoUrl?: string | null;
  badgeImageUrl?: string | null;
  badgeImageBuffer?: Buffer | null;
  apiBaseUrl: string;
  canonicalPortalUrl: string;
  status: CredentialStatusKey;
  effectiveStatus: CredentialStatusKey;
  issuedAt: Date;
  expiresAt: Date | null;
  revokedAt?: Date | null;
  revocationReason?: string | null;
}

export interface WalletProvider {
  readonly id: WalletProviderId;
  isApplicable(input: WalletShareInput): boolean;
  buildShareAction(input: WalletShareInput): Promise<WalletShareActionDto>;
}

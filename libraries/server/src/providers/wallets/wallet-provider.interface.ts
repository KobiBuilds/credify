import type {
  CredentialStatusKey,
  EffectiveCredentialStatusKey,
  WalletProviderId,
  WalletShareActionDto,
} from "@credify/helpers";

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
  effectiveStatus?: EffectiveCredentialStatusKey;
  isTest: boolean;
  issuedAt: Date;
  validFrom?: Date | null;
  expiresAt: Date | null;
  suspendedAt?: Date | null;
  suspensionReason?: string | null;
  portalUrl: string;
  walletPassesEnabled?: boolean;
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
  effectiveStatus: EffectiveCredentialStatusKey;
  issuedAt: Date;
  validFrom?: Date | null;
  expiresAt: Date | null;
  revokedAt?: Date | null;
  revocationReason?: string | null;
  suspendedAt?: Date | null;
  suspensionReason?: string | null;
}

export interface WalletProvider {
  readonly id: WalletProviderId;
  isApplicable(input: WalletShareInput): boolean;
  buildShareAction(input: WalletShareInput): Promise<WalletShareActionDto>;
}

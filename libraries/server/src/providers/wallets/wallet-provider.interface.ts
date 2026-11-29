import type { CredentialStatusKey, WalletProviderId, WalletShareActionDto } from "@credify/helpers";

export interface WalletShareInput {
  organizationId: string;
  credentialId: string;
  recipientName: string;
  achievementName: string;
  issuerName: string;
  linkedinOrganizationId?: string | null;
  status: CredentialStatusKey;
  isTest: boolean;
  issuedAt: Date;
  expiresAt: Date | null;
  portalUrl: string;
}

export interface WalletProvider {
  readonly id: WalletProviderId;
  isApplicable(input: WalletShareInput): boolean;
  buildShareAction(input: WalletShareInput): Promise<WalletShareActionDto>;
}

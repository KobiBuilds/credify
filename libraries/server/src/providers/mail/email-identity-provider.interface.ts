import type { DnsInstructionRecord, EmailVerificationStatusValue } from "@credify/helpers";

export const EMAIL_IDENTITY_PROVIDER = Symbol("EMAIL_IDENTITY_PROVIDER");

export interface CreateDomainIdentityResult {
  region: string;
  dkimTokens: string[];
  dnsRecords: DnsInstructionRecord[];
}

export interface CheckDomainIdentityResult {
  status: EmailVerificationStatusValue;
  dkimTokens: string[];
  dnsRecords: DnsInstructionRecord[];
  errorMessage: string | null;
}

export interface EmailIdentityProvider {
  isAvailable(): boolean;
  createDomainIdentity(
    domain: string,
    ownershipToken: string,
    allowExistingForOwner: boolean,
  ): Promise<CreateDomainIdentityResult>;
  checkDomainIdentity(domain: string, ownershipToken: string): Promise<CheckDomainIdentityResult>;
  deleteDomainIdentity(domain: string): Promise<void>;
}

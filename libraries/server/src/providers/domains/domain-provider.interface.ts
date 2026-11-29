import type {
  CustomDomainStatusValue,
  DnsInstructionRecord,
  DomainProviderId,
} from "@credify/helpers";

export interface ProvisionDomainInput {
  hostname: string;
  verificationToken: string;
}

export interface ProvisionDomainResult {
  providerExternalId: string | null;
  cnameTarget: string;
  status: CustomDomainStatusValue;
  dnsRecords: DnsInstructionRecord[];
}

export interface VerifyDomainInput {
  hostname: string;
  verificationToken: string;
  cnameTarget: string;
  providerExternalId: string | null;
}

export interface VerifyDomainResult {
  status: CustomDomainStatusValue;
  dnsRecords: DnsInstructionRecord[];
  verifiedAt: Date | null;
  errorMessage: string | null;
}

export interface DomainProvider {
  readonly id: DomainProviderId;
  getCnameTarget(): string;
  provision(input: ProvisionDomainInput): Promise<ProvisionDomainResult>;
  verify(input: VerifyDomainInput): Promise<VerifyDomainResult>;
  deprovision(input: { hostname: string; providerExternalId: string | null }): Promise<void>;
}

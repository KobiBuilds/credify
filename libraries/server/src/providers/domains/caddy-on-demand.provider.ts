import { Inject, Injectable } from "@nestjs/common";
import { trimTrailingDots, type DnsInstructionRecord } from "@credify/helpers";
import { DNS_LOOKUP_PORT, type DnsLookupPort } from "./dns-lookup.port.js";
import type {
  DomainProvider,
  ProvisionDomainInput,
  ProvisionDomainResult,
  VerifyDomainInput,
  VerifyDomainResult,
} from "./domain-provider.interface.js";

function normalizeHostRecord(value: string): string {
  return trimTrailingDots(value.trim().toLowerCase());
}

function buildCaddyDnsRecords(
  hostname: string,
  cnameTarget: string,
  verificationToken: string,
): DnsInstructionRecord[] {
  return [
    {
      type: "CNAME",
      name: hostname,
      value: cnameTarget,
      purpose: "routing",
      required: true,
    },
    {
      type: "TXT",
      name: `_credify-verify.${hostname}`,
      value: verificationToken,
      purpose: "ownership",
      required: true,
    },
  ];
}

@Injectable()
export class CaddyOnDemandProvider implements DomainProvider {
  readonly id = "caddy" as const;

  constructor(
    @Inject(DNS_LOOKUP_PORT)
    private readonly dnsLookup: DnsLookupPort,
  ) {}

  getCnameTarget(): string {
    const explicit = process.env.CADDY_CNAME_TARGET?.trim();
    if (explicit) {
      return normalizeHostRecord(explicit);
    }

    const fallbackUrl =
      process.env.MAIN_URL?.trim() || process.env.FRONTEND_URL?.trim() || "http://localhost:3000";
    try {
      return normalizeHostRecord(new URL(fallbackUrl).hostname);
    } catch {
      return "localhost";
    }
  }

  async provision(input: ProvisionDomainInput): Promise<ProvisionDomainResult> {
    const cnameTarget = this.getCnameTarget();
    return {
      providerExternalId: null,
      cnameTarget,
      status: "PENDING_DNS",
      dnsRecords: buildCaddyDnsRecords(input.hostname, cnameTarget, input.verificationToken),
    };
  }

  async verify(input: VerifyDomainInput): Promise<VerifyDomainResult> {
    const cnameTarget = normalizeHostRecord(input.cnameTarget || this.getCnameTarget());
    const dnsRecords = buildCaddyDnsRecords(input.hostname, cnameTarget, input.verificationToken);
    const errors: string[] = [];

    let txtMatched = false;
    try {
      const txtRows = await this.dnsLookup.resolveTxt(`_credify-verify.${input.hostname}`);
      const flattened = txtRows.map((chunks) => chunks.join("").trim());
      txtMatched = flattened.some((entry) => entry === input.verificationToken);
      if (!txtMatched) {
        errors.push(
          `TXT record at _credify-verify.${input.hostname} does not contain the expected verification token.`,
        );
      }
    } catch {
      errors.push(`TXT record at _credify-verify.${input.hostname} was not found.`);
    }

    let cnameMatched = false;
    try {
      const cnameRows = await this.dnsLookup.resolveCname(input.hostname);
      cnameMatched = cnameRows.some((target) => normalizeHostRecord(target) === cnameTarget);
      if (!cnameMatched) {
        errors.push(`CNAME record for ${input.hostname} must point to ${cnameTarget}.`);
      }
    } catch {
      errors.push(`CNAME record for ${input.hostname} pointing to ${cnameTarget} was not found.`);
    }

    if (txtMatched && cnameMatched) {
      return {
        status: "ACTIVE",
        dnsRecords,
        verifiedAt: new Date(),
        errorMessage: null,
      };
    }

    return {
      status: "PENDING_DNS",
      dnsRecords,
      verifiedAt: null,
      errorMessage: errors.join(" "),
    };
  }

  async deprovision(_input: {
    hostname: string;
    providerExternalId: string | null;
  }): Promise<void> {
    // Caddy On-Demand TLS stops renewing automatically once /api/domains/caddy/ask returns 403.
  }
}

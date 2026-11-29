import {
  CreateEmailIdentityCommand,
  DeleteEmailIdentityCommand,
  GetEmailIdentityCommand,
  SESv2Client,
} from "@aws-sdk/client-sesv2";
import { ConflictException, Inject, Injectable } from "@nestjs/common";
import type { DnsInstructionRecord } from "@credify/helpers";
import { DNS_LOOKUP_PORT, type DnsLookupPort } from "../domains/dns-lookup.port.js";
import type {
  CheckDomainIdentityResult,
  CreateDomainIdentityResult,
  EmailIdentityProvider,
} from "./email-identity-provider.interface.js";

export interface SesIdentityClientLike {
  send(
    command: CreateEmailIdentityCommand | GetEmailIdentityCommand | DeleteEmailIdentityCommand,
  ): Promise<{
    VerifiedForSendingStatus?: boolean;
    DkimAttributes?: {
      Status?: string;
      Tokens?: string[];
    };
  }>;
}

function buildSesDnsRecords(
  domain: string,
  ownershipToken: string,
  dkimTokens: string[],
): DnsInstructionRecord[] {
  const records: DnsInstructionRecord[] = [
    {
      type: "TXT",
      name: `_credify-email-verify.${domain}`,
      value: ownershipToken,
      purpose: "ownership",
      required: true,
    },
  ];

  for (const token of dkimTokens) {
    records.push({
      type: "CNAME",
      name: `${token}._domainkey.${domain}`,
      value: `${token}.dkim.amazonses.com`,
      purpose: "dkim",
      required: true,
    });
  }

  records.push(
    {
      type: "TXT",
      name: domain,
      value: "v=spf1 include:amazonses.com ~all",
      purpose: "spf",
      required: false,
    },
    {
      type: "TXT",
      name: `_dmarc.${domain}`,
      value: `v=DMARC1; p=quarantine; rua=mailto:dmarc@${domain}`,
      purpose: "dmarc",
      required: false,
    },
  );

  return records;
}

function isErrorName(err: unknown, name: string): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === name
  );
}

@Injectable()
export class AwsSesV2IdentityProvider implements EmailIdentityProvider {
  private customClient: SesIdentityClientLike | null = null;
  private cachedRegion: string | null = null;
  private cachedClient: SESv2Client | null = null;

  constructor(
    @Inject(DNS_LOOKUP_PORT)
    private readonly dnsLookup: DnsLookupPort,
  ) {}

  setClientForTesting(client: SesIdentityClientLike | null): void {
    this.customClient = client;
  }

  isAvailable(): boolean {
    if (this.customClient) {
      return true;
    }
    return Boolean(process.env.AWS_SES_REGION?.trim() || process.env.AWS_REGION?.trim());
  }

  private resolveRegion(): string {
    const region = process.env.AWS_SES_REGION?.trim() || process.env.AWS_REGION?.trim();
    if (region) {
      return region;
    }
    if (this.customClient) {
      return "us-east-1";
    }
    throw new Error("AWS_SES_REGION or AWS_REGION is required for AWS SESv2 Easy DKIM.");
  }

  private resolveClient(region: string): SesIdentityClientLike {
    if (this.customClient) {
      return this.customClient;
    }
    if (!this.cachedClient || this.cachedRegion !== region) {
      this.cachedClient = new SESv2Client({ region });
      this.cachedRegion = region;
    }
    return this.cachedClient;
  }

  async createDomainIdentity(
    domain: string,
    ownershipToken: string,
    allowExistingForOwner: boolean,
  ): Promise<CreateDomainIdentityResult> {
    const region = this.resolveRegion();
    const client = this.resolveClient(region);

    let dkimTokens: string[];
    try {
      const created = await client.send(
        new CreateEmailIdentityCommand({
          EmailIdentity: domain,
          DkimSigningAttributes: {
            NextSigningKeyLength: "RSA_2048_BIT",
          },
        }),
      );
      dkimTokens = created.DkimAttributes?.Tokens ?? [];
    } catch (err) {
      if (isErrorName(err, "AlreadyExistsException")) {
        if (!allowExistingForOwner) {
          throw new ConflictException({
            code: "SES_DOMAIN_ALREADY_CLAIMED",
            message: `AWS SES identity "${domain}" already exists and cannot be claimed by another organization.`,
          });
        }
        const existing = await client.send(new GetEmailIdentityCommand({ EmailIdentity: domain }));
        dkimTokens = existing.DkimAttributes?.Tokens ?? [];
      } else {
        throw err;
      }
    }

    return {
      region,
      dkimTokens,
      dnsRecords: buildSesDnsRecords(domain, ownershipToken, dkimTokens),
    };
  }

  async checkDomainIdentity(
    domain: string,
    ownershipToken: string,
  ): Promise<CheckDomainIdentityResult> {
    const region = this.resolveRegion();
    const client = this.resolveClient(region);
    const errors: string[] = [];

    let ownershipMatched = false;
    try {
      const txtRows = await this.dnsLookup.resolveTxt(`_credify-email-verify.${domain}`);
      const flattened = txtRows.map((chunks) => chunks.join("").trim());
      ownershipMatched = flattened.some((entry) => entry === ownershipToken);
      if (!ownershipMatched) {
        errors.push(
          `Ownership TXT record at _credify-email-verify.${domain} does not contain the expected token.`,
        );
      }
    } catch {
      errors.push(`Ownership TXT record at _credify-email-verify.${domain} was not found.`);
    }

    const identity = await client.send(new GetEmailIdentityCommand({ EmailIdentity: domain }));
    const dkimTokens = identity.DkimAttributes?.Tokens ?? [];
    const dkimStatus = identity.DkimAttributes?.Status ?? "PENDING";
    const verifiedForSending = identity.VerifiedForSendingStatus === true;

    const dnsRecords = buildSesDnsRecords(domain, ownershipToken, dkimTokens);

    if (dkimStatus === "FAILED") {
      errors.push("AWS SESv2 Easy DKIM verification failed. Check the 3 DKIM CNAME records.");
      return {
        status: "FAILED",
        dkimTokens,
        dnsRecords,
        errorMessage: errors.join(" "),
      };
    }

    if (!verifiedForSending || dkimStatus !== "SUCCESS") {
      errors.push(
        `AWS SESv2 DKIM status is "${dkimStatus}" (verifiedForSending=${String(verifiedForSending)}).`,
      );
    }

    if (ownershipMatched && verifiedForSending && dkimStatus === "SUCCESS") {
      return {
        status: "VERIFIED",
        dkimTokens,
        dnsRecords,
        errorMessage: null,
      };
    }

    return {
      status: "PENDING",
      dkimTokens,
      dnsRecords,
      errorMessage: errors.join(" "),
    };
  }

  async deleteDomainIdentity(domain: string): Promise<void> {
    if (!this.isAvailable()) {
      return;
    }
    const region = this.resolveRegion();
    const client = this.resolveClient(region);
    try {
      await client.send(new DeleteEmailIdentityCommand({ EmailIdentity: domain }));
    } catch (err) {
      if (isErrorName(err, "NotFoundException")) {
        return;
      }
      throw err;
    }
  }
}

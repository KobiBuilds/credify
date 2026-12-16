import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  trimTrailingDots,
  type CustomDomainStatusValue,
  type DnsInstructionRecord,
} from "@credify/helpers";
import type {
  DomainProvider,
  ProvisionDomainInput,
  ProvisionDomainResult,
  VerifyDomainInput,
  VerifyDomainResult,
} from "./domain-provider.interface.js";

export const CLOUDFLARE_API_CLIENT_PORT = Symbol("CLOUDFLARE_API_CLIENT_PORT");

export interface CloudflareCustomHostnameRecord {
  id: string;
  hostname: string;
  status: string;
  ownership_verification?: {
    type?: string;
    name?: string;
    value?: string;
  };
  ssl?: {
    status?: string;
    validation_records?: Array<{
      txt_name?: string;
      txt_value?: string;
    }>;
    validation_errors?: Array<{ message?: string }>;
  };
  verification_errors?: string[];
}

export interface CloudflareApiClientPort {
  createCustomHostname(input: {
    zoneId: string;
    apiToken: string;
    hostname: string;
  }): Promise<CloudflareCustomHostnameRecord>;
  getCustomHostname(input: {
    zoneId: string;
    apiToken: string;
    customHostnameId: string;
  }): Promise<CloudflareCustomHostnameRecord>;
  deleteCustomHostname(input: {
    zoneId: string;
    apiToken: string;
    customHostnameId: string;
  }): Promise<void>;
}

const CLOUDFLARE_API_BASE = "https://api.cloudflare.com/client/v4";
const CLOUDFLARE_TIMEOUT_MS = 10_000;

@Injectable()
export class FetchCloudflareApiClient implements CloudflareApiClientPort {
  async createCustomHostname(input: {
    zoneId: string;
    apiToken: string;
    hostname: string;
  }): Promise<CloudflareCustomHostnameRecord> {
    const res = await fetch(
      `${CLOUDFLARE_API_BASE}/zones/${encodeURIComponent(input.zoneId)}/custom_hostnames`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          hostname: input.hostname,
          ssl: { method: "txt", type: "dv" },
        }),
        signal: AbortSignal.timeout(CLOUDFLARE_TIMEOUT_MS),
      },
    );

    const parsed = (await res.json()) as {
      success?: boolean;
      result?: CloudflareCustomHostnameRecord;
      errors?: Array<{ message?: string }>;
    };

    if (!res.ok || !parsed.success || !parsed.result) {
      const detail =
        parsed.errors
          ?.map((e) => e.message)
          .filter(Boolean)
          .join("; ") || `HTTP ${res.status}`;
      throw new Error(`Cloudflare custom hostname creation failed: ${detail}`);
    }

    return parsed.result;
  }

  async getCustomHostname(input: {
    zoneId: string;
    apiToken: string;
    customHostnameId: string;
  }): Promise<CloudflareCustomHostnameRecord> {
    const res = await fetch(
      `${CLOUDFLARE_API_BASE}/zones/${encodeURIComponent(input.zoneId)}/custom_hostnames/${encodeURIComponent(input.customHostnameId)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${input.apiToken}`,
        },
        signal: AbortSignal.timeout(CLOUDFLARE_TIMEOUT_MS),
      },
    );

    const parsed = (await res.json()) as {
      success?: boolean;
      result?: CloudflareCustomHostnameRecord;
      errors?: Array<{ message?: string }>;
    };

    if (!res.ok || !parsed.success || !parsed.result) {
      const detail =
        parsed.errors
          ?.map((e) => e.message)
          .filter(Boolean)
          .join("; ") || `HTTP ${res.status}`;
      throw new Error(`Cloudflare custom hostname lookup failed: ${detail}`);
    }

    return parsed.result;
  }

  async deleteCustomHostname(input: {
    zoneId: string;
    apiToken: string;
    customHostnameId: string;
  }): Promise<void> {
    const res = await fetch(
      `${CLOUDFLARE_API_BASE}/zones/${encodeURIComponent(input.zoneId)}/custom_hostnames/${encodeURIComponent(input.customHostnameId)}`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${input.apiToken}`,
        },
        signal: AbortSignal.timeout(CLOUDFLARE_TIMEOUT_MS),
      },
    );

    if (res.status === 404) {
      return;
    }

    if (!res.ok) {
      throw new Error(`Cloudflare custom hostname deletion failed: HTTP ${res.status}`);
    }
  }
}

function buildCloudflareDnsRecords(
  hostname: string,
  cnameTarget: string,
  record: CloudflareCustomHostnameRecord,
): DnsInstructionRecord[] {
  const records: DnsInstructionRecord[] = [
    {
      type: "CNAME",
      name: hostname,
      value: cnameTarget,
      purpose: "routing",
      required: true,
    },
  ];

  if (record.ownership_verification?.name && record.ownership_verification?.value) {
    records.push({
      type: "TXT",
      name: record.ownership_verification.name,
      value: record.ownership_verification.value,
      purpose: "ownership",
      required: true,
    });
  }

  for (const val of record.ssl?.validation_records ?? []) {
    if (val.txt_name && val.txt_value) {
      records.push({
        type: "TXT",
        name: val.txt_name,
        value: val.txt_value,
        purpose: "ownership",
        required: true,
      });
    }
  }

  return records;
}

function mapCloudflareStatus(record: CloudflareCustomHostnameRecord): {
  status: CustomDomainStatusValue;
  errorMessage: string | null;
} {
  const hostStatus = record.status?.toLowerCase() ?? "pending";
  const sslStatus = record.ssl?.status?.toLowerCase() ?? "pending_validation";

  if (hostStatus === "active" && sslStatus === "active") {
    return { status: "ACTIVE", errorMessage: null };
  }

  if (
    hostStatus === "blocked" ||
    hostStatus === "moved" ||
    hostStatus === "deleted" ||
    sslStatus === "validation_timed_out" ||
    sslStatus === "deleted"
  ) {
    const errors = [
      ...(record.verification_errors ?? []),
      ...(record.ssl?.validation_errors
        ?.map((e) => e.message)
        .filter((m): m is string => Boolean(m)) ?? []),
    ];
    return {
      status: "FAILED",
      errorMessage:
        errors.join("; ") ||
        `Cloudflare reported host status "${hostStatus}" and SSL status "${sslStatus}".`,
    };
  }

  if (hostStatus === "active") {
    return {
      status: "PENDING_TLS",
      errorMessage: `Hostname verified; waiting for Cloudflare TLS issuance (status: ${sslStatus}).`,
    };
  }

  const errors = record.verification_errors?.filter(Boolean) ?? [];
  return {
    status: "PENDING_DNS",
    errorMessage:
      errors.join("; ") ||
      `Waiting for Cloudflare DNS verification (host: ${hostStatus}, ssl: ${sslStatus}).`,
  };
}

@Injectable()
export class CloudflareSaasProvider implements DomainProvider {
  readonly id = "cloudflare" as const;

  constructor(
    @Optional()
    @Inject(CLOUDFLARE_API_CLIENT_PORT)
    private readonly apiClient: CloudflareApiClientPort = new FetchCloudflareApiClient(),
  ) {}

  getCnameTarget(): string {
    const normalized = trimTrailingDots(
      (process.env.CLOUDFLARE_SAAS_FALLBACK_ORIGIN ?? "").trim().toLowerCase(),
    );
    if (!normalized) {
      throw new Error(
        "CLOUDFLARE_SAAS_FALLBACK_ORIGIN is required for DOMAIN_PROVIDER=cloudflare.",
      );
    }
    return normalized;
  }

  private getCredentials(): { zoneId: string; apiToken: string } {
    const zoneId = process.env.CLOUDFLARE_ZONE_ID?.trim();
    const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim();
    if (!zoneId || !apiToken) {
      throw new Error(
        "CLOUDFLARE_ZONE_ID and CLOUDFLARE_API_TOKEN are required for DOMAIN_PROVIDER=cloudflare.",
      );
    }
    return { zoneId, apiToken };
  }

  async provision(input: ProvisionDomainInput): Promise<ProvisionDomainResult> {
    const { zoneId, apiToken } = this.getCredentials();
    const cnameTarget = this.getCnameTarget();
    const record = await this.apiClient.createCustomHostname({
      zoneId,
      apiToken,
      hostname: input.hostname,
    });

    return {
      providerExternalId: record.id,
      cnameTarget,
      status: "PENDING_DNS",
      dnsRecords: buildCloudflareDnsRecords(input.hostname, cnameTarget, record),
    };
  }

  async verify(input: VerifyDomainInput): Promise<VerifyDomainResult> {
    if (!input.providerExternalId) {
      return {
        status: "FAILED",
        dnsRecords: [],
        verifiedAt: null,
        errorMessage: "Missing Cloudflare custom hostname external ID.",
      };
    }

    const { zoneId, apiToken } = this.getCredentials();
    const cnameTarget = trimTrailingDots(
      (input.cnameTarget || this.getCnameTarget()).toLowerCase(),
    );
    const record = await this.apiClient.getCustomHostname({
      zoneId,
      apiToken,
      customHostnameId: input.providerExternalId,
    });

    const mapped = mapCloudflareStatus(record);
    return {
      status: mapped.status,
      dnsRecords: buildCloudflareDnsRecords(input.hostname, cnameTarget, record),
      verifiedAt: mapped.status === "ACTIVE" ? new Date() : null,
      errorMessage: mapped.errorMessage,
    };
  }

  async deprovision(input: { hostname: string; providerExternalId: string | null }): Promise<void> {
    if (!input.providerExternalId) {
      return;
    }
    const { zoneId, apiToken } = this.getCredentials();
    await this.apiClient.deleteCustomHostname({
      zoneId,
      apiToken,
      customHostnameId: input.providerExternalId,
    });
  }
}

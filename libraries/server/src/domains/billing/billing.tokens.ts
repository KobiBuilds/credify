import type { CloudEntitlementsMap } from "@credify/helpers";

export const BILLING_EMAIL_PORT = "CREDIFY_BILLING_EMAIL_PORT";
export const BILLING_STORAGE_QUOTA_PORT = "CREDIFY_BILLING_STORAGE_QUOTA_PORT";

export interface EmailDailyQuotaOutcome {
  allowed: boolean;
  currentUsage: number;
  effectiveLimit: number | null;
  retryAfterSeconds: number;
  resetAtUnix: number;
}

export interface BillingEmailPort {
  isBillingEnabled(): boolean;
  getDefaultPlanKey?(): string;
  getEffectiveEntitlements(organizationId: string): Promise<CloudEntitlementsMap>;
  consumeEmailDailyQuota?(
    organizationId: string,
    count?: number,
    mode?: "sync" | "async",
  ): Promise<EmailDailyQuotaOutcome>;
}

export interface BillingStorageQuotaPort {
  assertStorageQuota(organizationId: string, additionalBytes: number): Promise<void>;
}

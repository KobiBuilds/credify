import type { CloudEntitlementsMap } from "@credify/helpers";

export const BILLING_EMAIL_PORT = "CREDIFY_BILLING_EMAIL_PORT";

export interface BillingEmailPort {
  isBillingEnabled(): boolean;
  getEffectiveEntitlements(organizationId: string): Promise<CloudEntitlementsMap>;
}

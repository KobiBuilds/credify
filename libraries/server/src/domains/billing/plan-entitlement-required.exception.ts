import { HttpException, HttpStatus } from "@nestjs/common";
import type { CloudEntitlementKey } from "../../providers/billing/billing-provider.interface.js";

export interface PlanEntitlementRequiredDetails {
  entitlement: CloudEntitlementKey;
  planKey: string;
  upgradeUrl?: string;
}

export class PlanEntitlementRequiredException extends HttpException {
  readonly details: PlanEntitlementRequiredDetails;

  constructor(details: PlanEntitlementRequiredDetails) {
    const upgradeUrl = details.upgradeUrl ?? "/billing";
    super(
      {
        statusCode: HttpStatus.PAYMENT_REQUIRED,
        code: "PLAN_ENTITLEMENT_REQUIRED",
        message: `Your current plan ("${details.planKey}") does not include the "${details.entitlement}" entitlement.`,
        entitlement: details.entitlement,
        planKey: details.planKey,
        upgradeUrl,
      },
      HttpStatus.PAYMENT_REQUIRED,
    );
    this.details = { ...details, upgradeUrl };
  }
}

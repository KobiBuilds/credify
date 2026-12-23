import { HttpException, HttpStatus } from "@nestjs/common";
import type { PlanQuotaKey } from "../../providers/billing/billing-provider.interface.js";

export interface PlanLimitExceededDetails {
  metric: PlanQuotaKey | string;
  planKey: string;
  currentUsage: number;
  requestedDelta: number;
  effectiveLimit: number;
  upgradeUrl?: string;
}

export class PlanLimitExceededException extends HttpException {
  readonly details: PlanLimitExceededDetails;

  constructor(details: PlanLimitExceededDetails) {
    const upgradeUrl = details.upgradeUrl ?? "/billing";
    super(
      {
        statusCode: HttpStatus.PAYMENT_REQUIRED,
        code: "PLAN_LIMIT_EXCEEDED",
        message: `Organization plan limit exceeded for ${details.metric}.`,
        metric: details.metric,
        planKey: details.planKey,
        currentUsage: details.currentUsage,
        requestedDelta: details.requestedDelta,
        effectiveLimit: details.effectiveLimit,
        upgradeUrl,
      },
      HttpStatus.PAYMENT_REQUIRED,
    );
    this.details = { ...details, upgradeUrl };
  }
}

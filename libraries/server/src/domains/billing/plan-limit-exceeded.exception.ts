import { HttpException, HttpStatus } from "@nestjs/common";
import type {
  PlanLimitKey,
  PlanTierKey,
} from "../../providers/billing/billing-provider.interface.js";

export interface PlanLimitExceededDetails {
  metric: PlanLimitKey;
  planTier: PlanTierKey;
  currentUsage: number;
  requestedDelta: number;
  effectiveLimit: number;
}

export class PlanLimitExceededException extends HttpException {
  readonly details: PlanLimitExceededDetails;

  constructor(details: PlanLimitExceededDetails) {
    super(
      {
        statusCode: HttpStatus.PAYMENT_REQUIRED,
        code: "PLAN_LIMIT_EXCEEDED",
        message: `Organization plan limit exceeded for ${details.metric}.`,
        metric: details.metric,
        planTier: details.planTier,
        currentUsage: details.currentUsage,
        requestedDelta: details.requestedDelta,
        effectiveLimit: details.effectiveLimit,
      },
      HttpStatus.PAYMENT_REQUIRED,
    );
    this.details = details;
  }
}

import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { resolveSafetyQuotaCeiling } from "@credify/helpers";
import { BillingService, type CloudEntitlementKey, type PlanLimitMetric } from "@credify/server";
import {
  PLAN_ENTITLEMENT_KEY,
  PLAN_LIMIT_KEY,
  type PlanLimitMetadata,
} from "../decorators/plan-limit.decorator.js";
import type { AuthenticatedRequest } from "../types/request-context.js";

@Injectable()
export class PlanGateGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly billingService: BillingService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const entitlement = this.reflector.getAllAndOverride<CloudEntitlementKey | undefined>(
      PLAN_ENTITLEMENT_KEY,
      [context.getHandler(), context.getClass()],
    );
    const metadata = this.reflector.getAllAndOverride<PlanLimitMetadata | undefined>(
      PLAN_LIMIT_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!entitlement && !metadata) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    // Completed idempotency replays bypass quota & entitlement checks (F008 §4.3 / AC-2)
    if (req.idempotencyReplay) {
      return true;
    }

    const billingEnabled = this.billingService.isBillingEnabled();

    let targetMetric: PlanLimitMetric | undefined = metadata?.key;
    if (targetMetric === "credentials") {
      const body = req.body as Record<string, unknown> | undefined;
      const isTestRequest =
        req.apiKeyMode === "TEST" || (req.apiKeyMode === undefined && body?.["isTest"] === true);
      if (isTestRequest) {
        targetMetric = "testCredentialsMonthly";
      }
    }

    // Law #3 self-hosted zero-DB fast path: bypass commercial entitlements and commercial-only quotas
    // when BILLING_ENABLED !== "true" and no Layer-2 safety ceiling applies to this metric.
    if (!billingEnabled) {
      const hasSafetyCeiling =
        targetMetric !== undefined &&
        targetMetric !== "credentials" &&
        resolveSafetyQuotaCeiling(targetMetric) !== null;
      if (!hasSafetyCeiling) {
        return true;
      }
    }

    const organizationId = req.orgContext?.organization.id;
    if (!organizationId) {
      throw new ForbiddenException("Organization context is missing.");
    }

    if (billingEnabled && entitlement) {
      await this.billingService.assertEntitlement(organizationId, entitlement);
    }

    if (!metadata || !targetMetric) {
      return true;
    }

    if (metadata.skipWhen && metadata.skipWhen(req)) {
      return true;
    }

    const requestedDelta = metadata.countSelector ? metadata.countSelector(req) : 1;

    if (!Number.isInteger(requestedDelta) || requestedDelta < 1) {
      throw new BadRequestException("Requested plan quota delta must be a positive integer.");
    }

    await this.billingService.assertPlanLimit(organizationId, targetMetric, requestedDelta);
    return true;
  }
}

import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { BillingService, type CloudEntitlementKey } from "@credify/server";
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

    if (!this.billingService.isBillingEnabled()) {
      return true;
    }

    const organizationId = req.orgContext?.organization.id;
    if (!organizationId) {
      throw new ForbiddenException("Organization context is missing.");
    }

    if (entitlement) {
      await this.billingService.assertEntitlement(organizationId, entitlement);
    }

    if (!metadata) {
      return true;
    }

    if (metadata.skipWhen && metadata.skipWhen(req)) {
      return true;
    }

    const requestedDelta = metadata.countSelector ? metadata.countSelector(req) : 1;

    if (!Number.isInteger(requestedDelta) || requestedDelta < 1) {
      throw new BadRequestException("Requested plan quota delta must be a positive integer.");
    }

    await this.billingService.assertPlanLimit(organizationId, metadata.key, requestedDelta);
    return true;
  }
}

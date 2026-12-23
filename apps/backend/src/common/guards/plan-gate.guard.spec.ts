import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { PlanEntitlementRequiredException, PlanLimitExceededException } from "@credify/server";
import { PlanGateGuard } from "./plan-gate.guard.js";
import { PLAN_ENTITLEMENT_KEY, PLAN_LIMIT_KEY } from "../decorators/plan-limit.decorator.js";

describe("PlanGateGuard", () => {
  const orgId = "org_0196f8a2b3c47abc8def012345";

  const makeExecutionContext = (
    req: Record<string, unknown>,
    metadata?: unknown,
    entitlement?: string,
  ) => {
    const handler = () => undefined;
    const cls = class {};
    const reflector = {
      getAllAndOverride: vi.fn((key: string) => {
        if (key === PLAN_ENTITLEMENT_KEY) return entitlement;
        if (key === PLAN_LIMIT_KEY) return metadata;
        return undefined;
      }),
    } as unknown as Reflector;
    const context = {
      getHandler: () => handler,
      getClass: () => cls,
      switchToHttp: () => ({
        getRequest: () => req,
      }),
    };
    return { reflector, context };
  };

  it("bypasses immediately with zero DB/service calls when billing is disabled (AC-5)", async () => {
    const billingService = {
      isBillingEnabled: vi.fn().mockReturnValue(false),
      assertPlanLimit: vi.fn(),
      assertEntitlement: vi.fn(),
    };
    const { reflector, context } = makeExecutionContext({}, { key: "workspaces" }, "lms");
    const guard = new PlanGateGuard(reflector, billingService as never);

    await expect(guard.canActivate(context as never)).resolves.toBe(true);
    expect(reflector.getAllAndOverride).toHaveBeenCalledWith(PLAN_LIMIT_KEY, expect.any(Array));
    expect(billingService.assertPlanLimit).not.toHaveBeenCalled();
    expect(billingService.assertEntitlement).not.toHaveBeenCalled();
  });

  it("rejects non-integer or < 1 deltas with 400 and missing orgContext with 403", async () => {
    const billingService = {
      isBillingEnabled: vi.fn().mockReturnValue(true),
      assertPlanLimit: vi.fn(),
      assertEntitlement: vi.fn(),
    };

    const badDelta = makeExecutionContext(
      { orgContext: { organization: { id: orgId } }, body: { count: 0 } },
      { key: "credentials", countSelector: (r: { body: { count: number } }) => r.body.count },
    );
    const guardBad = new PlanGateGuard(badDelta.reflector, billingService as never);
    await expect(guardBad.canActivate(badDelta.context as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );

    const noOrg = makeExecutionContext({}, { key: "workspaces" });
    const guardNoOrg = new PlanGateGuard(noOrg.reflector, billingService as never);
    await expect(guardNoOrg.canActivate(noOrg.context as never)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it("propagates 402 PlanLimitExceededException with batch delta from countSelector (AC-6)", async () => {
    const billingService = {
      isBillingEnabled: vi.fn().mockReturnValue(true),
      assertPlanLimit: vi.fn().mockRejectedValue(
        new PlanLimitExceededException({
          metric: "monthlyIssued",
          planKey: "free",
          currentUsage: 0,
          requestedDelta: 300,
          effectiveLimit: 250,
        }),
      ),
      assertEntitlement: vi.fn(),
    };
    const { reflector, context } = makeExecutionContext(
      { orgContext: { organization: { id: orgId } }, body: { recipients: new Array(300) } },
      {
        key: "credentials",
        countSelector: (r: { body: { recipients: unknown[] } }) => r.body.recipients.length,
      },
    );

    const guard = new PlanGateGuard(reflector, billingService as never);
    await expect(guard.canActivate(context as never)).rejects.toBeInstanceOf(
      PlanLimitExceededException,
    );
    expect(billingService.assertPlanLimit).toHaveBeenCalledWith(orgId, "credentials", 300);
  });

  it("enforces @RequiresEntitlement and propagates 402 PlanEntitlementRequiredException (F034)", async () => {
    const billingService = {
      isBillingEnabled: vi.fn().mockReturnValue(true),
      assertPlanLimit: vi.fn(),
      assertEntitlement: vi.fn().mockRejectedValue(
        new PlanEntitlementRequiredException({
          entitlement: "customEmail",
          planKey: "free",
        }),
      ),
    };
    const { reflector, context } = makeExecutionContext(
      { orgContext: { organization: { id: orgId } } },
      undefined,
      "customEmail",
    );

    const guard = new PlanGateGuard(reflector, billingService as never);
    await expect(guard.canActivate(context as never)).rejects.toBeInstanceOf(
      PlanEntitlementRequiredException,
    );
    expect(billingService.assertEntitlement).toHaveBeenCalledWith(orgId, "customEmail");
  });
});

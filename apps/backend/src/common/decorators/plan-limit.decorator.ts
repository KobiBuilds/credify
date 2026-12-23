import { SetMetadata } from "@nestjs/common";
import type { CloudEntitlementKey, PlanLimitMetric } from "@credify/server";
import type { AuthenticatedRequest } from "../types/request-context.js";

export const PLAN_LIMIT_KEY = "credify:plan_limit";
export const PLAN_ENTITLEMENT_KEY = "credify:plan_entitlement";

export interface PlanLimitMetadata {
  key: PlanLimitMetric;
  countSelector?: (req: AuthenticatedRequest) => number;
  skipWhen?: (req: AuthenticatedRequest) => boolean;
}

export const RequiresPlanLimit = (
  key: PlanLimitMetric,
  countSelector?: (req: AuthenticatedRequest) => number,
  skipWhen?: (req: AuthenticatedRequest) => boolean,
) => SetMetadata(PLAN_LIMIT_KEY, { key, countSelector, skipWhen } satisfies PlanLimitMetadata);

export const RequiresEntitlement = (entitlement: CloudEntitlementKey) =>
  SetMetadata(PLAN_ENTITLEMENT_KEY, entitlement);

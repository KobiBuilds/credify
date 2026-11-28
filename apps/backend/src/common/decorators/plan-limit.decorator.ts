import { SetMetadata } from "@nestjs/common";
import type { PlanLimitKey } from "@credify/server";
import type { AuthenticatedRequest } from "../types/request-context.js";

export const PLAN_LIMIT_KEY = "credify:plan_limit";

export interface PlanLimitMetadata {
  key: PlanLimitKey;
  countSelector?: (req: AuthenticatedRequest) => number;
  skipWhen?: (req: AuthenticatedRequest) => boolean;
}

export const RequiresPlanLimit = (
  key: PlanLimitKey,
  countSelector?: (req: AuthenticatedRequest) => number,
  skipWhen?: (req: AuthenticatedRequest) => boolean,
) => SetMetadata(PLAN_LIMIT_KEY, { key, countSelector, skipWhen } satisfies PlanLimitMetadata);

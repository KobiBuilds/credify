import { createParamDecorator, ExecutionContext, SetMetadata } from "@nestjs/common";
import type {
  OrganizationContext,
  Permission,
  PublicUser,
  SystemRoleKey,
  WorkspaceContext,
} from "@credify/server";
import type { AuthenticatedRequest } from "../types/request-context.js";

export const ORG_ROLES_KEY = "credify:org_roles";
export const ORG_PERMISSIONS_KEY = "credify:org_permissions";
export const WORKSPACE_ROLES_KEY = "credify:workspace_roles";
export const WORKSPACE_PERMISSIONS_KEY = "credify:workspace_permissions";
export const AUTH_RATE_LIMIT_KEY = "credify:auth_rate_limit";

export interface AuthRateLimitOptions {
  bucket: string;
  limit: number;
  windowSeconds: number;
  /** Optional environment variable name providing a positive-integer override for limit (F037 §4.2). */
  limitEnvVar?: string;
  /** Optional runtime limit resolver (e.g. env-backed safety ceilings). */
  limitResolver?: () => number;
  /** Whether RATE_LIMIT_MULTIPLIER scales this limit (default true). */
  applyMultiplier?: boolean;
  /** Optional secondary rate-limit buckets evaluated alongside the primary bucket (e.g. shared daily DCR cap). */
  secondaryRules?: ReadonlyArray<{
    bucket: string;
    limit: number;
    windowSeconds: number;
    limitEnvVar?: string;
    limitResolver?: () => number;
    applyMultiplier?: boolean;
  }>;
}

export const RequireOrgRoles = (...roles: SystemRoleKey[]) => SetMetadata(ORG_ROLES_KEY, roles);

export const RequireOrgPermissions = (...permissions: Permission[]) =>
  SetMetadata(ORG_PERMISSIONS_KEY, permissions);

export const RequireWorkspaceRoles = (...roles: SystemRoleKey[]) =>
  SetMetadata(WORKSPACE_ROLES_KEY, roles);

export const RequireWorkspacePermissions = (...permissions: Permission[]) =>
  SetMetadata(WORKSPACE_PERMISSIONS_KEY, permissions);

export const AuthRateLimit = (options: AuthRateLimitOptions) =>
  SetMetadata(AUTH_RATE_LIMIT_KEY, options);

export const RateLimit = AuthRateLimit;

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): PublicUser => {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.user) {
      throw new Error("CurrentUser decorator requires JwtAuthGuard.");
    }
    return req.user;
  },
);

export const OrgContext = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): OrganizationContext => {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.orgContext) {
      throw new Error("OrgContext decorator requires OrgContextGuard.");
    }
    return req.orgContext;
  },
);

export const GetOrgId = createParamDecorator((_data: unknown, ctx: ExecutionContext): string => {
  const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
  if (!req.orgContext) {
    throw new Error("GetOrgId decorator requires OrgContextGuard.");
  }
  return req.orgContext.organization.id;
});

export const CurrentWorkspaceContext = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): WorkspaceContext => {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.workspaceContext) {
      throw new Error("CurrentWorkspaceContext decorator requires WorkspaceContextGuard.");
    }
    return req.workspaceContext;
  },
);

export const GetWorkspaceId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.workspaceContext) {
      throw new Error("GetWorkspaceId decorator requires WorkspaceContextGuard.");
    }
    return req.workspaceContext.workspace.id;
  },
);

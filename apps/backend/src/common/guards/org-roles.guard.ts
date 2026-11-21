import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Permission, SystemRoleKey } from "@credify/server";
import { ORG_PERMISSIONS_KEY, ORG_ROLES_KEY } from "../decorators/auth.decorators.js";
import type { AuthenticatedRequest } from "../types/request-context.js";

@Injectable()
export class OrgRolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<SystemRoleKey[] | undefined>(
      ORG_ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );
    const requiredPermissions = this.reflector.getAllAndOverride<Permission[] | undefined>(
      ORG_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (
      (!requiredRoles || requiredRoles.length === 0) &&
      (!requiredPermissions || requiredPermissions.length === 0)
    ) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const orgContext = req.orgContext;
    if (!orgContext) {
      throw new ForbiddenException("Organization context is missing.");
    }

    if (requiredRoles && requiredRoles.length > 0) {
      if (!requiredRoles.includes(orgContext.role.key as SystemRoleKey)) {
        throw new ForbiddenException("Insufficient organization role for this operation.");
      }
    }

    if (requiredPermissions && requiredPermissions.length > 0) {
      const hasAll = requiredPermissions.every((perm) => orgContext.permissions.includes(perm));
      if (!hasAll) {
        throw new ForbiddenException("Insufficient organization permissions for this operation.");
      }
    }

    return true;
  }
}

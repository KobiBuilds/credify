import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { ApiKeyScope } from "@credify/helpers";
import { API_KEY_SCOPE_TO_PERMISSION } from "@credify/server";
import { REQUIRED_SCOPES_KEY, type ScopeRequirement } from "../decorators/scopes.decorator.js";
import type { AuthenticatedRequest } from "../types/request-context.js";

function normalizeAlternatives(requirement: ScopeRequirement): readonly ApiKeyScope[] {
  return typeof requirement === "string" ? [requirement] : requirement;
}

@Injectable()
export class ScopesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredScopes = this.reflector.getAllAndOverride<ScopeRequirement[] | undefined>(
      REQUIRED_SCOPES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!requiredScopes || requiredScopes.length === 0) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();

    if (req.authKind === "api-key") {
      const granted = new Set<string>(req.apiKey?.scopes ?? []);
      const missing: string[] = [];
      for (const reqItem of requiredScopes) {
        const alternatives = normalizeAlternatives(reqItem);
        if (!alternatives.some((scope) => granted.has(scope))) {
          missing.push(alternatives.join(" or "));
        }
      }
      if (missing.length > 0) {
        throw new ForbiddenException(`API key lacks required scope(s): ${missing.join(", ")}.`);
      }
      return true;
    }

    const orgPerms = new Set<string>(req.orgContext?.permissions ?? []);
    const workspacePerms = new Set<string>(req.workspaceContext?.permissions ?? []);
    const missingPerms: string[] = [];
    for (const reqItem of requiredScopes) {
      const alternatives = normalizeAlternatives(reqItem);
      const permAlts = alternatives.map((scope) => API_KEY_SCOPE_TO_PERMISSION[scope]);
      const satisfied = permAlts.some((perm) =>
        perm.startsWith("org:") ? orgPerms.has(perm) : workspacePerms.has(perm),
      );
      if (!satisfied) {
        missingPerms.push(Array.from(new Set(permAlts)).join(" or "));
      }
    }

    if (missingPerms.length > 0) {
      throw new ForbiddenException(`Missing required permission(s): ${missingPerms.join(", ")}.`);
    }

    return true;
  }
}

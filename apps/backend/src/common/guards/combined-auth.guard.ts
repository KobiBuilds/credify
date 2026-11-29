import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { ApiKeysService, isCredifyApiKeyToken } from "@credify/server";
import type { AuthenticatedRequest } from "../types/request-context.js";
import { JwtAuthGuard } from "./jwt-auth.guard.js";
import { OrgContextGuard } from "./org-context.guard.js";
import { WorkspaceContextGuard } from "./workspace-context.guard.js";

@Injectable()
export class CombinedAuthGuard implements CanActivate {
  constructor(
    private readonly apiKeysService: ApiKeysService,
    private readonly jwtAuthGuard: JwtAuthGuard,
    private readonly orgContextGuard: OrgContextGuard,
    private readonly workspaceContextGuard: WorkspaceContextGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authHeader = req.headers.authorization;

    if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
      const token = authHeader.slice(7).trim();
      if (isCredifyApiKeyToken(token)) {
        const auth = await this.apiKeysService.authenticateBearerToken(token);
        req.authKind = "api-key";
        req.apiKey = auth.apiKey;
        req.apiKeyMode = auth.mode;
        req.orgContext = auth.orgContext;
        req.workspaceContext = auth.workspaceContext;
        return true;
      }
    }

    await this.jwtAuthGuard.canActivate(context);
    await this.orgContextGuard.canActivate(context);
    await this.workspaceContextGuard.canActivate(context);
    req.authKind = "jwt";
    return true;
  }
}
